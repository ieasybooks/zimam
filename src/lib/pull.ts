// A pull request, read whole for its own page: its conversation, reviews and threads, commits and changed files.
import type { Checks, Label, Merge, Person, PullState, Review, ReviewStanding } from '@/types'

import { COMMIT, LISTED_COMMIT, toCommit, type Commit } from './commits'
import { ForbiddenError, NotFoundError, type GitHub, type QueryError } from './github'
import type { Who } from './people'
import { AUTHOR_FIELDS, DESCRIPTION_FIELDS, POST_FIELDS, toAuthor, toPost, type Author, type Post } from './posts'
import { ASSIGNEES, LABELS, pullState, toChecks, toMerge, toReview, toState } from './queries'
import { joinHead, type IssueRef } from './refs'
import { STACK, toStack, type Stack } from './stack'
import type { GitHubTick } from './ticks'

const AUTHOR = `author { ${AUTHOR_FIELDS} }`
const REVIEWER = `requestedReviewer { kind: __typename ... on User { login avatarUrl(size: 64) } ... on Team { name slug organization { login } avatarUrl(size: 64) } ... on Bot { login avatarUrl(size: 64) } ... on Mannequin { login avatarUrl(size: 64) } }`

/** How an event in the conversation became an entry, with who did it and when. */
type Base = { id: string; at: string; actor: Author | null }

// The events the conversation shows, by GitHub's type: what to read of each, and the entry it makes.
const EVENTS: Record<string, { fields?: string; entry: (node: Raw, base: Base) => Entry }> = {
  HeadRefForcePushedEvent: {
    fields: 'beforeCommit { abbreviatedOid } afterCommit { abbreviatedOid }',
    entry: (node, base) => ({
      kind: 'forcePushed',
      ...base,
      before: node.beforeCommit?.abbreviatedOid ?? null,
      after: node.afterCommit?.abbreviatedOid ?? null,
    }),
  },
  ReadyForReviewEvent: { entry: (_, base) => ({ kind: 'ready', ...base }) },
  ConvertToDraftEvent: { entry: (_, base) => ({ kind: 'draft', ...base }) },
  ClosedEvent: { entry: (_, base) => ({ kind: 'closed', ...base }) },
  ReopenedEvent: { entry: (_, base) => ({ kind: 'reopened', ...base }) },
  AutoMergeEnabledEvent: { entry: (_, base) => ({ kind: 'autoMerge', ...base }) },
  ReviewRequestedEvent: {
    fields: REVIEWER,
    entry: (node, base) => ({ kind: 'requested', ...base, reviewer: toReviewer(node) }),
  },
  ReviewRequestRemovedEvent: {
    fields: REVIEWER,
    entry: (node, base) => ({ kind: 'unrequested', ...base, reviewer: toReviewer(node) }),
  },
  ReviewDismissedEvent: {
    fields: 'dismissalMessage review { author { login } }',
    entry: (node, base) => ({
      kind: 'dismissed',
      ...base,
      whose: node.review?.author?.login ?? null,
      message: node.dismissalMessage ?? null,
    }),
  },
  RenamedTitleEvent: {
    fields: 'previousTitle currentTitle',
    entry: (node, base) => ({ kind: 'renamed', ...base, from: node.previousTitle, to: node.currentTitle }),
  },
  BaseRefChangedEvent: {
    fields: 'previousRefName currentRefName',
    entry: (node, base) => ({ kind: 'rebased', ...base, from: node.previousRefName, to: node.currentRefName }),
  },
  MergedEvent: {
    fields: 'mergeRefName commit { abbreviatedOid }',
    entry: (node, base) => ({
      kind: 'merged',
      ...base,
      into: node.mergeRefName,
      commit: node.commit?.abbreviatedOid ?? null,
    }),
  },
}

// The conversation's entries: posts and pushes, then the events. GitHub names the types to ask for in capitals.
const TIMELINE = {
  IssueComment: POST_FIELDS,
  PullRequestReview: `${POST_FIELDS} state submittedAt`,
  PullRequestCommit: `id commit { ${COMMIT} }`,
  ...Object.fromEntries(
    Object.entries(EVENTS).map(([type, event]) => [
      type,
      `id createdAt actor { ${AUTHOR_FIELDS} } ${event.fields ?? ''}`,
    ]),
  ),
}
const TIMELINE_TYPES = Object.keys(TIMELINE).map((type) => type.replace(/([a-z])([A-Z])/g, '$1_$2').toUpperCase())
const TIMELINE_NODES = `kind: __typename ${Object.entries(TIMELINE)
  .map(([type, fields]) => `... on ${type} { ${fields} }`)
  .join(' ')}`

