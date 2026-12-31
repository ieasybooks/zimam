// Two branches compared, as a pull request from one into the other would show them before there's one: where each is,
// how far apart, the commits on the head, and an open pull request between them, once there's one.
import type { Checks } from '@/types'

import { readPushes } from './activity'
import { LISTED_COMMIT, toCommit, type Commit } from './commits'
import { ForbiddenError, NotFoundError, type GitHub } from './github'
import { splitHead, type CompareRef, type IssueRef } from './refs'

/** How the head stands to the base: ahead of it, behind it, both, or at the same commit. */
export type Standing = 'ahead' | 'behind' | 'diverged' | 'identical'

export interface Comparison {
  ref: CompareRef
  baseOid: string
  headOid: string
  standing: Standing
  /**
   * The commits on the head and not on the base, oldest first, as a pull request lists its own: all of them, but where
   * there are more than 1,000, when the oldest are left out.
   */
  commits: Commit[]
  /** How many there are: how far the head is ahead. */
  commitCount: number
  /** The commits on the base and not on the head. */
  behind: number
  /** The checks on the head's last commit, and who made it: whose commits the list needn't name. */
  checks: Checks | null
  author: string | null
  /** The open pull request from the head into the base, once someone opened one. */
  pull: IssueRef | null
}

/** Whether the head has commits the base hasn't: only then do the two have a diff, as a pull request's would. */
export const hasCommits = (comparison: Comparison) => comparison.commitCount > 0

/** Why two branches can't be compared: one of them isn't there. */
export class MissingBranch extends Error {
  constructor(readonly branch: string) {
    super(`No branch ${branch}`)
  }
}

const COMMITS = `pageInfo { hasPreviousPage startCursor } nodes { ${LISTED_COMMIT} }`

const COMPARISON = `
  query($owner: String!, $name: String!, $base: String!, $baseName: String!, $head: String!, $headName: String!) {
    repository(owner: $owner, name: $name) {
      ref(qualifiedName: $base) {
        target { oid }
        compare(headRef: $head) {
          behindBy status
          headTarget { oid }
          commits(last: 100) { totalCount ${COMMITS} }
        }
      }
      pullRequests(baseRefName: $baseName, headRefName: $headName, states: OPEN, first: 20) {
        nodes { number headRepositoryOwner { login } }
      }
    }
  }`

type Raw = any // The raw answer isn't typed field by field.

// The commits before a page, at the same two ends.
const EARLIER = `
  query($owner: String!, $name: String!, $base: String!, $head: String!, $before: String!) {
    repository(owner: $owner, name: $name) {
      ref(qualifiedName: $base) {
        target { oid }
        compare(headRef: $head) { headTarget { oid } commits(last: 100, before: $before) { ${COMMITS} } }
      }
    }
  }`

// How many pages of commits are read before the newest: past them, the oldest are left out.
const MORE_PAGES = 9

/**
 * All the commits on the head, as far back as they're read, from the newest page: the pages before it, as long as the
 * branches stay where the first page found them. Once either moves, it fails: the pages would list two heads' commits.
 * Read again with the branches where `known` found them, those before the newest page are kept as it had them.
 */
async function readCommits(
  gh: GitHub,
  branches: { owner: string; name: string; base: string; head: string },
  ends: { baseOid: string; headOid: string },
  newest: Raw,
  known?: Comparison,
  force = false,
): Promise<Commit[]> {
  const latest = (newest.nodes as Raw[]).filter(Boolean).map(toCommit)
  if (!force && known?.baseOid === ends.baseOid && known.headOid === ends.headOid) {
    const prefix = known.commits.slice(0, Math.max(0, known.commits.length - latest.length))
    if (!prefix.some((commit) => commit.checks === 'pending')) return [...prefix, ...latest]
  }
  const nodes: Raw[] = [...newest.nodes]
  let at = newest.pageInfo
  for (let more = 0; at.hasPreviousPage && more < MORE_PAGES; more++) {
    const { data, errors } = await gh.request<Raw>(EARLIER, { ...branches, before: at.startCursor })
    const ref = data.repository?.ref
    const compared = ref?.compare
    if (!compared) {
      const forbidden = errors.find((error) => error.type === 'FORBIDDEN')
      if (forbidden) throw new ForbiddenError(forbidden.message || 'Forbidden')
      const missing = errors.find((error) => error.type === 'NOT_FOUND')
      if (missing) throw new NotFoundError(missing.message || 'Not found')
    }
    if (ref?.target.oid !== ends.baseOid || compared?.headTarget.oid !== ends.headOid)
      throw new Error('The branches moved on')
    nodes.unshift(...compared.commits.nodes)
    at = compared.commits.pageInfo
  }
  return nodes.filter(Boolean).map(toCommit)
}

/**
 * Compares two branches. About a point, and one more for each 100 commits past the first that `known`, the read
 * before, didn't have at the same two ends. Throws MissingBranch when either isn't there, as GitHub says.
 */
