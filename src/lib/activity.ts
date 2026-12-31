// What GitHub's record of a repository's activity says of its branches: which were pushed to in the last month, when,
// and by whom.
import type { Person } from '@/types'

import { keptEtag, wasKeptUnchanged, type GitHub } from './github'

/** A change to one of a repository's refs, as the record has it. */
interface Activity {
  ref: string
  timestamp: string
  activity_type: 'push' | 'force_push' | 'branch_creation' | 'branch_deletion' | 'pr_merge' | 'merge_queue_merge'
  actor: { login: string; avatar_url: string } | null
}

/** How far back the record is read: GitHub keeps a month of it. */
export const KEPT_MS = 30 * 86_400_000

/** A branch pushed to in the month: when first and last, and who pushed last, if GitHub still knows them. */
export interface Pushed {
  branch: string
  first: string
  last: string
  by: Person | null
}

const HEADS = 'refs/heads/'
// A pull request someone merges into a branch is its author's work landing there: not a push of the one who merged it.
const MERGES = new Set<Activity['activity_type']>(['pr_merge', 'merge_queue_merge'])
// GitHub's merge queue pushes branches of its own, as `gh-readonly-queue/main/pr-12-…`.
const QUEUE = 'gh-readonly-queue/'

/**
 * Like `readPushes`, and also reports whether GitHub answered 304 Not Modified so callers can skip redundant follow-up
 * queries on quiet minutes.
 */
export async function readPushesStatus(
  gh: GitHub,
  repo: string,
  actor?: string,
  stop?: AbortSignal,
): Promise<{ pushes: Pushed[]; unchanged: boolean; etag?: string }> {
  const params = new URLSearchParams({ time_period: 'month', per_page: '100', ...(actor && { actor }) })
  const path = `/repos/${repo}/activity?${params}`
  const activity = await gh.restKept<Activity>(path, actor ? Infinity : 1, stop)
  const unchanged = wasKeptUnchanged(gh, path)
  const etag = keptEtag(gh, path)
  // Each branch as its latest changes have it, until a deletion: before that, it was another branch of the same name.
  const found = new Map<string, { pushed: Pushed | null; ended: boolean }>()
  for (const change of activity) {
    if (!change.ref.startsWith(HEADS)) continue
    const branch = change.ref.slice(HEADS.length)
    if (branch.startsWith(QUEUE) || (actor && MERGES.has(change.activity_type))) continue
    const deleted = change.activity_type === 'branch_deletion'
    const known = found.get(branch)
    if (!known) {
      const by = change.actor && { login: change.actor.login, avatarUrl: change.actor.avatar_url }
      const at = change.timestamp
      found.set(branch, { pushed: deleted ? null : { branch, first: at, last: at, by }, ended: deleted })
    } else if (!known.ended) {
      if (deleted) known.ended = true
      else if (known.pushed) known.pushed.first = change.timestamp
    }
  }
  return { pushes: [...found.values()].flatMap(({ pushed }) => pushed ?? []), unchanged, etag }
}

/**
 * The branches pushed to in a repository in the last month, the latest first, or only `actor`'s pushes, but merges: a
 * branch deleted since, and the merge queue's, left out. Everyone's are read from the record's latest 100 changes, as
 * a busy repository's month can run to many pages; `actor`'s from the whole month, a request for every 100 changes,
 * until `stop` is aborted. Free when nothing changed since this client last asked.
 */
export async function readPushes(gh: GitHub, repo: string, actor?: string, stop?: AbortSignal): Promise<Pushed[]> {
  return (await readPushesStatus(gh, repo, actor, stop)).pushes
}

/**
 * Checks whether any branch activity occurred in `repo` (including collaborators' pushes on shared branches), returning
 * both 304 status and the current ETag validator so standing memos stay bound to the validator that produced them.
 */
export async function readRepoActivityStatus(
  gh: GitHub,
  repo: string,
  stop?: AbortSignal,
): Promise<{ unchanged: boolean; etag?: string }> {
  const path = `/repos/${repo}/activity?time_period=month&per_page=1`
  await gh.restKept<Activity>(path, 1, stop)
  return { unchanged: wasKeptUnchanged(gh, path), etag: keptEtag(gh, path) }
}

/** Whether any branch activity occurred in `repo` since the last check (304 Not Modified). */
export async function readRepoActivityUnchanged(gh: GitHub, repo: string, stop?: AbortSignal): Promise<boolean> {
  return (await readRepoActivityStatus(gh, repo, stop)).unchanged
}
