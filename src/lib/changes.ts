// The files a pull request changes, read whole so Zimam can diff them itself.
import type { GitHub } from './github'
import { isImmutableOid, warmOf, type WarmCache } from './warm'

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

// Keys for immutable Git objects in the workspace's warm cache (all scoped to repo + full OID).
const rangeKey = (repo: string, base: string, head: string) => `range:${repo.toLowerCase()}:${base}...${head}`
const filesKey = (repo: string, base: string, head: string) => `files:${repo.toLowerCase()}:${base}...${head}`
const blobKey = (repo: string, oid: string) => `blob:${repo.toLowerCase()}:${oid}`
const atKey = (repo: string, at: string) => `at:${repo.toLowerCase()}:${at}`
const verKey = (repo: string, at: string) => `ver:${repo.toLowerCase()}:${at}`
const listingKey = (repo: string, at: string) => `listing:${repo.toLowerCase()}:${at}`

type AtEntry = { oid: string } | { missing: true }

/**
 * What changed from `base` to `head`, as a run of commits from the commit before it to its last: where they meet, and
 * their first 300 files. One REST request, or free from cache when both ends are immutable commit OIDs.
 */
export async function readRange(gh: GitHub, repo: string, base: string, head: string): Promise<Changes> {
  const warm = warmOf(gh)
  const immutable = isImmutableOid(base) && isImmutableOid(head)
  const key = rangeKey(repo, base, head)
  if (warm && immutable) {
    const cached = await warm.get<Changes>('git', key)
    if (cached) return cached
  }
  const fetchRange = async (): Promise<Changes> => {
    const gen = warm?.generation()
    const answer = await gh.rest<{ merge_base_commit: { sha: string }; files?: RestFile[] }>(
      `/repos/${repo}/compare/${base}...${head}?per_page=1`,
    )
    const files = (answer.files ?? []).map(toFile)
    const changes: Changes = { mergeBase: answer.merge_base_commit.sha, files, capped: files.length >= COMPARED }
    if (warm && immutable) void warm.set('git', key, changes, undefined, gen)
    return changes
  }
  return warm && immutable ? warm.dedupe(key, fetchRange) : fetchRange()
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
 * more. Cached immutably when both ends are full commit OIDs.
 */
export async function readFiles(gh: GitHub, heads: Heads): Promise<Changes> {
  const { repo, pull } = heads
  const warm = warmOf(gh)
  const immutable = isImmutableOid(heads.baseOid) && isImmutableOid(heads.headOid)
  const fullKey = filesKey(repo, heads.baseOid, heads.headOid)
  if (warm && immutable && pull) {
    const cached = await warm.get<Changes>('git', fullKey)
    if (cached) return cached
  }
  const compared = await readRange(gh, repo, heads.baseOid, heads.headOid)
  // A pull request lists all its files, when a comparison has only the first.
  let changes: Changes = pull ? { ...compared, capped: false } : compared
  if (pull && pull.changedFiles > compared.files.length) {
    const loadFull = async (): Promise<Changes> => {
      const gen = warm?.generation()
      const files: FileChange[] = []
      for (let page = 1; page <= PAGES; page++) {
        const batch = await gh.rest<RestFile[]>(
          `/repos/${repo}/pulls/${pull.number}/files?per_page=${PAGE}&page=${page}`,
        )
        // A push since the comparison lists another head's files: ticking this head's text would mark theirs viewed.
        if (batch.some((raw) => raw.status !== 'removed' && listedAt(raw) !== heads.headOid))
          throw new Error('The pull request moved on while its files were read')
        files.push(...batch.map(toFile))
        if (batch.length < PAGE) break
      }
      // A list as long as GitHub gives may have been cut, whatever the count said: it comes from an earlier answer, and
      // a push since can add files the list leaves out.
      const full: Changes = { mergeBase: compared.mergeBase, files, capped: files.length >= PAGE * PAGES }
      if (warm && immutable) void warm.set('git', fullKey, full, undefined, gen)
      return full
    }
    changes = warm && immutable ? await warm.dedupe(fullKey, loadFull) : await loadFull()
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

/**
 * The texts at `commit:path` expressions, in order: BLOBS_PER_READ at most. A read that fails fails each of them.
 * When `blobs` names a file's known Git blob OID (as from `/compare` or `/pulls/N/files`), unchanged blobs across
 * pushes or commits hit the content-addressed warm cache without touching GitHub.
 */
export async function readTexts(
  gh: GitHub,
  repo: string,
  batch: string[],
  blobs?: ReadonlyMap<string, string>,
): Promise<Found[]> {
  if (!batch.length) return []
  const warm = warmOf(gh)
  const results = Array.from<Found | undefined>({ length: batch.length })
  const misses: number[] = []
  const pointerWrites: { name: string; value: unknown }[] = []

  if (warm) {
    const gen = warm.generation()
    const atNames: string[] = []
    const hintNames: string[] = []
    batch.forEach((at) => {
      if (isImmutableOid(blobPlace(at).commit)) atNames.push(atKey(repo, at))
      const hint = blobs?.get(at)
      if (isImmutableOid(hint)) hintNames.push(blobKey(repo, hint))
    })
    const firstPass = await warm.getMany<AtEntry | Content>('git', [...atNames, ...hintNames])
    const neededBlobs: string[] = []
    batch.forEach((at, index) => {
      const hint = blobs?.get(at)
      if (isImmutableOid(hint)) {
        const content = firstPass.get(blobKey(repo, hint)) as Content | undefined
        if (content) {
          results[index] = { content, version: hint }
          // Remember this commit:path -> blob pointer so future lookups without hints hit directly too.
          if (isImmutableOid(blobPlace(at).commit) && !firstPass.has(atKey(repo, at))) {
            pointerWrites.push({ name: atKey(repo, at), value: { oid: hint } satisfies AtEntry })
            pointerWrites.push({ name: verKey(repo, at), value: hint })
          }
          return
        }
      }
      const atEntry = isImmutableOid(blobPlace(at).commit)
        ? (firstPass.get(atKey(repo, at)) as AtEntry | undefined)
        : undefined
      if (!atEntry) return
      if ('missing' in atEntry) results[index] = { content: { missing: true }, version: NO_FILE }
      else neededBlobs.push(blobKey(repo, atEntry.oid))
    })
    const fetchedBlobs = neededBlobs.length
      ? await warm.getMany<Content>('git', neededBlobs)
      : new Map<string, Content>()
    batch.forEach((at, index) => {
      if (results[index]) return
      const atEntry = isImmutableOid(blobPlace(at).commit)
        ? (firstPass.get(atKey(repo, at)) as AtEntry | undefined)
        : undefined
      if (atEntry && 'oid' in atEntry) {
        const content = fetchedBlobs.get(blobKey(repo, atEntry.oid))
        if (content) {
          results[index] = { content, version: atEntry.oid }
          return
        }
      }
      misses.push(index)
    })
    if (pointerWrites.length) void warm.setMany('git', pointerWrites, gen)
  } else {
    for (let index = 0; index < batch.length; index++) misses.push(index)
  }

  if (misses.length) {
    const gen = warm?.generation()
    const askBatch = misses.map((index) => batch[index])
    type Text = { text: string | null; isBinary: boolean; isTruncated: boolean; byteSize: number }
    const fetched = await readBlobs<Text>(gh, repo, askBatch, 'text isBinary isTruncated byteSize').catch(() =>
      askBatch.map(() => 'failed' as const),
    )
    const writes: { name: string; value: unknown }[] = []
    misses.forEach((batchIndex, atIndex) => {
      const blob = fetched[atIndex]
      const at = batch[batchIndex]
      let found: Found
      if (blob === 'failed') found = { content: { failed: true }, version: undefined }
      else if (!blob) found = { content: { missing: true }, version: NO_FILE }
      else if (blob.isBinary) found = { content: { binary: blob.byteSize }, version: blob.oid }
      else if (blob.isTruncated) found = { content: { tooBig: blob.byteSize }, version: blob.oid }
      else found = { content: { text: blob.text ?? '' }, version: blob.oid }
      results[batchIndex] = found
      if (!warm || 'failed' in found.content) return
      const immutableCommit = isImmutableOid(blobPlace(at).commit)
      if ('missing' in found.content) {
        if (immutableCommit) {
          writes.push({ name: atKey(repo, at), value: { missing: true } satisfies AtEntry })
          writes.push({ name: verKey(repo, at), value: NO_FILE })
        }
      } else if (isImmutableOid(found.version)) {
        writes.push({ name: blobKey(repo, found.version), value: found.content })
        if (immutableCommit) {
          writes.push({ name: atKey(repo, at), value: { oid: found.version } satisfies AtEntry })
          writes.push({ name: verKey(repo, at), value: found.version })
        }
      }
    })
    if (warm && writes.length) void warm.setMany('git', writes, gen)
  }

  return results as Found[]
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
 * there. Those GitHub couldn't give are left out. Pass `blobs` (from tree entry OIDs) to reuse unchanged files across
 * commits and pull requests via the content-addressed warm cache.
 */
export const readAllTexts = (gh: GitHub, repo: string, expressions: string[], blobs?: ReadonlyMap<string, string>) =>
  readMany(
    expressions,
    async (batch) =>
      (await readTexts(gh, repo, batch, blobs)).map(({ content }) => ('failed' in content ? 'failed' : content)),
    (content) => ('text' in content ? content.text : null),
  )

/** The files' versions at `commit:path` expressions, without their texts, by expression: those GitHub could give. */
export async function readVersions(gh: GitHub, repo: string, expressions: string[]): Promise<Map<string, string>> {
  if (!expressions.length) return new Map()
  const warm = warmOf(gh)
  const found = new Map<string, string>()
  const missing: string[] = []
  if (warm) {
    const immutable = expressions.filter((at) => isImmutableOid(blobPlace(at).commit))
    const cached = await warm.getMany<string | AtEntry>('git', [
      ...immutable.map((at) => verKey(repo, at)),
      ...immutable.map((at) => atKey(repo, at)),
    ])
    for (const at of expressions) {
      if (isImmutableOid(blobPlace(at).commit)) {
        const ver = cached.get(verKey(repo, at))
        if (typeof ver === 'string') {
          found.set(at, ver)
          continue
        }
        const atEntry = cached.get(atKey(repo, at)) as AtEntry | undefined
        if (atEntry) {
          found.set(at, 'missing' in atEntry ? NO_FILE : atEntry.oid)
          continue
        }
      }
      missing.push(at)
    }
  } else {
    missing.push(...expressions)
  }
  if (!missing.length) return found
  const gen = warm?.generation()
  const fetched = await readMany(
    missing,
    (batch) => readBlobs(gh, repo, batch, ''),
    (blob) => blob?.oid ?? NO_FILE,
  )
  const writes: { name: string; value: unknown }[] = []
  for (const [at, version] of fetched) {
    found.set(at, version)
    if (warm && isImmutableOid(blobPlace(at).commit)) writes.push({ name: verKey(repo, at), value: version })
  }
  if (warm && writes.length) void warm.setMany('git', writes, gen)
  return found
}

/** The blobs at `commit:path` expressions, in one query, with their ids and `fields`: null where there's no file. */
const readBlobs = <T>(gh: GitHub, repo: string, batch: string[], fields: string) =>
  readObjects<T & { oid: string }>(gh, repo, batch, `... on Blob { oid ${fields} }`)

/** A folder at a commit: the names of its files and of the folders in it, plus file blob OIDs when known. */
export interface Listing {
  files: string[]
  folders: string[]
  /** Blob OIDs of files in this folder by filename, enabling content-addressed manifest reuse across commits and PRs. */
  oids?: Record<string, string>
}

/**
 * The folders at `commit:folder/` expressions, by expression: null where there's no such folder. The root is
 * `commit:`. Those GitHub couldn't give are left out.
 */
export async function readListings(
  gh: GitHub,
  repo: string,
  expressions: string[],
): Promise<Map<string, Listing | null>> {
  if (!expressions.length) return new Map()
  const warm = warmOf(gh)
  const found = new Map<string, Listing | null>()
  const missing: string[] = []
  if (warm) {
    const immutable = expressions.filter((at) => isImmutableOid(blobPlace(at).commit))
    const cached = await warm.getMany<Listing | null>(
      'git',
      immutable.map((at) => listingKey(repo, at)),
    )
    for (const at of expressions) {
      const key = listingKey(repo, at)
      if (isImmutableOid(blobPlace(at).commit) && cached.has(key)) found.set(at, cached.get(key)!)
      else missing.push(at)
    }
  } else {
    missing.push(...expressions)
  }
  if (!missing.length) return found
  const gen = warm?.generation()
  const fetched = await readMany(
    missing,
    (batch) =>
      readObjects<{ entries?: { name: string; type: string; oid?: string }[] }>(
        gh,
        repo,
        batch,
        '... on Tree { entries { name type oid } }',
      ),
    (tree): Listing | null => {
      // A path that names a file, not a folder, has no entries.
      if (!tree?.entries) return null
      const named = (type: string) => tree.entries!.filter((entry) => entry.type === type).map((entry) => entry.name)
      const oids: Record<string, string> = {}
      for (const entry of tree.entries) {
        if (entry.type === 'blob' && isImmutableOid(entry.oid)) oids[entry.name] = entry.oid
      }
      return { files: named('blob'), folders: named('tree'), ...(Object.keys(oids).length && { oids }) }
    },
  )
  const writes: { name: string; value: unknown }[] = []
  for (const [at, listing] of fetched) {
    found.set(at, listing)
    if (warm && isImmutableOid(blobPlace(at).commit)) writes.push({ name: listingKey(repo, at), value: listing })
  }
  if (warm && writes.length) void warm.setMany('git', writes, gen)
  return found
}

/** Reads previously cached changes and `.gitattributes` for immutable `heads` without hitting GitHub. */
export async function cachedChanges(
  warm: WarmCache,
  heads: Heads,
): Promise<{ changes: Changes; attributes: string | null } | null> {
  if (!isImmutableOid(heads.baseOid) || !isImmutableOid(heads.headOid)) return null
  const attrAt = blobAt(heads.headOid, '.gitattributes')
  const keys = [
    ...(heads.pull ? [filesKey(heads.repo, heads.baseOid, heads.headOid)] : []),
    rangeKey(heads.repo, heads.baseOid, heads.headOid),
    atKey(heads.repo, attrAt),
  ]
  const found = await warm.getMany<Changes | AtEntry>('git', keys)
  const full = heads.pull
    ? (found.get(filesKey(heads.repo, heads.baseOid, heads.headOid)) as Changes | undefined)
    : undefined
  const range = found.get(rangeKey(heads.repo, heads.baseOid, heads.headOid)) as Changes | undefined
  const raw = full ?? range
  if (!raw) return null
  // A range result capped at 300 isn't complete for a pull request with more files.
  if (heads.pull && raw.capped && heads.pull.changedFiles > raw.files.length) return null
  // A pull request of exactly 300 files fits in the range list, so normalize `capped` to false just as `readFiles` does.
  const changes = heads.pull && !full && raw.capped ? { ...raw, capped: false } : raw
  const attrEntry = found.get(atKey(heads.repo, attrAt)) as AtEntry | undefined
  if (!attrEntry) return null
  if ('missing' in attrEntry) return { changes, attributes: null }
  const attrContent = await warm.get<Content>('git', blobKey(heads.repo, attrEntry.oid))
  if (!attrContent) return null
  return { changes, attributes: 'text' in attrContent ? attrContent.text : null }
}

/** Reads cached texts and versions for `expressions` (and optional blob OID hints) without hitting GitHub. */
export async function cachedTexts(
  warm: WarmCache,
  repo: string,
  expressions: readonly string[],
  blobs?: ReadonlyMap<string, string>,
): Promise<{ texts: Map<string, Content>; versions: Map<string, string> }> {
  const texts = new Map<string, Content>()
  const versions = new Map<string, string>()
  if (!expressions.length) return { texts, versions }
  const keys: string[] = []
  for (const at of expressions) {
    if (isImmutableOid(blobPlace(at).commit)) keys.push(atKey(repo, at))
    const hint = blobs?.get(at)
    if (isImmutableOid(hint)) keys.push(blobKey(repo, hint))
  }
  if (!keys.length) return { texts, versions }
  const first = await warm.getMany<AtEntry | Content>('git', keys)
  const neededBlobs: string[] = []
  for (const at of expressions) {
    const hint = blobs?.get(at)
    if (isImmutableOid(hint)) {
      const content = first.get(blobKey(repo, hint)) as Content | undefined
      if (content) {
        texts.set(at, content)
        versions.set(at, hint)
        continue
      }
    }
    const entry = isImmutableOid(blobPlace(at).commit) ? (first.get(atKey(repo, at)) as AtEntry | undefined) : undefined
    if (!entry) continue
    if ('missing' in entry) {
      texts.set(at, { missing: true })
      versions.set(at, NO_FILE)
    } else neededBlobs.push(blobKey(repo, entry.oid))
  }
  const fetched = neededBlobs.length ? await warm.getMany<Content>('git', neededBlobs) : new Map<string, Content>()
  for (const at of expressions) {
    if (texts.has(at)) continue
    const entry = isImmutableOid(blobPlace(at).commit) ? (first.get(atKey(repo, at)) as AtEntry | undefined) : undefined
    if (!entry || 'missing' in entry) continue
    const content = fetched.get(blobKey(repo, entry.oid))
    if (content) {
      texts.set(at, content)
      versions.set(at, entry.oid)
    }
  }
  return { texts, versions }
}

/** Reads cached folder listings for `expressions` without hitting GitHub. */
export async function cachedListings(
  warm: WarmCache,
  repo: string,
  expressions: readonly string[],
): Promise<Map<string, Listing | null>> {
  const out = new Map<string, Listing | null>()
  const immutable = expressions.filter((at) => isImmutableOid(blobPlace(at).commit))
  if (!immutable.length) return out
  const found = await warm.getMany<Listing | null>(
    'git',
    immutable.map((at) => listingKey(repo, at)),
  )
  for (const at of immutable) {
    const key = listingKey(repo, at)
    if (found.has(key)) out.set(at, found.get(key)!)
  }
  return out
}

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
  // fail. A pathless error alongside null objects is also treated as failed so a missing file is never cached forever.
  if (!data.repository) return batch.map(() => 'failed' as const)
  const pathlessError = errors.some((error) => !error.path?.length)
  const failed = new Set(errors.map((error) => error.path?.[1]))
  return batch.map((_, index) => {
    if (failed.has(`f${index}`)) return 'failed'
    const found = data.repository?.[`f${index}`] ?? null
    return found === null && pathlessError ? 'failed' : found
  })
}

/** What each side of each file reads, as expressions: the old side at the merge base, the new side at the head. */
export function sides(file: FileChange, mergeBase: string, head: string): { old: string | null; new: string | null } {
  return {
    old: file.status === 'added' ? null : blobAt(mergeBase, file.oldPath ?? file.path),
    new: file.status === 'removed' ? null : blobAt(head, file.path),
  }
}
