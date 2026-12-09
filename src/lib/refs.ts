/** Where an issue lives: `owner/name#number`, the way GitHub writes a reference. */
export interface IssueRef {
  repo: string
  number: number
}

// A repository's `owner/name` and an issue's number, as GitHub allows them.
const REPO = String.raw`[\w.-]+/[\w.-]+`
const NUMBER = String.raw`[1-9]\d{0,8}`
const REF = new RegExp(`^(${REPO})#(${NUMBER})$`)

export function parseRef(text: string | null | undefined): IssueRef | null {
  const match = REF.exec(text ?? '')
  return match ? { repo: match[1], number: Number(match[2]) } : null
}

export const formatRef = (ref: IssueRef) => `${ref.repo}#${ref.number}`

/** What tells a reference apart. GitHub doesn't mind the case of a repository's name, so neither does this. */
export const refKey = (ref: IssueRef) => formatRef(ref).toLowerCase()

export const sameRef = (a: IssueRef | null, b: IssueRef | null) =>
  !!a && !!b && a.number === b.number && refKey(a) === refKey(b)

// --- A pull request's page: GitHub's address, on Zimam's host ---

/**
 * The parts of a pull request beside its diff. An address names one, as GitHub's names its tab; the conversation none.
 * Only a pull request in a stack has the stack, which comes last so the others keep their keys.
 */
export const PULL_PARTS = ['files', 'conversation', 'commits', 'checks', 'areas', 'stack'] as const
export type PullPart = (typeof PULL_PARTS)[number]

/** The commits a diff shows: the last, and the commit before the first, which is the last's parent for one alone. */
export interface Run {
  before: string | null
  last: string
}

/** The part a page of its own shows beside its diff, and the commits the diff shows. */
export interface At {
  part: PullPart
  run: Run | null
}

/** Where a pull request page is: the pull request, the part beside its diff, and the commits the diff shows. */
export interface PullAddress extends At {
  ref: IssueRef
}

// The files and the commits can name the commits the diff shows, as GitHub's do: one commit, `/commits/<sha>`, or the
// changes from one commit to another, `/files/<sha>..<sha>`.
/** Whether a part's address names the commits the diff shows. */
export const namesRun = (part: PullPart) => part === 'files' || part === 'commits'
const SHA = '[0-9a-f]{7,40}'
const RUN = `(?:(${SHA})\\.\\.)?(${SHA})`
const runAt = (before: string | undefined, last: string | undefined): Run | null =>
  last ? { before: before ?? null, last } : null
const runText = ({ before, last }: Run) => `${before ? `${before}..` : ''}${last}`
// GitHub's newer page for a pull request's files is `/changes`, which names the commits shown as `/files` does.
const PULL_PATH = new RegExp(
  `^/(${REPO})/pull/(${NUMBER})(?:/(${[...PULL_PARTS.filter((part) => part !== 'conversation'), 'changes'].join('|')})(?:/${RUN})?)?/?$`,
)

// The app's own base, under which its addresses go.
const BASE = import.meta.env.BASE_URL.slice(0, -1)

/** The pull request page a path names, without the app's base, or null. */
function parsePull(path: string): PullAddress | null {
  const match = PULL_PATH.exec(path)
  if (!match) return null
  const part = match[3] === 'changes' ? 'files' : ((match[3] as PullPart | undefined) ?? 'conversation')
  return {
    ref: { repo: match[1], number: Number(match[2]) },
    part,
    run: namesRun(part) ? runAt(match[4], match[5]) : null,
  }
}

/** A pull request page's path. Beside a part that doesn't name them, the commits shown stay out. */
export function pullPath({ ref, part, run }: PullAddress): string {
  const named = run && namesRun(part) ? `/${runText(run)}` : ''
  return `${BASE}/${ref.repo}/pull/${ref.number}${part === 'conversation' ? '' : `/${part}`}${named}`
}

// --- Two branches compared, before there's a pull request: GitHub's compare page, on Zimam's host ---

/**
 * What a compare page's address names: a repository, the branch the changes would merge into, and the branch with
 * them. The base is the repository's default branch until named, and a page without a head asks for one. A head in a
 * fork is `owner:branch`.
 */
export interface CompareAddress {
  repo: string
  base: string | null
  head: string | null
}

/** Two branches compared: the changes on `head` since it left `base`, as a pull request from one into the other has. */
export interface CompareRef {
  repo: string
  base: string
  head: string
}

const COMPARE_PATH = new RegExp(`^/(${REPO})/compare(?:/(.+?))?/?$`)

// A branch's name in an address: only what an address can't hold is escaped, so a name reads as GitHub writes it.
const encodeBranch = (name: string) =>
  encodeURIComponent(name).replace(/%(2F|3A|40)/g, (code) => decodeURIComponent(code))

/**
 * The compare page a path names, without the app's base, or null. GitHub's `base...head` compares from where the two
 * met, as a pull request does. Its `base..head`, which compares the two as they are, is no page here. A head named
 * with the repository's own owner is its own branch, and is named alone, as every other way to it names it.
 */
