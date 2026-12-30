// The files a pull request changes, read whole so Zimam can diff them itself.
import type { GitHub } from './github'

export type FileStatus = 'added' | 'removed' | 'modified' | 'renamed' | 'copied' | 'changed'

/**
 * A file's text at a commit, or what it is without one: a binary file or a text too long, by their sizes in bytes.
 * `missing`: no such file there. `failed`: GitHub couldn't give it.
 */
export type Content = { text: string } | { binary: number } | { tooBig: number } | { missing: true } | { failed: true }

/** The expression GitHub reads a file at a commit by. */
export const blobAt = (commit: string, path: string) => `${commit}:${path}`

/** The commit and the path a blobAt expression reads a file at. */
export function blobPlace(at: string): { commit: string; path: string } {
  const colon = at.indexOf(':')
  return { commit: at.slice(0, colon), path: at.slice(colon + 1) }
}

export interface FileChange {
  path: string
  /** Where a renamed or copied file came from. */
  oldPath: string | null
  status: FileStatus
  additions: number
  deletions: number
  /** The file's blob at the head, or at the base for a removed file. */
  blob: string
  /** What its change is, whatever lines it falls on: see patchIdOf. */
  patchId: string | null
}

export interface Changes {
  mergeBase: string
  files: FileChange[]
  /** GitHub listed only the first files: 300 for a run of commits, 3,000 for a pull request. */
  capped: boolean
}

/** A changed file as GitHub's REST API lists it. */
interface RestFile {
  filename: string
  previous_filename?: string
  status: FileStatus
  additions: number
  deletions: number
  sha: string
  /** Where to read the file, at the commit listed: a pull request's head as it is now, but for a removed file. */
  contents_url: string
  /** Its diff, which GitHub leaves out for a binary file or a long diff. */
  patch?: string
}

const toFile = (raw: RestFile): FileChange => ({
  path: raw.filename,
  oldPath: raw.previous_filename ?? null,
  status: raw.status,
  additions: raw.additions,
  deletions: raw.deletions,
  blob: raw.sha,
  patchId: patchIdOf(raw.patch, `${raw.status} ${raw.previous_filename ?? ''}`),
})

/**
 * What a file's change is, whatever lines it falls on: its diff as GitHub gives it, the changed lines with three lines
 * around them and the heading of the block they're in, summed up without the line numbers, much as git's patch-id
 * tells a commit after a rebase. A push that rewrites the pull request on a base that changed the file elsewhere keeps
 * it. `kind` says what the diff doesn't: whether the file was removed or only emptied, and renamed from where. Null
 * without a diff: GitHub gives none for a binary file or a long diff, and a renamed file may have no change.
 */
export function patchIdOf(patch: string | undefined, kind = ''): string | null {
  if (!patch) return null
  const lines = patch.split('\n').map((line) => line.replace(/^@@ [^@]* @@/, '@@'))
  return sum([kind, ...lines].join('\n'))
}

/** A 53-bit sum of a text, as cyrb53 makes it: two diffs share one by chance about once in 10^16 times. */
function sum(text: string) {
  let a = 0xdeadbeef
  let b = 0x41c6ce57
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index)
    a = Math.imul(a ^ code, 2654435761)
    b = Math.imul(b ^ code, 1597334677)
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909)
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909)
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36)
}

// A comparison lists its first 300 files and no more, on any page.
const COMPARED = 300

/**
 * What changed from `base` to `head`, as a run of commits from the commit before it to its last: where they meet, and
 * their first 300 files. One REST request.
 */
export async function readRange(gh: GitHub, repo: string, base: string, head: string): Promise<Changes> {
  const answer = await gh.rest<{ merge_base_commit: { sha: string }; files?: RestFile[] }>(
    `/repos/${repo}/compare/${base}...${head}?per_page=1`,
  )
  const files = (answer.files ?? []).map(toFile)
  return { mergeBase: answer.merge_base_commit.sha, files, capped: files.length >= COMPARED }
}

const listedAt = (raw: RestFile) => new URL(raw.contents_url).searchParams.get('ref')

