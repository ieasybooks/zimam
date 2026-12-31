// The reader's own branches without a pull request, as the list shows them beside its issues and pull requests: those
// they pushed to in the last month, in the workspace's repositories, that have commits their default branch hasn't.
import type { BranchItem, Checks, Repo } from '@/types'

import { KEPT_MS, readPushesStatus, readRepoActivityStatus, type Pushed } from './activity'
import { GitHubError, type GitHub } from './github'
import { toChecks } from './queries'
import { compareUrl } from './refs'

/** A branch the reader pushed to, in its repository, whether activity was unchanged (304), and the activity validator pair. */
type Own = Pushed & { repo: Repo; unchanged: boolean; validator?: string }
/** One still waiting for its pull request: the commit it's at, and that commit's checks. */
type Waiting = Own & { head: string; checks: Checks | null }

/** Last GraphQL `standing()` result for a pushed branch, so quiet minutes skip redundant checks. */
export interface BranchStandingMemo {
  checkedAt: number
  /** Timestamp of the branch's latest push when checked, even when `item` was null, so new pushes always re-check. */
  last?: string
  /** Activity ETag pair (`actorEtag\0repoEtag`) that produced this standing result, catching peer-updated validators. */
  validator?: string
  /** The listed BranchItem if still ahead with no PR, or null if not ahead / gone when checked. */
  item: BranchItem | null
}

export interface OwnBranchesOptions {
  /** Previously checked branches by id; reused when `/activity` answered 304 and the branch's check cadence isn't due. */
  known?: ReadonlyMap<string, BranchStandingMemo>
  /** Push timestamp when each excluded branch was observed with a PR, so a newer push/recreation rechecks it. */
  openedAt?: ReadonlyMap<string, string>
  /** Repositories whose open PRs changed since the last read, forcing an immediate `standing()` check. */
  prChangedRepos?: ReadonlySet<string>
  /** Explicit refresh: checks every pushed branch immediately regardless of cadence. */
  force?: boolean
  /** Called as soon as any repository's `/activity` validator advances (200) or before `standing()`, so callers can persist retry state bound to this workspace. */
  onActivityChanged?: () => void
  /** Called right before issuing a live `standing()` query so callers can persist retry state across switches/reloads. */
  onStandingStart?: () => void
}

// Match Syncer's check-refresh cadence: pending checks every minute, failing every 5 min, settled every 15 min.
const MINUTE = 60_000
const SLACK = 15_000
const CHECK_EVERY = { pending: MINUTE, failure: 5 * MINUTE, settled: 15 * MINUTE }

function standingDue(
  own: Own,
  memo: BranchStandingMemo | undefined,
  now: number,
  options?: OwnBranchesOptions,
): boolean {
  if (options?.force || !own.unchanged || options?.prChangedRepos?.has(own.repo.id) || !memo) return true
  if (memo.last !== own.last || memo.validator !== own.validator) return true
  const every =
    memo.item?.checks === 'pending'
      ? CHECK_EVERY.pending
      : memo.item?.checks === 'failure'
        ? CHECK_EVERY.failure
        : CHECK_EVERY.settled
  return now - memo.checkedAt >= every - SLACK
}

// Whether each branch still has commits its default branch hasn't, which the default branch itself hasn't, whether
// anyone opened a pull request from it, and the commit it's at, with its checks.
const STANDING = (at: number) => `
  b${at}: repository(owner: $o${at}, name: $n${at}) {
    defaultBranchRef { compare(headRef: $h${at}) { aheadBy } }
    ref(qualifiedName: $r${at}) {
      associatedPullRequests(first: 1, states: [OPEN, CLOSED, MERGED]) { totalCount }
      target { oid ... on Commit { statusCheckRollup { state } } }
    }
  }`
const BATCH = 25

type Raw = any // The raw answer isn't typed field by field.

/**
 * Of the branches pushed to, those still there, ahead of their default branch, with no pull request from them, and
 * those found with one, which keep it: a closed or merged one counts.
 */