function parseCompare(path: string): CompareAddress | null {
  const match = COMPARE_PATH.exec(path)
  if (!match) return null
  const repo = match[1]
  if (!match[2]) return { repo, base: null, head: null }
  let named: string
  try {
    named = decodeURIComponent(match[2])
  } catch {
    return null
  }
  // Git keeps `..` out of a branch's name, so the first `...` parts the two.
  const at = named.indexOf('...')
  const [base, head] = at < 0 ? [null, named] : [named.slice(0, at), named.slice(at + 3)]
  if (head.includes('..') || base === '' || !head) return null
  return { repo, base, head: ownHead(repo, head) ? splitHead(repo, head).branch : head }
}

/** A compare page's path on its host, as GitHub writes it: without a head, the page that asks for one. */
function compareRoute({ repo, base, head }: CompareAddress): string {
  const named = head ? `/${base ? `${encodeBranch(base)}...` : ''}${encodeBranch(head)}` : ''
  return `/${repo}/compare${named}`
}

/** A compare page's path on Zimam's host. */
export const comparePath = (address: CompareAddress) => `${BASE}${compareRoute(address)}`

// GitHub's compare page has no parts, and a branch's name can hold a slash, so a comparison's path can't go on to name
// its part and its commits as a pull request's does. Its query names them instead: `?part=commits&commits=<sha>`, or
// `?commits=<sha>..<sha>` beside the files, which it shows by default.
const PART_PARAM = 'part'
const RUN_PARAM = 'commits'
const RUN_ALONE = new RegExp(`^${RUN}$`)

/** The part and the commits a comparison's query names. */
function parseCompareQuery(search: string): At {
  const params = new URLSearchParams(search)
  const part = PULL_PARTS.find((each) => each === params.get(PART_PARAM)) ?? 'files'
  const run = RUN_ALONE.exec(params.get(RUN_PARAM) ?? '')
  return { part, run: run && namesRun(part) ? runAt(run[1], run[2]) : null }
}

/** A comparison's query, after its path. Beside a part that doesn't name them, the commits shown stay out. */
export function compareQuery({ part, run }: At): string {
  const params = new URLSearchParams()
  if (part !== 'files') params.set(PART_PARAM, part)
  if (run && namesRun(part)) params.set(RUN_PARAM, runText(run))
  return `${params}`
}

// --- What an address on Zimam's host shows: GitHub's address of a page Zimam has, or one of Zimam's own ---

const ISSUE_PATH = new RegExp(`^/(${REPO})/issues/(${NUMBER})/?$`)

/** The issue GitHub's address of it names, without the app's base, or null. */
function parseIssue(path: string): IssueRef | null {
  const match = ISSUE_PATH.exec(path)
  return match ? { repo: match[1], number: Number(match[2]) } : null
}

/** An issue's address on Zimam's host, GitHub's: it opens beside the list. */
export const issuePath = (issue: IssueRef) => `${BASE}/${issue.repo}/issues/${issue.number}`

/** The list's address names the issue read beside it in its query, as `?issue=owner/name#number`. */
export const ISSUE_PARAM = 'issue'
/** The workspace's repositories, a page of their own beside the list's. */
export const REPOS_PATH = '/repos'

/** A page of Zimam's a link can open: a pull request's, two branches compared, or an issue beside the list. */
export type Place =
  | ({ page: 'pull' } & PullAddress)
  | ({ page: 'compare'; compare: CompareAddress } & At)
  | { page: 'issue'; issue: IssueRef }

/** What an address on Zimam's host shows: the list, the workspace's repositories, or a place. */
export type Route = { page: 'items' } | { page: 'repos' } | Place

/** Whether what an address shows is a place a link can open, not the list alone or the repositories. */
export const isPlace = (route: Route): route is Place => route.page !== 'items' && route.page !== 'repos'

/** The page of Zimam's GitHub's address names, without the app's base. A comparison's query names its part. */
function placeOf(path: string, search: string): Place | null {
  const pull = parsePull(path)
  if (pull) return { page: 'pull', ...pull }
  const issue = parseIssue(path)
  if (issue) return { page: 'issue', issue }
  const compare = parseCompare(path)
  return compare && { page: 'compare', compare, ...parseCompareQuery(search) }
}

/**
 * What an address on Zimam's host shows. Null for an address of GitHub's that Zimam has no page for, with its host
 * swapped for Zimam's: it goes on to GitHub.
 */
export function routeAt(path: string, search: string): Route | null {
  const own = path.slice(BASE.length)
  if (own === '' || own === '/') {
    const issue = parseRef(new URLSearchParams(search).get(ISSUE_PARAM))
    return issue ? { page: 'issue', issue } : { page: 'items' }
  }
  if (own === REPOS_PATH || own === `${REPOS_PATH}/`) return { page: 'repos' }
  return placeOf(own, search)
}

/** The repository a place is in. */
export function placeRepo(place: Place): string {
  if (place.page === 'pull') return place.ref.repo
  return place.page === 'compare' ? place.compare.repo : place.issue.repo
}