// A pull request lists its files 100 a page, up to 3,000.
const PAGE = 100
const PAGES = 30

/**
 * Where a diff starts and ends, in its repository. A pull request's also has its number, and how many files GitHub
 * counts in it: it lists them all, past the first 300 a comparison has.
 */
export interface Heads {
  repo: string
  baseOid: string
  headOid: string
  pull?: { number: number; changedFiles: number }
}

/**
 * The merge base and the changed files, with the repository's .gitattributes at the head, its own word on which files
 * are generated: the files as readFiles() reads them, beside one request for the attributes. Fails when either can't be
 * read.
 */
export async function readChanges(gh: GitHub, heads: Heads): Promise<{ changes: Changes; attributes: string | null }> {
  const attributes = readTexts(gh, heads.repo, [blobAt(heads.headOid, '.gitattributes')])
  const changes = await readFiles(gh, heads)
  const [{ content }] = await attributes
  // Without the repository's word, its own generated files would count and those it says aren't would be left out.
  if ('failed' in content) throw new Error("GitHub couldn't give the .gitattributes")
  return { changes, attributes: 'text' in content ? content.text : null }
}

/**
 * The merge base and the changed files: one REST request for up to 300 files, then, for a pull request, one per 100
 * more.
 */
export async function readFiles(gh: GitHub, heads: Heads): Promise<Changes> {
  const { repo, pull } = heads
  const compared = await readRange(gh, repo, heads.baseOid, heads.headOid)
  // A pull request lists all its files, when a comparison has only the first.
  let changes: Changes = pull ? { ...compared, capped: false } : compared
  if (pull && pull.changedFiles > compared.files.length) {
    const files: FileChange[] = []
    for (let page = 1; page <= PAGES; page++) {
      const batch = await gh.rest<RestFile[]>(`/repos/${repo}/pulls/${pull.number}/files?per_page=${PAGE}&page=${page}`)
      // A push since the comparison lists another head's files: ticking this head's text would mark theirs viewed.
      if (batch.some((raw) => raw.status !== 'removed' && listedAt(raw) !== heads.headOid))
        throw new Error('The pull request moved on while its files were read')
      files.push(...batch.map(toFile))
      if (batch.length < PAGE) break
    }
    // A list as long as GitHub gives may have been cut, whatever the count said: it comes from an earlier answer, and a
    // push since can add files the list leaves out.
    changes = { mergeBase: compared.mergeBase, files, capped: files.length >= PAGE * PAGES }
  }
  return changes
}

/** How many blobs one read takes: 100 still cost a point. GitHub cuts a text off at 512,000 bytes. */
export const BLOBS_PER_READ = 100

/** A file's version at a commit is its blob's id, or NO_FILE where there's no such file there. */
export const NO_FILE = ''

/** What GitHub has at a `commit:path`: the file's text, or why there's none, and its version unless it can't say. */
export interface Found {
  content: Content
  version: string | undefined
}

/** The texts at `commit:path` expressions, in order: BLOBS_PER_READ at most. A read that fails fails each of them. */
export async function readTexts(gh: GitHub, repo: string, batch: string[]): Promise<Found[]> {
  type Text = { text: string | null; isBinary: boolean; isTruncated: boolean; byteSize: number }
  const blobs = await readBlobs<Text>(gh, repo, batch, 'text isBinary isTruncated byteSize').catch(() =>
    batch.map(() => 'failed' as const),
  )
  return blobs.map((blob): Found => {
    if (blob === 'failed') return { content: { failed: true }, version: undefined }
    if (!blob) return { content: { missing: true }, version: NO_FILE }
    if (blob.isBinary) return { content: { binary: blob.byteSize }, version: blob.oid }
    if (blob.isTruncated) return { content: { tooBig: blob.byteSize }, version: blob.oid }
    return { content: { text: blob.text ?? '' }, version: blob.oid }
  })
}

/**
 * Reads objects at `commit:path` expressions BLOBS_PER_READ to a query, and gives what each answer `holds`, by
 * expression: those GitHub couldn't give, as a whole query that failed, are left out.
 */