// What the pull request lists 100 to a page, and how many pages past the first each reads. The rest is left out. A
// counted list's pages each count it, so that one shifting under the cursor between them is seen.
type ListRead = { args: string; nodes: string; more: number; counted?: boolean }
const LISTS: Record<'timelineItems' | 'reviewThreads' | 'files' | 'commits', ListRead> = {
  timelineItems: { args: `itemTypes: [${TIMELINE_TYPES.join(', ')}]`, nodes: TIMELINE_NODES, more: 8 },
  reviewThreads: {
    args: '',
    nodes: `id path line originalLine diffSide isResolved isOutdated subjectType resolvedBy { login }
      comments(first: 50) { totalCount nodes { ${POST_FIELDS} diffHunk outdated pullRequestReview { id } } }`,
    more: 5,
  },
  files: { args: '', nodes: 'path viewerViewedState changeType', more: 9 },
  // GitHub lists a pull request's newest 250 commits: the first page and the next two reach them all.
  commits: { args: '', nodes: `commit { ${LISTED_COMMIT} }`, more: 2, counted: true },
}
type List = keyof typeof LISTS
const page = (list: List, after: boolean, withCount = !!LISTS[list].counted) =>
  `${list}(first: 100${after ? ', after: $after' : ''}${LISTS[list].args && `, ${LISTS[list].args}`}) {
    ${withCount ? 'totalCount' : ''} pageInfo { hasNextPage endCursor }
    nodes { ${LISTS[list].nodes} }
  }`

const PULL = `
  query($owner: String!, $name: String!, $number: Int!) {
    repository(owner: $owner, name: $name) {
      pullRequest(number: $number) {
        ${DESCRIPTION_FIELDS} title number state isDraft mergedAt updatedAt
        mergedBy { ${AUTHOR_FIELDS} }
        baseRefName headRefName baseRefOid headRefOid isCrossRepository
        headRepositoryOwner { login }
        additions deletions changedFiles
        reviewDecision mergeable mergeStateStatus
        ${LABELS}
        ${ASSIGNEES}
        reviewRequests(first: 20) { nodes { ${REVIEWER} } }
        latestOpinionatedReviews(first: 20) { nodes { state submittedAt ${AUTHOR} } }
        headCommit: commits(last: 1) { nodes { commit { oid statusCheckRollup { state } } } }
        ${page('commits', false)}
        ${page('files', false)}
        ${page('timelineItems', false, true)}
        ${page('reviewThreads', false)}
        ${STACK}
      }
    }
  }`

/**
 * The rest of one of the pull request's lists, a page at a time, as far as its limit, and whether that was all. Given
 * the head the first page was at, fails once a push moves it on: the next pages would list the new head's. A counted
 * list fails once its count changes, as the commits do when the base moves under them, and a page would start
 * elsewhere in them.
 */
function refusalIn(errors: readonly QueryError[]): Error | null {
  const forbidden = errors.find((error) => error.type === 'FORBIDDEN')
  if (forbidden) return new ForbiddenError(forbidden.message || 'Forbidden')
  const missing = errors.find((error) => error.type === 'NOT_FOUND')
  if (missing) return new NotFoundError(missing.message || 'Not found')
  return null
}

async function restOf(
  gh: GitHub,
  id: string,
  list: List,
  first: Raw,
  head?: string,
): Promise<{ nodes: Raw[]; all: boolean }> {
  const query = `query($id: ID!, $after: String!) {
    node(id: $id) { ... on PullRequest { ${head ? 'headRefOid' : ''} ${page(list, true)} } }
  }`
  const nodes: Raw[] = [...first.nodes]
  let at = first.pageInfo
  for (let more = 0; at.hasNextPage && more < LISTS[list].more; more++) {
    const { data, errors } = await gh.request<{ node: Raw }>(query, { id, after: at.endCursor })
    const node = data.node
    if (!node) throw refusalIn(errors) ?? new Error(errors[0]?.message ?? 'The pull request moved on')
    if (head && node.headRefOid !== head) throw new Error('The pull request moved on')
    const next = node[list]
    if (!next) throw refusalIn(errors) ?? new Error(errors[0]?.message ?? 'The pull request moved on')
    if (LISTS[list].counted && next.totalCount !== first.totalCount) throw new Error('The pull request moved on')
    nodes.push(...next.nodes)
    at = next.pageInfo
  }
  return { nodes: nodes.filter(Boolean), all: !at.hasNextPage }
}