export async function readComparison(
  gh: GitHub,
  ref: CompareRef,
  known?: Comparison,
  force = false,
): Promise<Comparison> {
  const [owner, name] = ref.repo.split('/')
  const head = splitHead(ref.repo, ref.head)
  const branches = { owner, name, base: `refs/heads/${ref.base}`, head: ref.head }
  const { data, errors } = await gh.request<Raw>(COMPARISON, { ...branches, baseName: ref.base, headName: head.branch })
  const repository = data.repository
  if (!repository) {
    const forbidden = errors.find((error) => error.type === 'FORBIDDEN')
    if (forbidden) throw new ForbiddenError(forbidden.message || 'Forbidden')
    const missing = errors.find((error) => error.type === 'NOT_FOUND')
    if (missing) throw new NotFoundError(missing.message || 'Not found')
    throw new Error(errors[0]?.message ?? 'No repository in the answer')
  }
  if (!repository.ref) throw new MissingBranch(ref.base)
  const compared = repository.ref.compare
  // GitHub can't compare some branches it has, as ones with no history in common.
  if (!compared) {
    const forbidden = errors.find((error) => error.type === 'FORBIDDEN')
    if (forbidden) throw new ForbiddenError(forbidden.message || 'Forbidden')
    if (errors.some((error) => error.type === 'NOT_FOUND')) throw new MissingBranch(ref.head)
    throw new Error(errors[0]?.message ?? 'No comparison in the answer')
  }
  const pull = (repository.pullRequests.nodes as Raw[]).find(
    (node) => node?.headRepositoryOwner?.login.toLowerCase() === head.owner.toLowerCase(),
  )
  const ends = { baseOid: repository.ref.target.oid, headOid: compared.headTarget.oid }
  const commits = await readCommits(gh, branches, ends, compared.commits, known, force)
  // The head's last commit, as the list reads it: a fork's head read on its own has no checks.
  const last = commits.at(-1)
  return {
    ref,
    ...ends,
    standing: compared.status.toLowerCase(),
    commits,
    commitCount: compared.commits.totalCount,
    behind: compared.behindBy,
    checks: last?.checks ?? null,
    author: last?.author.login ?? null,
    pull: pull ? { repo: ref.repo, number: pull.number } : null,
  }
}

/** A branch, with when it last changed and who changed it: its last push, or its last commit. */
export interface Branch {
  name: string
  at: string
  author: { login: string | null; name: string; avatarUrl: string }
}

// GitHub lists refs by name: the order it offers by date is for tags alone.
const BRANCHES = `
  query($owner: String!, $name: String!, $query: String) {
    repository(owner: $owner, name: $name) {
      defaultBranchRef { name }
      refs(refPrefix: "refs/heads/", query: $query, first: 100) {
        totalCount
        nodes { name target { ... on Commit { committedDate author { name avatarUrl(size: 64) user { login } } } } }
      }
    }
  }`

/** The first 100 branches by name, or those whose names hold `query`, with the default branch. A point. */
async function readNamed(gh: GitHub, repo: string, query: string | null) {
  const [owner, name] = repo.split('/')
  const { data, errors } = await gh.request<Raw>(BRANCHES, { owner, name, query })
  const repository = data.repository
  if (!repository) {
    const forbidden = errors.find((error) => error.type === 'FORBIDDEN')
    if (forbidden) throw new ForbiddenError(forbidden.message || 'Forbidden')
    const missing = errors.find((error) => error.type === 'NOT_FOUND')
    if (missing) throw new NotFoundError(missing.message || 'Not found')
    throw new Error(errors[0]?.message ?? 'No repository in the answer')
  }
  const branches: Branch[] = (repository.refs.nodes as Raw[]).filter(Boolean).map((node) => ({
    name: node.name,
    at: node.target?.committedDate ?? '',
    author: {
      login: node.target?.author?.user?.login ?? null,
      name: node.target?.author?.name ?? '',
      avatarUrl: node.target?.author?.avatarUrl ?? '',
    },
  }))
  return {
    defaultBranch: (repository.defaultBranchRef?.name as string | undefined) ?? null,
    branches,
    total: repository.refs.totalCount as number,
  }
}

/**
 * A repository's branches, the latest first: those pushed to in the last month, then the first 100 by name, by their
 * last commit. `complete`: whether that's all of them; past it, searchBranches finds the rest.
 */
export async function readBranches(
  gh: GitHub,
  repo: string,
): Promise<{ defaultBranch: string | null; branches: Branch[]; complete: boolean }> {
  // GitHub can keep its activity from a token that reads the branches, as one without access to it: they're still
  // listed, by their last commit.
  const [named, pushes] = await Promise.all([readNamed(gh, repo, null), readPushes(gh, repo).catch(() => [])])
  const pushed: Branch[] = pushes.map(({ branch, last, by }) => ({
    name: branch,
    at: last,
    author: { login: by?.login ?? null, name: by?.login ?? '', avatarUrl: by?.avatarUrl ?? '' },
  }))
  const listed = new Set(named.branches.map((branch) => branch.name))
  const complete = named.total <= named.branches.length
  // With every branch listed, one pushed to and not listed was deleted since.
  const fresh = pushed.filter((branch) => !complete || listed.has(branch.name))
  const freshNames = new Set(fresh.map((branch) => branch.name))
  const rest = named.branches
    .filter((branch) => !freshNames.has(branch.name))
    .toSorted((a, b) => b.at.localeCompare(a.at))
  return { defaultBranch: named.defaultBranch, branches: [...fresh, ...rest], complete }
}

/** The branches whose names hold `text`, which GitHub finds among all of them: the first 100. A point. */
export const searchBranches = async (gh: GitHub, repo: string, text: string) =>
  (await readNamed(gh, repo, text)).branches
