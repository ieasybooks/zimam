import type { IssueState, Label, Person } from '@/types'

import { ForbiddenError, isDefinitiveRefusal, type GitHub } from './github'
import { DESCRIPTION_FIELDS, POST_FIELDS, toPost, type Post, type RawAuthor, type RawComment } from './posts'
import { ASSIGNEES, closedAs, LABELS } from './queries'
import { refKey, type IssueRef } from './refs'
import { clientCache, warmOf } from './warm'

export interface Thread {
  id: string
  ref: IssueRef
  title: string
  url: string
  state: IssueState
  labels: Label[]
  assignees: Person[]
  post: Post
  comments: Post[]
  /** How many comments there are. `comments` holds the first of them. */
  total: number
  /** Where the next comments start, while there are more. */
  after: string | null
}

/** Thrown when GitHub finds no such issue: deleted, moved, a pull request's number, or out of the token's reach. */
export class IssueMissing extends Error {}

// A page of comments as large as still costs one point, with the issue around the first.
const PAGE = 100
const COMMENTS = `
  totalCount
  pageInfo { hasNextPage endCursor }
  nodes { ${POST_FIELDS} }`

const ISSUE = `
  query($owner: String!, $name: String!, $number: Int!) {
    repository(owner: $owner, name: $name) {
      issue(number: $number) {
        ${DESCRIPTION_FIELDS} title state stateReason
        ${LABELS}
        ${ASSIGNEES}
        comments(first: ${PAGE}) { ${COMMENTS} }
      }
    }
  }`

const MORE = `
  query($id: ID!, $after: String!) {
    node(id: $id) {
      ... on Issue { comments(first: ${PAGE}, after: $after) { ${COMMENTS} } }
    }
  }`

interface RawComments {
  totalCount: number
  pageInfo: { hasNextPage: boolean; endCursor: string | null }
  nodes: (RawComment | null)[]
}

interface RawIssue {
  id: string
  url: string
  title: string
  state: string
  stateReason: string | null
  createdAt: string
  lastEditedAt: string | null
  authorAssociation: string
  bodyHTML: string
  author: RawAuthor | null
  labels: { nodes: (Label | null)[] } | null
  assignees: { nodes: (Person | null)[] } | null
  comments: RawComments
}

const present = <T>(nodes: (T | null)[] | undefined): T[] => (nodes ?? []).filter((node): node is T => node !== null)

function toThread(ref: IssueRef, raw: RawIssue): Thread {
  return {
    id: raw.id,
    ref,
    title: raw.title,
    url: raw.url,
    state: raw.state === 'CLOSED' ? closedAs(raw.stateReason) : 'open',
    labels: present(raw.labels?.nodes),
    assignees: present(raw.assignees?.nodes),
    post: toPost(raw),
    comments: present(raw.comments.nodes).map(toPost),
    total: raw.comments.totalCount,
    after: raw.comments.pageInfo.hasNextPage ? raw.comments.pageInfo.endCursor : null,
  }
}

export const nextPage = (thread: Thread) => (thread.after ? Math.min(PAGE, thread.total - thread.comments.length) : 0)

// Opening the same issue again soon after costs nothing, unless it changed since. Resolved threads are also kept warm
// (in memory and IndexedDB) so reopening or reloading an issue shows it at once while GitHub is asked for news. What
// one token read stays with it.
const FRESH = 60_000
const MAX_WARM = 60
const recentFor = new WeakMap<GitHub, Map<string, { version: string; at: number; answer: Promise<Thread> }>>()

interface WarmIssue {
  thread: Thread
  version: string
  at: number
}
const warmIssuesFor = new WeakMap<GitHub, Map<string, WarmIssue>>()
const hookedIssueRemoves = new WeakSet<GitHub>()

function hookIssueRemove(gh: GitHub) {
  if (hookedIssueRemoves.has(gh)) return
  hookedIssueRemoves.add(gh)
  warmOf(gh)?.onRemove((kind, name) => {
    if (kind === 'view' && name.startsWith('issue:')) {
      const key = name.slice(6)
      warmIssuesFor.get(gh)?.delete(key)
      recentFor.get(gh)?.delete(key)
    }
  })
}

function cacheWarmIssue(gh: GitHub, key: string, entry: WarmIssue) {
  hookIssueRemove(gh)
  const map = clientCache(warmIssuesFor, gh)
  if (map.has(key)) map.delete(key)
  map.set(key, entry)
  while (map.size > MAX_WARM) {
    const oldest = map.keys().next().value
    if (oldest === undefined) break
    map.delete(oldest)
  }
}

function rememberIssue(gh: GitHub, key: string, entry: WarmIssue, expectedGen?: number) {
  const warm = warmOf(gh)
  if (warm && expectedGen !== undefined && warm.generation() !== expectedGen) return
  cacheWarmIssue(gh, key, entry)
  void warm?.set('view', `issue:${key}`, entry, undefined, expectedGen)
}

function purgeIssue(gh: GitHub, key: string, warm: ReturnType<typeof warmOf>, expectedGen?: number) {
  if (warm && expectedGen !== undefined && warm.generation() !== expectedGen) return
  warmIssuesFor.get(gh)?.delete(key)
  recentFor.get(gh)?.delete(key)
  void warm?.remove('view', `issue:${key}`)
}

const isDefinitiveIssueError = (error: unknown) => error instanceof IssueMissing || isDefinitiveRefusal(error)