/**
 * The pull request's commits, oldest first: as many pages as GitHub lists, its newest 250, then those before them. A
 * push while they're read fails it, as their pages would list two heads' commits. Read again at the same two ends,
 * those before are kept as `known` had them: they're the same commits. Where GitHub can't give them, as a comparison
 * too big to give in time, the newest are listed alone.
 */
async function readCommits(gh: GitHub, repo: string, raw: Raw, known?: Pull, force = false): Promise<Commit[]> {
  const total: number = raw.commits.totalCount
  // When both ends and total commit count match a previous read, `headCommit` gave fresh head checks, and no unreturned
  // older commit was still pending, reuse `known.commits` while merging fresh checks from page 1 and `headCommit`.
  if (
    !force &&
    known &&
    raw.commits.pageInfo.hasNextPage &&
    raw.headCommit &&
    known.baseOid === raw.baseRefOid &&
    known.headOid === raw.headRefOid &&
    known.commitCount === total &&
    (known.commits.length === total || known.commits.length > 250)
  ) {
    const headNode = raw.headCommit.nodes?.[0]?.commit
    const last = known.commits.at(-1)
    const pageOneChecks = new Map<string, Checks | null>()
    for (const node of (raw.commits.nodes as Raw[]) ?? []) {
      if (node?.commit?.oid) pageOneChecks.set(node.commit.oid, toChecks(node.commit.statusCheckRollup?.state))
    }
    const hasUncheckedPending = known.commits.some(
      (commit) => commit.checks === 'pending' && !pageOneChecks.has(commit.oid) && commit.oid !== headNode?.oid,
    )
    if (!hasUncheckedPending && headNode && last && headNode.oid === last.oid) {
      const headChecks = toChecks(headNode.statusCheckRollup?.state)
      let changed = false
      const merged = known.commits.map((commit, index) => {
        const nextChecks =
          index === known.commits.length - 1
            ? headChecks
            : pageOneChecks.has(commit.oid)
              ? pageOneChecks.get(commit.oid)!
              : commit.checks
        if (nextChecks === commit.checks) return commit
        changed = true
        return { ...commit, checks: nextChecks }
      })
      return changed ? merged : known.commits
    }
  }
  const { nodes } = await restOf(gh, raw.id, 'commits', raw.commits, raw.headRefOid)
  const listed = nodes.map((node) => toCommit(node.commit))
  if (total <= listed.length) return listed
  const kept =
    !force && known && known.baseOid === raw.baseRefOid && known.headOid === raw.headRefOid ? known.commits : []
  const prefix = kept.length > listed.length ? kept.slice(0, kept.length - listed.length) : []
  if (prefix.length && !prefix.some((commit) => commit.checks === 'pending')) return [...prefix, ...listed]
  const ends = { repo, base: raw.baseRefOid, head: raw.headRefOid, total }
  return [...(await readEarlier(gh, ends, listed).catch(() => [])), ...listed]
}

// GitHub's REST lists a comparison's commits, and its GraphQL reads nodes by their IDs, 100 at a time at most. The
// pages read before the newest 250 stop a pull request's list at about 1,000 commits.
const COMMITS_PAGE = 100
const EARLIER_PAGES = 8

type Compared = { total_commits: number; commits: { sha: string; node_id: string }[] }

/**
 * The commits before those listed, from a comparison of the pull request's two ends: as GitHub lists them all, oldest
 * first. As many pages of them as EARLIER_PAGES reach back, the newest first: past that, the oldest are left out.
 * They're read as the list reads the others, with their checks. Only where the comparison counts as many commits as
 * the pull request, and lists none of those listed before where the list starts, and only those after: GitHub can
 * order a few commits otherwise in each, as merges whose clocks were set apart, and across where the two meet there'd
 * be no telling which come before. None are read then.
 */