async function standing(gh: GitHub, pushed: Own[]): Promise<{ waiting: Waiting[]; opened: Own[]; unsure: Own[] }> {
  const waiting: Waiting[] = []
  const opened: Own[] = []
  const unsureBranches: Own[] = []
  for (let start = 0; start < pushed.length; start += BATCH) {
    const batch = pushed.slice(start, start + BATCH)
    const variables: Record<string, string> = {}
    batch.forEach(({ repo, branch }, at) => {
      const [owner, name] = repo.fullName.split('/')
      Object.assign(variables, {
        [`o${at}`]: owner,
        [`n${at}`]: name,
        [`h${at}`]: branch,
        [`r${at}`]: `refs/heads/${branch}`,
      })
    })
    const declared = batch.map((_, at) => `$o${at}: String!, $n${at}: String!, $h${at}: String!, $r${at}: String!`)
    const query = `query(${declared.join(', ')}) { ${batch.map((_, at) => STANDING(at)).join(' ')} }`
    // A branch that's gone comes back as GitHub's NOT_FOUND at its place, beside the others. A comparison GitHub can't
    // make, as of a long branch, errs at its place too: the branch is there and its own still, with commits likely.
    // An error at no branch's place isn't an answer, so the branches stay as they were.
    const { data, errors } = await gh.request<Record<string, Raw>>(query, variables)
    const unsure = new Set<unknown>()
    for (const error of errors) {
      if (error.type === 'NOT_FOUND') continue
      if (!error.path) throw new Error(error.message)
      unsure.add(error.path[0])
    }
    batch.forEach((each, at) => {
      const found = data[`b${at}`]
      if (!found?.ref) {
        if (unsure.has(`b${at}`)) unsureBranches.push(each)
        return
      }
      const ahead = found.defaultBranchRef?.compare?.aheadBy
      if (found.ref.associatedPullRequests.totalCount > 0) opened.push(each)
      else if (ahead === undefined ? unsure.has(`b${at}`) : ahead > 0)
        waiting.push({
          ...each,
          head: found.ref.target.oid,
          checks: toChecks(found.ref.target.statusCheckRollup?.state),
        })
    })
  }
  return { waiting, opened, unsure: unsureBranches }
}

/** What tells a listed branch apart. GitHub doesn't mind the case of a repository's name, but git does a branch's. */
export const branchIdOf = (repo: string, branch: string) => `branch ${repo.toLowerCase()} ${branch}`
const idOf = ({ repo, branch }: Own) => branchIdOf(repo.fullName, branch)

function toItem(own: Waiting): BranchItem {
  const { repo, branch, first, last, by, head, checks } = own
  return {
    id: idOf(own),
    kind: 'branch',
    branch,
    head,
    repoId: repo.id,
    number: null,
    title: branch,
    url: compareUrl({ repo: repo.fullName, base: null, head: branch }),
    state: 'open',
    notPlanned: false,
    author: by,
    assignees: [],
    labels: [],
    comments: 0,
    createdAt: first,
    updatedAt: last,
    review: null,
    checks,
    merge: null,
    diff: null,
  }
}

/** Whether GitHub refused a repository's record to the token, as one without access to it: it has no branches to show. */
const refused = (error: unknown) => error instanceof GitHubError && (error.kind === 'auth' || error.kind === 'query')

// As many repositories' records are asked at once as the client asks GitHub at once.
const AT_ONCE = 4

/**
 * The branches `login` pushed to in each repository, a few repositories at a time. Once one fails, as when GitHub asks
 * to wait, nothing more is asked: no other repository, nor the next page of one still being read. A repository that
 * refuses has none.
 */
