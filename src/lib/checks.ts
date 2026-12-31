import type { Item } from '@/types'

import { ForbiddenError, isDefinitiveRefusal, NotFoundError, type GitHub, type QueryError } from './github'
import { toChecks } from './queries'
import { clientCache, monotonicNow, warmOf } from './warm'

/** GitHub lists a commit's checks this many at a time. */
const PAGE = 100
/** How many pages of them are read, at a point each. Past them, the rest are only counted. */
const PAGES = 10

// A page of a commit's checks, with links to their logs.
const CONTEXTS = `
  totalCount
  pageInfo { hasNextPage endCursor }
  nodes {
    kind: __typename
    ... on CheckRun {
      databaseId name status conclusion detailsUrl
      checkSuite { app { slug } workflowRun { event workflow { id name } } }
    }
    ... on StatusContext { context state targetUrl description }
  }`

// A commit's checks, the first page of them, and the commit's ID to ask for the rest.
const ROLLUP = `id statusCheckRollup { contexts(first: ${PAGE}) { ${CONTEXTS} } }`

/** The checks of a pull request's last commit. */
const CHECK_RUNS = `
  query($id: ID!) {
    node(id: $id) { ... on PullRequest { commits(last: 1) { nodes { commit { oid ${ROLLUP} } } } } }
  }`

/** The checks of a commit. */
const COMMIT_RUNS = `
  query($owner: String!, $name: String!, $oid: GitObjectID!) {
    repository(owner: $owner, name: $name) { object(oid: $oid) { ... on Commit { ${ROLLUP} } } }
  }`

/** A commit's checks after a page of them. */
const MORE_RUNS = `
  query($id: ID!, $after: String!) {
    node(id: $id) { ... on Commit { statusCheckRollup { contexts(first: ${PAGE}, after: $after) { ${CONTEXTS} } } } }
  }`

/** How a check ended, or that it hasn't. In this order, the ones that need a look first. */
const RUN_STATES = ['failure', 'pending', 'cancelled', 'success', 'skipped'] as const

export type RunState = (typeof RUN_STATES)[number]

export interface CheckRun {
  name: string
  /** The workflow a GitHub Actions job belongs to, or a status's description. */
  detail: string | null
  state: RunState
  /** Its log or page, where GitHub has one. */
  url: string | null
}

/** What a pull request's checks are read for: which it is, and what says they may have changed. */
export type CheckSubject = Pick<Item, 'id' | 'updatedAt' | 'checks'> & {
  /** Expected head commit OID, when known (e.g. from a PR page), so runs are strictly bound to that head. */
  headOid?: string
  ref?: { repo: string }
}

export interface CheckRuns {
  runs: CheckRun[]
  /**
   * How many more GitHub has than it gave: ones the token may not read, and ones past the pages read. Some of them can
   * be earlier runs of the checks given, so there are at most this many more checks.
   */
  unread: number
}

/** A check from GitHub: an app's check run, such as a GitHub Actions job, or a commit status from an older service. */
interface RawContext {
  kind: 'CheckRun' | 'StatusContext'
  /** Larger for a check run made later. */
  databaseId?: number | null
  name?: string
  status?: string
  conclusion?: string | null
  detailsUrl?: string | null
  checkSuite?: {
    app?: { slug: string } | null
    workflowRun: { event?: string; workflow: { id: string; name: string } } | null
  } | null
  context?: string
  state?: string
  targetUrl?: string | null
  description?: string | null
}