// GitHub's addresses, and Zimam's: its home page sends an address of GitHub's on to the app, query and all.
const GITHUB_HOSTS = ['github.com', 'www.github.com']
const ZIMAM_HOSTS = ['app.zimam.codes', 'zimam.codes']

/**
 * The page of Zimam's a link names, GitHub's or Zimam's own: a pull request, an issue or two branches compared. Null
 * for a link elsewhere, or to a page Zimam doesn't have. GitHub's query is its own, and means nothing here.
 */
export function parseLink(text: string): Place | null {
  let url: URL
  try {
    url = new URL(text.trim())
  } catch {
    return null
  }
  const route = GITHUB_HOSTS.includes(url.host)
    ? placeOf(url.pathname, '')
    : url.origin === location.origin || ZIMAM_HOSTS.includes(url.host)
      ? routeAt(url.pathname, url.search)
      : null
  return route && isPlace(route) ? route : null
}

/** GitHub's page for an address on Zimam's host that isn't one of Zimam's: the same address on GitHub. Null otherwise. */
export function gitHubAt({ pathname, search, hash }: Pick<Location, 'pathname' | 'search' | 'hash'>): string | null {
  return routeAt(pathname, search) ? null : `https://github.com${pathname.slice(BASE.length)}${search}${hash}`
}

/** Whether two `owner/name`s are the same repository: GitHub doesn't mind their case. */
export const sameRepo = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/** Whether two addresses compare the same head, whatever its base: a listed branch's page. */
export const sameHead = (a: CompareAddress | null, b: CompareAddress | null) =>
  !!a && !!b && a.head === b.head && sameRepo(a.repo, b.repo)

/** Whether an address names both branches. */
export const isComplete = (address: CompareAddress | null): address is CompareRef => !!address?.base && !!address.head

/** Whether what a page of its own shows is a pull request, not two branches compared. */
export const isPullRef = (ref: IssueRef | CompareRef): ref is IssueRef => 'number' in ref

/** A head as GitHub names it: a fork's is `owner:branch`, and one without an owner is the repository's own. */
export const joinHead = (owner: string | null, branch: string) => (owner ? `${owner}:${branch}` : branch)

/** A head's owner and branch, as joinHead put them together. */
export function splitHead(repo: string, head: string): { owner: string; branch: string } {
  const at = head.indexOf(':')
  return at < 0 ? { owner: repo.split('/')[0], branch: head } : { owner: head.slice(0, at), branch: head.slice(at + 1) }
}

/** Whether a head is a branch of the repository's own, even named with its owner. */
const ownHead = (repo: string, head: string) =>
  splitHead(repo, head).owner.toLowerCase() === repo.split('/')[0].toLowerCase()

/** Whether a head is a fork's branch, `owner:branch`, which can't be a base. */
export const isForkHead = (head: string) => head.includes(':')

/**
 * What tells a comparison apart. GitHub doesn't mind the case of a repository's or an owner's name, but git does a
 * branch's.
 */
export function compareKey({ repo, base, head }: CompareRef): string {
  const { owner, branch } = splitHead(repo, head)
  return `${repo.toLowerCase()}/compare/${base}...${isForkHead(head) ? `${owner.toLowerCase()}:${branch}` : branch}`
}

/** What tells a pull request or two branches compared from the others, as the reader's record keeps them. */
export const subjectKey = (ref: IssueRef | CompareRef) => (isPullRef(ref) ? refKey(ref) : compareKey(ref))

// --- GitHub's own pages ---
export const issueUrl = (ref: IssueRef) => `https://github.com/${ref.repo}/issues/${ref.number}`
export const pullUrl = (ref: IssueRef) => `https://github.com/${ref.repo}/pull/${ref.number}`
/** A commit as its pull request shows it. */
export const commitUrl = (ref: IssueRef, oid: string) => `${pullUrl(ref)}/commits/${oid}`
/** A commit on its own, as two branches compared list it. */
export const repoCommitUrl = (repo: string, oid: string) => `https://github.com/${repo}/commit/${oid}`
export const compareUrl = (address: CompareAddress) => `https://github.com${compareRoute(address)}`
/** GitHub's form that opens a pull request from the head into the base. */
export const newPullUrl = (ref: CompareRef) => `${compareUrl(ref)}?expand=1`
/** A file as it is at a commit. Each part of its path is encoded, so a name like `a#b.ts` stays a name. */
export const blobUrl = (repo: string, oid: string, path: string) =>
  `https://github.com/${repo}/blob/${oid}/${path.split('/').map(encodeURIComponent).join('/')}`

/** A changed file as a diff leaves it, at the commit it shows it at: a removed file as it was before, where it still is. */
export function changedFileUrl(
  repo: string,
  file: { status: string; path: string; oldPath: string | null; at: string; base: string },
): string {
  return file.status === 'removed'
    ? blobUrl(repo, file.base, file.oldPath ?? file.path)
    : blobUrl(repo, file.at, file.path)
}