async function readMany<T, V>(
  expressions: string[],
  read: (batch: string[]) => Promise<(T | 'failed')[]>,
  holds: (answer: T) => V,
): Promise<Map<string, V>> {
  const found = new Map<string, V>()
  for (let start = 0; start < expressions.length; start += BLOBS_PER_READ) {
    const batch = expressions.slice(start, start + BLOBS_PER_READ)
    const answers = await read(batch).catch(() => batch.map(() => 'failed' as const))
    batch.forEach((at, index) => {
      const answer = answers[index]
      if (answer !== 'failed') found.set(at, holds(answer))
    })
  }
  return found
}

/**
 * The texts at `commit:path` expressions, however many, by expression: null for a file that's binary, too long or not
 * there. Those GitHub couldn't give are left out.
 */
export const readAllTexts = (gh: GitHub, repo: string, expressions: string[]) =>
  readMany(
    expressions,
    async (batch) =>
      (await readTexts(gh, repo, batch)).map(({ content }) => ('failed' in content ? 'failed' : content)),
    (content) => ('text' in content ? content.text : null),
  )

/** The files' versions at `commit:path` expressions, without their texts, by expression: those GitHub could give. */
export const readVersions = (gh: GitHub, repo: string, expressions: string[]) =>
  readMany(
    expressions,
    (batch) => readBlobs(gh, repo, batch, ''),
    (blob) => blob?.oid ?? NO_FILE,
  )

/** The blobs at `commit:path` expressions, in one query, with their ids and `fields`: null where there's no file. */
const readBlobs = <T>(gh: GitHub, repo: string, batch: string[], fields: string) =>
  readObjects<T & { oid: string }>(gh, repo, batch, `... on Blob { oid ${fields} }`)

/** A folder at a commit: the names of its files and of the folders in it. */
export interface Listing {
  files: string[]
  folders: string[]
}

/**
 * The folders at `commit:folder/` expressions, by expression: null where there's no such folder. The root is
 * `commit:`. Those GitHub couldn't give are left out.
 */
export const readListings = (gh: GitHub, repo: string, expressions: string[]) =>
  readMany(
    expressions,
    (batch) =>
      readObjects<{ entries?: { name: string; type: string }[] }>(
        gh,
        repo,
        batch,
        '... on Tree { entries { name type } }',
      ),
    (tree): Listing | null => {
      // A path that names a file, not a folder, has no entries.
      if (!tree?.entries) return null
      const named = (type: string) => tree.entries!.filter((entry) => entry.type === type).map((entry) => entry.name)
      return { files: named('blob'), folders: named('tree') }
    },
  )

/** The objects at `commit:path` expressions, in one query, as `selection` reads them: null where there's none. */
async function readObjects<T>(
  gh: GitHub,
  repo: string,
  batch: string[],
  selection: string,
): Promise<(T | null | 'failed')[]> {
  const [owner, name] = repo.split('/')
  const variables: Record<string, string> = { owner, name }
  const asked = batch.map((expression, index) => {
    variables[`e${index}`] = expression
    return `f${index}: object(expression: $e${index}) { ${selection} }`
  })
  const declared = batch.map((_, index) => `$e${index}: String!`).join(', ')
  const query = `query($owner: String!, $name: String!, ${declared}) { repository(owner: $owner, name: $name) { ${asked.join(' ')} } }`
  const { data, errors } = await gh.request<{ repository: Record<string, T | null> | null }>(query, variables)
  // An object GitHub can't give comes back as an error at its place, beside the others; without the repository, all
  // fail.
  if (!data.repository) return batch.map(() => 'failed' as const)
  const failed = new Set(errors.map((error) => error.path?.[1]))
  return batch.map((_, index) => (failed.has(`f${index}`) ? 'failed' : (data.repository?.[`f${index}`] ?? null)))
}

/** What each side of each file reads, as expressions: the old side at the merge base, the new side at the head. */
export function sides(file: FileChange, mergeBase: string, head: string): { old: string | null; new: string | null } {
  return {
    old: file.status === 'added' ? null : blobAt(mergeBase, file.oldPath ?? file.path),
    new: file.status === 'removed' ? null : blobAt(head, file.path),
  }
}