async function readEarlier(
  gh: GitHub,
  ends: { repo: string; base: string; head: string; total: number },
  listed: Commit[],
): Promise<Commit[]> {
  const missing = ends.total - listed.length
  // The page the first commit listed is on, so where the two lists meet is on it.
  const last = Math.floor(missing / COMMITS_PAGE) + 1
  const first = Math.max(1, last - EARLIER_PAGES + 1)
  const pages = await Promise.all(
    Array.from({ length: last - first + 1 }, (_, n) =>
      gh.rest<Compared>(
        `/repos/${ends.repo}/compare/${ends.base}...${ends.head}?per_page=${COMMITS_PAGE}&page=${first + n}`,
      ),
    ),
  )
  const found = pages.flatMap((answer) => answer.commits)
  const meet = missing - (first - 1) * COMMITS_PAGE
  const earlier = found.slice(0, meet)
  const after = found.slice(meet)
  const oids = new Set(listed.map((commit) => commit.oid))
  const agree =
    pages.every((answer) => answer.total_commits === ends.total) &&
    after.length > 0 &&
    after.every((commit) => oids.has(commit.sha)) &&
    !earlier.some((commit) => oids.has(commit.sha))
  if (!agree) return []
  const batches = await Promise.all(
    Array.from({ length: Math.ceil(earlier.length / COMMITS_PAGE) }, (_, n) =>
      gh.query<{ nodes: Raw[] }>(EARLIER, {
        ids: earlier.slice(n * COMMITS_PAGE, (n + 1) * COMMITS_PAGE).map((commit) => commit.node_id),
      }),
    ),
  )
  const read = batches.flatMap(({ nodes }) => nodes)
  // A commit GitHub can't read leaves a gap: none are read then.
  return read.some((node) => !node) ? [] : read.map(toCommit)
}

const EARLIER = `query($ids: [ID!]!) { nodes(ids: $ids) { ... on Commit { ${LISTED_COMMIT} } } }`

export type Verdict = 'approved' | 'changes' | 'commented' | 'dismissed' | 'pending'

export interface ThreadComment extends Post {
  reviewId: string | null
  diffHunk: string
}

export interface ReviewThread {
  id: string
  path: string
  /** The line in the file as it is now, on the side the thread is on. Null once the code it was on has changed. */
  line: number | null
  originalLine: number | null
  side: 'old' | 'new'
  resolved: boolean
  resolvedBy: string | null
  outdated: boolean
  onFile: boolean
  comments: ThreadComment[]
  total: number
}

export type Entry =
  | { kind: 'comment'; id: string; at: string; post: Post }
  | { kind: 'review'; id: string; at: string; post: Post; verdict: Verdict; threads: ReviewThread[] }
  | { kind: 'commits'; id: string; at: string; commits: Commit[] }
  | { kind: 'forcePushed'; id: string; at: string; actor: Author | null; before: string | null; after: string | null }
  | { kind: 'ready' | 'draft' | 'closed' | 'reopened' | 'autoMerge'; id: string; at: string; actor: Author | null }
  | { kind: 'requested' | 'unrequested'; id: string; at: string; actor: Author | null; reviewer: Who | null }
  | { kind: 'dismissed'; id: string; at: string; actor: Author | null; whose: string | null; message: string | null }
  | { kind: 'renamed'; id: string; at: string; actor: Author | null; from: string; to: string }
  | { kind: 'rebased'; id: string; at: string; actor: Author | null; from: string; to: string }
  | { kind: 'merged'; id: string; at: string; actor: Author | null; into: string; commit: string | null }

/** Where a pull request starts and ends, and how many files GitHub counts in it: its first answer says. */
export type PullHeads = Pick<Pull, 'ref' | 'baseOid' | 'headOid' | 'changedFiles'>

/** The branch a pull request merges, as GitHub names it: a fork's is `owner:branch`. */
export const headLabel = (pull: Pick<Pull, 'cross' | 'headOwner' | 'head'>) =>
  joinHead(pull.cross ? pull.headOwner : null, pull.head)

/** Whether an entry is someone's post, a comment or a review, and not an event. */
export const isPost = (entry: Entry): entry is Extract<Entry, { kind: 'comment' | 'review' }> =>
  entry.kind === 'comment' || entry.kind === 'review'