async function readAllPushes(
  gh: GitHub,
  login: string,
  repos: Repo[],
  watchRepoActivity: boolean,
  onActivityChanged?: () => void,
): Promise<Own[]> {
  const found: Own[][] = []
  const stop = new AbortController()
  let next = 0
  let notified = false
  const markChanged = () => {
    if (notified) return
    notified = true
    onActivityChanged?.()
  }
  async function reader() {
    while (!stop.signal.aborted && next < repos.length) {
      const at = next++
      const repo = repos[at]
      try {
        const {
          pushes,
          unchanged: actorUnchanged,
          etag: actorEtag,
        } = await readPushesStatus(gh, repo.fullName, login, stop.signal)
        if (!actorUnchanged) markChanged()
        // When tracking standing memos, also check the repo's 1-item activity feed (free on 304) so a collaborator's
        // push or deletion on a shared branch invalidates `unchanged` immediately.
        let unchanged = actorUnchanged
        let repoEtag: string | undefined
        if (watchRepoActivity && pushes.length > 0) {
          const repoStatus = await readRepoActivityStatus(gh, repo.fullName, stop.signal)
          if (!repoStatus.unchanged) markChanged()
          unchanged = actorUnchanged && repoStatus.unchanged
          repoEtag = repoStatus.etag
        }
        const validator = actorEtag || repoEtag ? `${actorEtag ?? ''}\0${repoEtag ?? ''}` : undefined
        found[at] = pushes.map((each) => ({ ...each, repo, unchanged, validator }))
      } catch (error) {
        if (!refused(error)) {
          stop.abort(error)
          throw error
        }
        found[at] = []
      }
    }
  }
  await Promise.all(Array.from({ length: AT_ONCE }, reader))
  return found.flat()
}

/**
 * The branches `login` pushed to in the last month in these repositories that have no pull request yet, as list
 * items, and the ids of those found with one, which a later read can leave out: `opened`, those known so. Only
 * repositories pushed to in that month are asked: a REST request for every 100 of the reader's changes in each, free
 * when nothing changed, then a query for every 25 branches found. Fails, as a network that's down or GitHub asking to
 * wait makes it, but for a repository that refuses.
 */
export async function readOwnBranches(
  gh: GitHub,
  login: string,
  repos: Repo[],
  now: number,
  opened: ReadonlySet<string>,
  options?: OwnBranchesOptions,
): Promise<{
  branches: BranchItem[]
  opened: string[]
  openedTimes: Map<string, string>
  checked: Map<string, BranchStandingMemo>
}> {
  const recent = repos.filter((repo) => !repo.isArchived && repo.pushedAt && now - Date.parse(repo.pushedAt) < KEPT_MS)
  const pushed = await readAllPushes(gh, login, recent, !!options?.known, options?.onActivityChanged)
  // A record kept from an earlier read can still have a push the month since left behind. Reconsider an excluded branch
  // on explicit refresh, when it has a newer push than when its PR was observed, or when its timestamp is unknown.
  const active = pushed.filter((own) => {
    if (now - Date.parse(own.last) >= KEPT_MS) return false
    const id = idOf(own)
    if (!opened.has(id)) return true
    if (options?.force) return true
    if (!options?.openedAt) return false
    const excludedAt = options.openedAt.get(id)
    return excludedAt === undefined || own.last > excludedAt
  })
  const due: Own[] = []
  const keptBranches = new Map<string, BranchItem>()
  const checked = new Map<string, BranchStandingMemo>()
  for (const own of active) {
    const id = idOf(own)
    const memo = options?.known?.get(id)
    if (standingDue(own, memo, now, options)) {
      due.push(own)
    } else if (memo) {
      checked.set(id, memo)
      if (memo.item) keptBranches.set(id, memo.item)
    }
  }
  if (due.length) options?.onStandingStart?.()
  const found = due.length ? await standing(gh, due) : { waiting: [], opened: [], unsure: [] }
  const openedIds = found.opened.map(idOf)
  const openedTimes = new Map(found.opened.map((each) => [idOf(each), each.last]))
  const openedSet = new Set(openedIds)
  const unsureSet = new Set(found.unsure.map(idOf))
  const freshItems = new Map(found.waiting.map((each) => [idOf(each), toItem(each)]))
  for (const own of due) {
    const id = idOf(own)
    if (openedSet.has(id) || unsureSet.has(id)) continue
    checked.set(id, {
      checkedAt: now,
      last: own.last,
      ...(own.validator !== undefined && { validator: own.validator }),
      item: freshItems.get(id) ?? null,
    })
  }
  const branches: BranchItem[] = []
  for (const own of active) {
    const id = idOf(own)
    const item = freshItems.get(id) ?? keptBranches.get(id)
    if (item) branches.push(item)
  }
  return { branches, opened: openedIds, openedTimes, checked }
}