const FAILED = new Set(['FAILURE', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE'])

function toRun(raw: RawContext): CheckRun {
  if (raw.kind === 'StatusContext') {
    return {
      name: raw.context ?? '',
      detail: raw.description || null,
      state: toChecks(raw.state) ?? 'pending',
      url: raw.targetUrl || null,
    }
  }
  const conclusion = raw.conclusion ?? ''
  return {
    name: raw.name ?? '',
    detail: raw.checkSuite?.workflowRun?.workflow.name ?? null,
    state:
      raw.status !== 'COMPLETED'
        ? 'pending'
        : FAILED.has(conclusion)
          ? 'failure'
          : conclusion === 'CANCELLED'
            ? 'cancelled'
            : conclusion === 'SUCCESS'
              ? 'success'
              : 'skipped',
    url: raw.detailsUrl || null,
  }
}

function sortRuns(runs: CheckRun[]): CheckRun[] {
  return runs.toSorted(
    (a, b) =>
      RUN_STATES.indexOf(a.state) - RUN_STATES.indexOf(b.state) ||
      (a.detail ?? '').localeCompare(b.detail ?? '') ||
      a.name.localeCompare(b.name),
  )
}

interface Contexts {
  totalCount: number
  pageInfo?: { hasNextPage: boolean; endCursor: string | null }
  nodes: (RawContext | null)[]
}

type Rollup = { id: string; oid?: string; statusCheckRollup: { contexts: Contexts } | null } | null

// What makes two check runs the same check: the app, the workflow, the event it ran for, and the job's name. A
// workflow is told by its ID, as two workflows can share a name. A pull request's run and a push's are apart: they
// check different commits, the merge and the branch.
const checkOf = (run: RawContext) =>
  JSON.stringify([
    run.checkSuite?.app?.slug ?? '',
    run.checkSuite?.workflowRun?.workflow.id ?? '',
    run.checkSuite?.workflowRun?.event ?? '',
    run.name ?? '',
  ])

/**
 * Each check as it last ran, as GitHub shows a commit's checks. A check can run again on the same commit: a job re-run,
 * or a workflow started twice in a moment, as by a branch and the one it's on pushed together, where the first run is
 * cancelled. GitHub keeps the old run's results on the commit too.
 */
function lastRuns(contexts: RawContext[]): RawContext[] {
  const last = new Map<string, RawContext>()
  for (const context of contexts) {
    if (context.kind !== 'CheckRun') continue
    const check = checkOf(context)
    const before = last.get(check)
    if (!before || (context.databaseId ?? 0) > (before.databaseId ?? 0)) last.set(check, context)
  }
  return contexts.filter((context) => context.kind !== 'CheckRun' || last.get(checkOf(context)) === context)
}

/**
 * The runs of a commit's checks, as GitHub answered for them, reading the pages after the first. A check's runs can
 * fall on different pages, so only with every page read is each check as it last ran, and counted once.
 */
async function readRuns(gh: GitHub, commit: Rollup | undefined, errors: QueryError[]): Promise<CheckRuns> {
  let contexts = commit?.statusCheckRollup?.contexts
  let total = contexts?.totalCount ?? 0
  const nodes = [...(contexts?.nodes ?? [])]
  const said = [...errors]
  for (let page = 1; contexts?.pageInfo?.hasNextPage && page < PAGES; page++) {
    const { data, errors: more } = await gh.request<{
      node: { statusCheckRollup: { contexts: Contexts } | null } | null
    }>(MORE_RUNS, { id: commit?.id, after: contexts.pageInfo.endCursor })
    contexts = data.node?.statusCheckRollup?.contexts
    total = contexts?.totalCount ?? total
    nodes.push(...(contexts?.nodes ?? []))
    said.push(...more)
  }
  const read = nodes.filter((node): node is RawContext => node !== null)
  const runs = lastRuns(read).map(toRun)
  // GitHub can leave out checks the token may not read. With none left, saying there are none would be wrong.
  if (said.length && !runs.length) {
    const forbidden = said.find((error) => error.type === 'FORBIDDEN')
    if (forbidden) throw new ForbiddenError(forbidden.message)
    const missing = said.find((error) => error.type === 'NOT_FOUND')
    if (missing) throw new NotFoundError(missing.message)
    throw new Error(said[0].message)
  }
  return { runs: sortRuns(runs), unread: Math.max(0, total - read.length) }
}

// Opening the same checks again soon after costs nothing, unless the pull request or its checks changed since. What
// one token read stays with it. Stored entries persist in IndexedDB so reloading or reopening shows checks immediately
// without a skeleton and skips network calls while still within the fresh window.
const FRESH = 60_000

interface StoredChecks {
  runs: CheckRuns
  key: string
  headOid?: string
  savedAt: number
  startedAt?: number
  order?: number
  forced?: boolean
}

function isNewerChecks(next: StoredChecks, current: unknown): boolean {
  const prev = current as StoredChecks | undefined
  if (!prev) return true
  const prevStart = prev.startedAt ?? prev.savedAt
  const nextStart = next.startedAt ?? next.savedAt
  if (nextStart !== prevStart) return nextStart > prevStart
  if (prev.order !== undefined && next.order !== undefined && next.order !== prev.order) return next.order > prev.order
  return !!next.forced && !prev.forced
}

const MAX_RESOLVED = 150
const recentFor = new WeakMap<GitHub, Map<string, { key: string; at: number; answer: Promise<CheckRuns> }>>()
const resolvedFor = new WeakMap<GitHub, Map<string, StoredChecks>>()
const commitRecentFor = new WeakMap<GitHub, Map<string, { key: string; at: number; answer: Promise<CheckRuns> }>>()
const commitResolvedFor = new WeakMap<GitHub, Map<string, StoredChecks>>()
const hookedCheckRemoves = new WeakSet<GitHub>()

function hookCheckRemove(gh: GitHub) {
  if (hookedCheckRemoves.has(gh)) return
  hookedCheckRemoves.add(gh)
  warmOf(gh)?.onRemove((kind, name) => {
    if (kind !== 'view') return
    if (name.startsWith('checks:')) {
      const id = name.slice(7)
      recentFor.get(gh)?.delete(id)
      resolvedFor.get(gh)?.delete(id)
    } else if (name.startsWith('commitChecks:')) {
      const id = name.slice(13)
      commitRecentFor.get(gh)?.delete(id)
      commitResolvedFor.get(gh)?.delete(id)
    }
  })
}

function putBounded<V>(map: Map<string, V>, key: string, value: V) {
  if (map.has(key)) map.delete(key)
  map.set(key, value)
  while (map.size > MAX_RESOLVED) {
    const oldest = map.keys().next().value
    if (oldest === undefined) break
    map.delete(oldest)
  }
}

function pruneRecent<V extends { at: number }>(map: Map<string, V>) {
  const now = Date.now()
  for (const [each, { at }] of map) if (now - at >= FRESH) map.delete(each)
}

const checkKeyOf = (item: CheckSubject) => `${item.headOid ?? ''} ${item.updatedAt} ${item.checks}`
const commitCacheId = (repo: string, oid: string) => `${repo.toLowerCase()}@${oid}`
const isFresh = (entry: StoredChecks, key: string) => entry.key === key && Date.now() - entry.savedAt < FRESH

const aggregateOfKey = (key: string): string | null => {
  const last = key.trim().split(' ').at(-1)
  return last === 'success' || last === 'failure' || last === 'pending' || last === 'null' ? last : null
}

const matchesStatus = (entry: StoredChecks, expectedKey: string) => {
  const expected = aggregateOfKey(expectedKey)
  const stored = aggregateOfKey(entry.key)
  return !expected || !stored || stored === expected
}

const matchesHead = (entry: StoredChecks, item: CheckSubject) => {
  if (!item.headOid) return true
  if (entry.headOid) return entry.headOid === item.headOid
  // Legacy or mocked entries without commit `oid`: match only if updatedAt and aggregate checks match.
  return (
    entry.key === `${item.headOid} ${item.updatedAt} ${item.checks}` ||
    entry.key === ` ${item.updatedAt} ${item.checks}`
  )
}

/** Synchronously checks L1 caches for a pull request's check runs: returns null on miss, head mismatch, or status mismatch. */
export function peekCheckRunsSync(gh: GitHub, item: CheckSubject): { runs: CheckRuns; fresh: boolean } | null {
  const key = checkKeyOf(item)
  const warm = warmOf(gh)
  const hit = warm
    ? (warm.peek('view', `checks:${item.id}`) as StoredChecks | undefined)
    : resolvedFor.get(gh)?.get(item.id)
  if (!hit || !matchesHead(hit, item) || !matchesStatus(hit, key)) return null
  return { runs: hit.runs, fresh: isFresh(hit, key) }
}

/** Checks L1 and IndexedDB for a pull request's check runs so popovers and PR pages paint without a skeleton on reload. */
export async function peekCheckRuns(
  gh: GitHub,
  item: CheckSubject,
): Promise<{ runs: CheckRuns; fresh: boolean } | null> {
  const sync = peekCheckRunsSync(gh, item)
  if (sync) return sync
  const warm = warmOf(gh)
  if (!warm) return null
  const gen = warm.generation()
  const key = checkKeyOf(item)
  const stored = await warm.get<StoredChecks>('view', `checks:${item.id}`)
  if (!stored || warm.generation() !== gen || !matchesHead(stored, item) || !matchesStatus(stored, key)) return null
  return { runs: stored.runs, fresh: isFresh(stored, key) }
}

/** Synchronously checks L1 caches for a commit's check runs: returns null on miss or aggregate status mismatch. */
export function peekCommitRunsSync(
  gh: GitHub,
  repo: string,
  oid: string,
  key = '',
): { runs: CheckRuns; fresh: boolean } | null {
  const id = commitCacheId(repo, oid)
  const warm = warmOf(gh)
  const hit = warm
    ? (warm.peek('view', `commitChecks:${id}`) as StoredChecks | undefined)
    : commitResolvedFor.get(gh)?.get(id)
  if (!hit || !matchesStatus(hit, key)) return null
  return { runs: hit.runs, fresh: isFresh(hit, key) }
}

/** Checks L1 and IndexedDB for a commit's check runs so popovers paint without a skeleton on reload. */
export async function peekCommitRuns(
  gh: GitHub,
  repo: string,
  oid: string,
  key = '',
): Promise<{ runs: CheckRuns; fresh: boolean } | null> {
  const sync = peekCommitRunsSync(gh, repo, oid, key)
  if (sync) return sync
  const warm = warmOf(gh)
  if (!warm) return null
  const gen = warm.generation()
  const id = commitCacheId(repo, oid)
  const stored = await warm.get<StoredChecks>('view', `commitChecks:${id}`)
  if (!stored || warm.generation() !== gen || !matchesStatus(stored, key)) return null
  return { runs: stored.runs, fresh: isFresh(stored, key) }
}

/**
 * Reads the checks on a pull request's last commit. Each read costs a point, and one more for each hundred checks past
 * the first. Reuses L1 or persisted L2 answers within a minute unless `item` changed or `force` is set.
 */
export function readCheckRuns(gh: GitHub, item: CheckSubject, force = false): Promise<CheckRuns> {
  hookCheckRemove(gh)
  const recent = clientCache(recentFor, gh)
  pruneRecent(recent)
  const key = checkKeyOf(item)
  const last = recent.get(item.id)
  if (!force && last && last.key === key && Date.now() - last.at < FRESH) return last.answer
  const warm = warmOf(gh)
  const gen = warm?.generation()
  const warmKey = `checks:${item.id}`
  const storeEntry = async (entry: StoredChecks): Promise<CheckRuns | null> => {
    if (warm) {
      if (warm.generation() !== gen) return null
      await warm.set('view', warmKey, entry, undefined, gen, (cur) => isNewerChecks(entry, cur))
      const cur = warm.peek('view', warmKey) as StoredChecks | undefined
      if (cur && cur.order !== entry.order) {
        if (recent.get(item.id)?.answer === record.answer) recent.delete(item.id)
        // Only adopt the newer cached runs if they belong to the same commit head; never attribute H2's checks to H1.
        const sameHead = item.headOid
          ? cur.headOid === item.headOid
          : !entry.headOid || !cur.headOid || cur.headOid === entry.headOid
        if (sameHead) return cur.runs
        return null
      }
      return null
    }
    putBounded(clientCache(resolvedFor, gh), item.id, entry)
    return null
  }
  const record = { key, at: Date.now(), answer: null as unknown as Promise<CheckRuns> }
  let fetchMeta: StoredChecks | null = null
  const fetchLive = () => {
    const startedAt = Date.now()
    const order = monotonicNow()
    fetchMeta = {
      runs: { runs: [], unread: 0 },
      key,
      ...(item.headOid && { headOid: item.headOid }),
      savedAt: startedAt,
      startedAt,
      order,
      forced: force,
    }
    return gh
      .request<{ node: { commits?: { nodes: { commit: Rollup }[] } } | null }>(CHECK_RUNS, { id: item.id })
      .then(async ({ data, errors }) => {
        const commit = data.node?.commits?.nodes[0]?.commit
        // If a push landed between reading the PR and reading its checks, never attach the newer commit's runs to the
        // old head: query the expected commit directly when its repo is known, or fail rather than lie.
        if (item.headOid && commit?.oid && commit.oid !== item.headOid) {
          if (item.ref?.repo) {
            const runs = await readCommitRuns(gh, item.ref.repo, item.headOid, key, force)
            return { runs, headOid: item.headOid, moved: true }
          }
          throw new Error('The pull request moved on while its checks were read')
        }
        const runs = await readRuns(gh, commit, errors)
        return { runs, headOid: commit?.oid ?? item.headOid, moved: false }
      })
      .then(async ({ runs, headOid, moved }) => {
        if (!moved && recent.get(item.id)?.answer === record.answer) {
          const newer = await storeEntry({
            runs,
            key,
            ...(headOid && { headOid }),
            savedAt: Date.now(),
            startedAt,
            order,
            forced: force,
          })
          if (newer) return newer
        }
        return runs
      })
  }
  const answer =
    !force && warm
      ? warm.get<StoredChecks>('view', warmKey).then((stored) => {
          if (stored && warm.generation() === gen && matchesHead(stored, item) && isFresh(stored, key)) {
            // Keep the original save timestamp so a reload never extends the 60s freshness window.
            record.at = stored.savedAt
            return stored.runs
          }
          return fetchLive()
        })
      : fetchLive()
  record.answer = answer
  putBounded(recent, item.id, record)
  answer.catch((error) => {
    if (recent.get(item.id)?.answer === answer) recent.delete(item.id)
    if (isDefinitiveRefusal(error) && (!warm || warm.generation() === gen)) {
      const meta = fetchMeta
      const existing = resolvedFor.get(gh)?.get(item.id)
      if (existing && (!meta || isNewerChecks(meta, existing))) resolvedFor.get(gh)?.delete(item.id)
      // Conditionally remove only if no newer check result (e.g. a later head H2) has already been persisted.
      void warm?.remove('view', warmKey, meta ? (cur) => isNewerChecks(meta, cur) : undefined)
    }
  })
  return answer
}

/**
 * Reads the checks on a commit, as on the last of two branches compared. Points as for a pull request's. Reuses L1 or
 * persisted L2 answers for a minute unless `key` changed or `force` is set.
 */
export function readCommitRuns(gh: GitHub, repo: string, oid: string, key = '', force = false): Promise<CheckRuns> {
  hookCheckRemove(gh)
  const recent = clientCache(commitRecentFor, gh)
  pruneRecent(recent)
  const id = commitCacheId(repo, oid)
  const last = recent.get(id)
  if (!force && last && last.key === key && Date.now() - last.at < FRESH) return last.answer
  const warm = warmOf(gh)
  const gen = warm?.generation()
  const warmKey = `commitChecks:${id}`
  const [owner, name] = repo.split('/')
  const storeEntry = async (entry: StoredChecks): Promise<CheckRuns | null> => {
    if (warm) {
      if (warm.generation() !== gen) return null
      await warm.set('view', warmKey, entry, undefined, gen, (cur) => isNewerChecks(entry, cur))
      const cur = warm.peek('view', warmKey) as StoredChecks | undefined
      if (cur && cur.order !== entry.order) {
        if (recent.get(id)?.answer === record.answer) recent.delete(id)
        return cur.runs
      }
      return null
    }
    putBounded(clientCache(commitResolvedFor, gh), id, entry)
    return null
  }
  const record = { key, at: Date.now(), answer: null as unknown as Promise<CheckRuns> }
  let fetchMeta: StoredChecks | null = null
  const fetchLive = () => {
    const startedAt = Date.now()
    const order = monotonicNow()
    fetchMeta = { runs: { runs: [], unread: 0 }, key, savedAt: startedAt, startedAt, order, forced: force }
    return gh
      .request<{ repository: { object: Rollup } | null }>(COMMIT_RUNS, { owner, name, oid })
      .then(({ data, errors }) => readRuns(gh, data.repository?.object, errors))
      .then(async (runs) => {
        if (recent.get(id)?.answer === record.answer) {
          const newer = await storeEntry({ runs, key, savedAt: Date.now(), startedAt, order, forced: force })
          if (newer) return newer
        }
        return runs
      })
  }
  const answer =
    !force && warm
      ? warm.get<StoredChecks>('view', warmKey).then((stored) => {
          if (stored && warm.generation() === gen && isFresh(stored, key)) {
            record.at = stored.savedAt
            return stored.runs
          }
          return fetchLive()
        })
      : fetchLive()
  record.answer = answer
  putBounded(recent, id, record)
  answer.catch((error) => {
    if (recent.get(id)?.answer === answer) recent.delete(id)
    if (isDefinitiveRefusal(error) && (!warm || warm.generation() === gen)) {
      const meta = fetchMeta
      const existing = commitResolvedFor.get(gh)?.get(id)
      if (existing && (!meta || isNewerChecks(meta, existing))) commitResolvedFor.get(gh)?.delete(id)
      void warm?.remove('view', warmKey, meta ? (cur) => isNewerChecks(meta, cur) : undefined)
    }
  })
  return answer
}

/** The runs grouped by how they ended, the ones that need a look first. */
export const groupRuns = (runs: CheckRun[]) =>
  RUN_STATES.map((state) => ({ state, runs: runs.filter((run) => run.state === state) })).filter(
    (group) => group.runs.length,
  )