export function reviewStanding(pull: Pull): ReviewStanding {
  if (pull.review === 'approved' || pull.review === 'changes' || pull.review === 'draft') return pull.review
  return pull.requested.length ? 'awaiting' : pull.review
}

/** Where a pull request stands on merging: done, closed, in conflict, behind its base, clear, or not known yet. */
export type MergeStanding = 'merged' | 'closed' | 'conflicts' | 'behind' | 'clean' | 'checking'

export function mergeStanding(pull: Pull): MergeStanding {
  if (pull.state === 'merged' || pull.state === 'closed') return pull.state
  if (pull.merge === 'conflicts') return 'conflicts'
  if (pull.behind) return 'behind'
  return pull.merge === 'clean' ? 'clean' : 'checking'
}

/** A changed file as GitHub's pull request lists it: whether the reader ticked it viewed there. */
export interface ChangedFileSummary {
  path: string
  viewedOnGitHub: GitHubTick
  /** Renamed, or copied: it came from another path, which only GitHub's REST list of the files names. */
  renamed: boolean
}

const toFileSummary = (raw: Raw): ChangedFileSummary => ({
  path: raw.path,
  viewedOnGitHub: raw.viewerViewedState,
  renamed: raw.changeType === 'RENAMED' || raw.changeType === 'COPIED',
})

/**
 * A pull request's changed files on their own at its head `headOid`, as far as its page reads them, a point for every
 * 100, and whether that was all of them. Fails once a push has moved the head on: GitHub lists the files at its newest.
 */
export async function readFileSummaries(
  gh: GitHub,
  id: string,
  headOid: string,
): Promise<{ files: ChangedFileSummary[]; whole: boolean }> {
  const query = `query($id: ID!) { node(id: $id) { ... on PullRequest { headRefOid ${page('files', false)} } } }`
  const { data, errors } = await gh.request<{ node: Raw }>(query, { id })
  const node = data.node
  if (!node) throw refusalIn(errors) ?? new Error(errors[0]?.message ?? 'The pull request moved on')
  if (node.headRefOid !== headOid) throw new Error('The pull request moved on')
  const { nodes, all } = await restOf(gh, id, 'files', node.files, headOid)
  return { files: nodes.map(toFileSummary), whole: all }
}

export interface Pull {
  id: string
  ref: IssueRef
  url: string
  title: string
  state: PullState
  post: Post
  mergedBy: Author | null
  mergedAt: string | null
  updatedAt: string
  base: string
  head: string
  headOwner: string | null
  cross: boolean
  baseOid: string
  headOid: string
  additions: number
  deletions: number
  changedFiles: number
  review: Review
  merge: Merge | null
  /** Behind its base, where the base requires it to be up to date. */
  behind: boolean
  checks: Checks | null
  labels: Label[]
  assignees: Person[]
  requested: Who[]
  verdicts: { verdict: Verdict; at: string; author: Author | null }[]
  /** Oldest first, all of them but where there are too many to read: then the oldest are left out. */
  commits: Commit[]
  commitCount: number
  files: ChangedFileSummary[]
  entries: Entry[]
  threads: ReviewThread[]
  /** Whether its conversation or its review threads go on past what is read of them, the latest left out. */
  cut: boolean
  /** Total timeline items counted on the first page, so unchanged paginated refreshes can skip `restOf('timelineItems')`. */
  timelineCount?: number
  /** Whether the timeline itself was truncated past the read limit (kept apart from `threads` for cached reuse). */
  timelineCut?: boolean
  /** The stack it's in, if any. */
  stack: Stack | null
}

type Raw = any // The raw answer isn't typed field by field.

// A review is dated when it was submitted, not when its writer started it.
const reviewedAt = (raw: Raw): string => raw.submittedAt ?? raw.createdAt
const verdictOf = (raw: Raw): Verdict => VERDICTS[raw.state] ?? 'commented'

function toReviewer(raw: Raw): Who | null {
  const who = raw?.requestedReviewer
  if (!who) return null
  if (who.kind === 'Team')
    return { login: null, name: who.name, avatarUrl: who.avatarUrl, team: `${who.organization?.login}/${who.slug}` }
  return { login: who.login, avatarUrl: who.avatarUrl, bot: who.kind === 'Bot' }
}