/** Synchronously checks the in-memory warm issue cache for `ref`: returns null on miss. */
export function peekIssueSync(gh: GitHub, ref: IssueRef): { thread: Thread; version: string; fresh: boolean } | null {
  hookIssueRemove(gh)
  const key = refKey(ref)
  const hit = warmIssuesFor.get(gh)?.get(key)
  if (hit) return { thread: hit.thread, version: hit.version, fresh: Date.now() - hit.at < FRESH }
  const stored = warmOf(gh)?.peek('view', `issue:${key}`) as WarmIssue | undefined
  if (!stored) return null
  cacheWarmIssue(gh, key, stored)
  return { thread: stored.thread, version: stored.version, fresh: Date.now() - stored.at < FRESH }
}

/** Checks memory and IndexedDB for a warm snapshot of `ref`, to show immediately while revalidating. */
export async function peekIssue(
  gh: GitHub,
  ref: IssueRef,
): Promise<{ thread: Thread; version: string; fresh: boolean } | null> {
  const sync = peekIssueSync(gh, ref)
  if (sync) return sync
  const warm = warmOf(gh)
  if (!warm) return null
  const gen = warm.generation()
  const key = refKey(ref)
  const stored = await warm.get<WarmIssue>('view', `issue:${key}`)
  if (!stored || warm.generation() !== gen) return null
  cacheWarmIssue(gh, key, stored)
  return { thread: stored.thread, version: stored.version, fresh: Date.now() - stored.at < FRESH }
}

/**
 * Reads an issue with its first page of comments, for one point. `version` is when the list last saw it change, so a
 * newer change is read again. Pass `force` to bypass the one-minute cache on explicit refresh.
 */
export function readIssue(gh: GitHub, ref: IssueRef, version = '', force = false): Promise<Thread> {
  hookIssueRemove(gh)
  const recent = clientCache(recentFor, gh)
  for (const [each, { at }] of recent) if (Date.now() - at >= FRESH) recent.delete(each)
  const key = refKey(ref)
  const last = recent.get(key)
  if (!force && last && last.version === version && Date.now() - last.at < FRESH) return last.answer
  const [owner, name] = ref.repo.split('/')
  const warm = warmOf(gh)
  const gen = warm?.generation()
  const at = Date.now()
  const answer = gh
    .request<{ repository: { issue: RawIssue | null } | null }>(ISSUE, { owner, name, number: ref.number })
    .then(({ data, errors }) => {
      const issue = data.repository?.issue
      if (issue) {
        const thread = toThread(ref, issue)
        // Only write to cache if this request is still the latest one started for this issue.
        if (recent.get(key)?.answer === answer) rememberIssue(gh, key, { thread, version, at }, gen)
        return thread
      }
      const forbidden = errors.find((error) => error.type === 'FORBIDDEN')
      const missing = errors.find((error) => error.type === 'NOT_FOUND')
      if (forbidden || missing) {
        purgeIssue(gh, key, warm, gen)
        if (forbidden) throw new ForbiddenError(forbidden.message)
        throw new IssueMissing(missing!.message)
      }
      throw new Error(errors[0]?.message ?? 'No issue in the answer')
    })
  recent.set(key, { version, at, answer })
  answer.catch((error) => {
    if (isDefinitiveIssueError(error)) purgeIssue(gh, key, warm, gen)
    if (recent.get(key)?.answer === answer) recent.delete(key)
  })
  return answer
}

/** Reads the next page of comments, for one point, and gives the thread with them added. */
export async function readMoreComments(gh: GitHub, thread: Thread): Promise<Thread> {
  hookIssueRemove(gh)
  if (!thread.after) return thread
  const warm = warmOf(gh)
  const gen = warm?.generation()
  const key = refKey(thread.ref)
  let response: { data: { node: { comments?: RawComments } | null }; errors: { type?: string; message: string }[] }
  try {
    response = await gh.request<{ node: { comments?: RawComments } | null }>(MORE, {
      id: thread.id,
      after: thread.after,
    })
  } catch (error) {
    if (isDefinitiveIssueError(error)) purgeIssue(gh, key, warm, gen)
    throw error
  }
  const page = response.data.node?.comments
  if (!page) {
    const forbidden = response.errors.find((error) => error.type === 'FORBIDDEN')
    if (forbidden) {
      purgeIssue(gh, key, warm, gen)
      throw new ForbiddenError(forbidden.message)
    }
    const missing = response.errors.find((error) => error.type === 'NOT_FOUND')
    if (missing || response.errors.length === 0) {
      purgeIssue(gh, key, warm, gen)
      throw new IssueMissing(missing?.message ?? 'The issue is gone')
    }
    throw new Error(response.errors[0].message)
  }
  const expanded: Thread = {
    ...thread,
    comments: [...thread.comments, ...present(page.nodes).map(toPost)],
    total: page.totalCount,
    after: page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null,
  }
  // Keep the expanded pages in the warm cache only if the cache still holds the exact thread object we expanded
  // (never overwriting a newer version that arrived meanwhile or repopulating after a cross-tab workspace reset).
  if (warm && warm.generation() !== gen) return expanded
  const existing = warmIssuesFor.get(gh)?.get(key)
  if (existing && existing.thread === thread) {
    rememberIssue(gh, key, { thread: expanded, version: existing.version, at: existing.at }, gen)
    const recent = recentFor.get(gh)?.get(key)
    if (recent && recent.at === existing.at) recent.answer = Promise.resolve(expanded)
  }
  return expanded
}
