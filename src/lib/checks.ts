import type { Item } from '@/types'

import type { GitHub, QueryError } from './github'
import { toChecks } from './queries'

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
    node(id: $id) { ... on PullRequest { commits(last: 1) { nodes { commit { ${ROLLUP} } } } } }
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
export type CheckSubject = Pick<Item, 'id' | 'updatedAt' | 'checks'>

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

type Rollup = { id: string; statusCheckRollup: { contexts: Contexts } | null } | null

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
  if (said.length && !runs.length) throw new Error(said[0].message)
  return { runs: sortRuns(runs), unread: Math.max(0, total - read.length) }
}

// Opening the same checks again soon after costs nothing, unless the pull request or its checks changed since. What
// one token read stays with it.
const FRESH = 60_000
const recentFor = new WeakMap<GitHub, Map<string, { key: string; at: number; answer: Promise<CheckRuns> }>>()

/**
 * Reads the checks on a pull request's last commit. Each read costs a point, and one more for each hundred checks past
 * the first.
 */
export function readCheckRuns(gh: GitHub, item: CheckSubject): Promise<CheckRuns> {
  const recent = recentFor.get(gh) ?? new Map()
  recentFor.set(gh, recent)
  const key = `${item.updatedAt} ${item.checks}`
  const last = recent.get(item.id)
  if (last && last.key === key && Date.now() - last.at < FRESH) return last.answer
  const answer = gh
    .request<{ node: { commits?: { nodes: { commit: Rollup }[] } } | null }>(CHECK_RUNS, { id: item.id })
    .then(({ data, errors }) => readRuns(gh, data.node?.commits?.nodes[0]?.commit, errors))
  recent.set(item.id, { key, at: Date.now(), answer })
  answer.catch(() => recent.get(item.id)?.answer === answer && recent.delete(item.id))
  return answer
}

/** Reads the checks on a commit, as on the last of two branches compared. Points as for a pull request's. */
export async function readCommitRuns(gh: GitHub, repo: string, oid: string): Promise<CheckRuns> {
  const [owner, name] = repo.split('/')
  const { data, errors } = await gh.request<{ repository: { object: Rollup } | null }>(COMMIT_RUNS, {
    owner,
    name,
    oid,
  })
  return readRuns(gh, data.repository?.object, errors)
}

/** The runs grouped by how they ended, the ones that need a look first. */
export const groupRuns = (runs: CheckRun[]) =>
  RUN_STATES.map((state) => ({ state, runs: runs.filter((run) => run.state === state) })).filter(
    (group) => group.runs.length,
  )