const VERDICTS: Record<string, Verdict> = {
  APPROVED: 'approved',
  CHANGES_REQUESTED: 'changes',
  COMMENTED: 'commented',
  DISMISSED: 'dismissed',
  PENDING: 'pending',
}

function toThread(raw: Raw): ReviewThread {
  const comments = (raw.comments.nodes as Raw[]).filter(Boolean).map((comment): ThreadComment => ({
    ...toPost(comment),
    reviewId: comment.pullRequestReview?.id ?? null,
    diffHunk: comment.diffHunk ?? '',
  }))
  return {
    id: raw.id,
    path: raw.path,
    line: raw.line,
    originalLine: raw.originalLine,
    side: raw.diffSide === 'LEFT' ? 'old' : 'new',
    resolved: raw.isResolved,
    resolvedBy: raw.resolvedBy?.login ?? null,
    outdated: raw.isOutdated,
    onFile: raw.subjectType === 'FILE',
    comments,
    total: raw.comments.totalCount,
  }
}

function toEntries(nodes: Raw[], threads: ReviewThread[]): Entry[] {
  const byReview = new Map<string, ReviewThread[]>()
  for (const thread of threads) {
    const review = thread.comments[0]?.reviewId
    if (review) byReview.set(review, [...(byReview.get(review) ?? []), thread])
  }
  const entries: Entry[] = []
  for (const node of nodes) {
    if (!node) continue
    const actor = toAuthor(node.actor)
    const base = { id: node.id, at: node.createdAt }
    switch (node.kind) {
      case 'IssueComment':
        entries.push({ kind: 'comment', ...base, post: toPost(node) })
        break
      case 'PullRequestReview': {
        const threadsOf = byReview.get(node.id) ?? []
        const verdict = verdictOf(node)
        // A review that only answered inside threads shows as those answers, under the review that started each.
        if (verdict === 'commented' && !node.bodyHTML && !threadsOf.length) break
        entries.push({
          kind: 'review',
          id: node.id,
          at: reviewedAt(node),
          post: toPost({ ...node, createdAt: reviewedAt(node) }),
          verdict,
          threads: threadsOf,
        })
        break
      }
      case 'PullRequestCommit': {
        const commit = toCommit(node.commit)
        const last = entries.at(-1)
        if (last?.kind === 'commits') {
          last.commits.push(commit)
          last.at = commit.at
        } else entries.push({ kind: 'commits', id: node.id, at: commit.at, commits: [commit] })
        break
      }
      default: {
        const event = EVENTS[node.kind]
        if (event) entries.push(event.entry(node, { ...base, actor }))
      }
    }
  }
  return entries
}

function refreshEntries(
  entries: Entry[],
  threads: ReviewThread[],
  freshChecks: ReadonlyMap<string, Checks | null>,
): Entry[] {
  const byReview = new Map<string, ReviewThread[]>()
  for (const thread of threads) {
    const review = thread.comments[0]?.reviewId
    if (review) byReview.set(review, [...(byReview.get(review) ?? []), thread])
  }
  return entries.map((entry) => {
    if (entry.kind === 'review') return { ...entry, threads: byReview.get(entry.id) ?? [] }
    if (entry.kind === 'commits') {
      let changed = false
      const commits = entry.commits.map((commit) => {
        if (!freshChecks.has(commit.oid)) return commit
        const nextChecks = freshChecks.get(commit.oid)!
        if (nextChecks === commit.checks) return commit
        changed = true
        return { ...commit, checks: nextChecks }
      })
      return changed ? { ...entry, commits } : entry
    }
    return entry
  })
}

/**
 * Reads a pull request with its conversation, reviews, threads and commits. About 2 points, more for long ones.
 * `onHeads` hears where it starts and ends from the first answer, before a long one's other pages, so what it changed
 * can be read meanwhile. Read again, it keeps what `known`, the read before, had of what can't have changed unless
 * `force` asks for a full re-read.
 */
export async function readPull(
  gh: GitHub,
  ref: IssueRef,
  onHeads?: (heads: PullHeads) => void,
  known?: Pull,
  force = false,
): Promise<Pull> {
  const [owner, name] = ref.repo.split('/')
  const { data, errors } = await gh.request<Raw>(PULL, { owner, name, number: ref.number })
  const raw = data.repository?.pullRequest
  if (!raw) {
    throw refusalIn(errors) ?? new Error(errors[0]?.message ?? 'No pull request in the answer')
  }
  onHeads?.({ ref, baseOid: raw.baseRefOid, headOid: raw.headRefOid, changedFiles: raw.changedFiles })

  const timelineCount = typeof raw.timelineItems.totalCount === 'number' ? raw.timelineItems.totalCount : undefined
  const pageOneTimelineChecks = new Map<string, Checks | null>()
  for (const node of (raw.timelineItems.nodes as Raw[]) ?? []) {
    if (node?.kind === 'PullRequestCommit' && node.commit?.oid)
      pageOneTimelineChecks.set(node.commit.oid, toChecks(node.commit.statusCheckRollup?.state))
  }
  const knownCommitOids = new Set(known?.commits.map((commit) => commit.oid) ?? [])
  const pendingOutsideFresh = (known?.entries ?? []).some(
    (entry) =>
      entry.kind === 'commits' &&
      entry.commits.some(
        (commit) =>
          commit.checks === 'pending' && !pageOneTimelineChecks.has(commit.oid) && !knownCommitOids.has(commit.oid),
      ),
  )
  const reuseTimeline =
    !force &&
    !!known &&
    !pendingOutsideFresh &&
    raw.updatedAt === known.updatedAt &&
    !!raw.timelineItems.pageInfo.hasNextPage &&
    timelineCount !== undefined &&
    known.timelineCount === timelineCount &&
    known.timelineCut !== undefined

  const [[timeline, threadNodes, files], commits] = await Promise.all([
    Promise.all([
      reuseTimeline ? Promise.resolve(null) : restOf(gh, raw.id, 'timelineItems', raw.timelineItems),
      restOf(gh, raw.id, 'reviewThreads', raw.reviewThreads),
      restOf(gh, raw.id, 'files', raw.files),
    ]),
    readCommits(gh, ref.repo, raw, known, force),
  ])
  const threads = threadNodes.nodes.map(toThread)
  const freshChecks = new Map<string, Checks | null>(pageOneTimelineChecks)
  for (const commit of commits) freshChecks.set(commit.oid, commit.checks)
  const entries = timeline ? toEntries(timeline.nodes, threads) : refreshEntries(known!.entries, threads, freshChecks)
  const timelineCut = timeline ? !timeline.all : known!.timelineCut!

  return {
    id: raw.id,
    ref,
    url: raw.url,
    title: raw.title,
    state: pullState(toState(raw.state), raw.isDraft),
    post: toPost(raw),
    mergedBy: toAuthor(raw.mergedBy),
    mergedAt: raw.mergedAt,
    updatedAt: raw.updatedAt,
    base: raw.baseRefName,
    head: raw.headRefName,
    headOwner: raw.headRepositoryOwner?.login ?? null,
    cross: raw.isCrossRepository,
    baseOid: raw.baseRefOid,
    headOid: raw.headRefOid,
    additions: raw.additions,
    deletions: raw.deletions,
    changedFiles: raw.changedFiles,
    review: toReview(raw),
    merge: toMerge(raw),
    behind: raw.mergeStateStatus === 'BEHIND',
    // The head's checks, on the last commit listed: GitHub's list of a pull request's commits ends at its head.
    checks: commits.at(-1)?.checks ?? null,
    labels: raw.labels?.nodes.filter(Boolean) ?? [],
    assignees: raw.assignees?.nodes.filter(Boolean) ?? [],
    requested: (raw.reviewRequests.nodes as Raw[]).map(toReviewer).filter((who) => who !== null),
    verdicts: (raw.latestOpinionatedReviews.nodes as Raw[]).filter(Boolean).map((review) => ({
      verdict: verdictOf(review),
      at: reviewedAt(review),
      author: toAuthor(review.author),
    })),
    commits,
    commitCount: raw.commits.totalCount,
    files: files.nodes.map(toFileSummary),
    entries,
    threads,
    cut: timelineCut || !threadNodes.all,
    ...(timelineCount !== undefined && { timelineCount }),
    timelineCut,
    stack: toStack(raw.stack, ref.repo),
  }
}
