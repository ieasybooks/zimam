// The open pull request, or two branches compared before there's one: what it is, what it changed, and what the reader
// saw of it before.
import { computed, shallowReactive, shallowRef, watch } from 'vue'

import {
  areaReader,
  foldersAround,
  manifestsIn,
  needsFolders,
  type Folder,
  type Folders,
  type Placed,
} from '@/lib/areas'
import { seenKey } from '@/lib/cache'
import {
  blobAt,
  blobPlace,
  cachedChanges,
  cachedListings,
  cachedTexts,
  readChanges,
  readListings,
  readAllTexts,
  readRange,
  BLOBS_PER_READ,
  NO_FILE,
  readTexts,
  readVersions,
  sides,
  type Changes,
  type Heads,
  type Content,
  type FileChange,
  type Listing,
} from '@/lib/changes'
import { peekCheckRuns, peekCommitRuns, readCheckRuns, readCommitRuns, type CheckRuns } from '@/lib/checks'
import type { Commit } from '@/lib/commits'
import { hasCommits, MissingBranch, readComparison, type Comparison } from '@/lib/compare'
import { diffFiles, type FileDiff } from '@/lib/diff'
import { generatedText, type GeneratedBy } from '@/lib/generated'
import { isDefinitiveRefusal, type GitHub } from '@/lib/github'
import { mediaOf, readBlob, readFileAt, type Picture } from '@/lib/media'
import { headLabel, isPost, readPull, type Pull, type PullHeads, type ReviewThread } from '@/lib/pull'
import {
  blobUrl,
  commitUrl,
  compareKey,
  isPullRef,
  PULL_PARTS,
  refKey,
  repoCommitUrl,
  sameRef,
  subjectKey,
  type CompareRef,
  type IssueRef,
  type PullPart,
} from '@/lib/refs'
import { drawMarkdown, hasSignedUpload, type Drawn, type Version } from '@/lib/rendered'
import { inSight } from '@/lib/sight'
import type { Stack } from '@/lib/stack'
import { subjectsOf } from '@/lib/subjects'
import {
  BASE,
  carriedTicks,
  keepsPatch,
  otherTicks,
  readTicked,
  tickFile,
  ticksUnder,
  withPatch,
  type FileTicks,
  type Reading,
} from '@/lib/ticks'
import { clientCache, isImmutableOid, monotonicNow, warmOf } from '@/lib/warm'
import { AREAS, type Area, type Checks, type FileMode, type FileOrder, type Item } from '@/types'

import { branchOpened } from './branches'
import { client, itemRef, items, status, withStack } from './data'
import { generatedIn, ruleIn } from './rules'
import { activeWorkspace, postShown, settings } from './settings'
import { sharedRecord } from './shared'
import { openCompare, openPull, openSubjectKey, openSubject, pullPart, pullScope } from './view'

// --- What the reader saw: visits, viewed files, and a pull request's own file mode ----------------------------------

interface Seen {
  /** The last visit: when, and the head commit then. */
  at: number
  head: string
  /**
   * Where the last visit's diff started, with the head it's of, once what it changed was read there: one value, so tabs
   * that write at once can't pair one head with another's start.
   */
  base?: [head: string, mergeBase: string]
  /** The changes ticked viewed, by the file's path, as lib/ticks names them. */
  ticked: Record<string, string[]>
  /** Changes unticked by hand that would still read as viewed, by GitHub's tick or by other ticks leading there. */
  unticked: Record<string, string[]>
  files?: FileMode
}

// The pull requests a workspace remembers: the latest visited, as many as fit in about a megabyte, a share of the room
// the browser gives the whole app.
const ROOM = 1_000_000

// Each pull request is an entry the tabs share field by field, so a tab doesn't undo what another saw, even of the same
// pull request.
const seenAll = sharedRecord<Seen>(
  () => seenKey(activeWorkspace.value?.id ?? ''),
  (entries) => {
    const kept: [string, Seen][] = []
    let used = 0
    for (const entry of entries.toSorted(([, a], [, b]) => b.at - a.at)) {
      used += entry[0].length + JSON.stringify(entry[1]).length
      if (used > ROOM && kept.length) break
      kept.push(entry)
    }
    return kept
  },
)

// --- The session: one pull request or comparison, from opening it until another opens --------------------------------

/** What a read gives: the answer, still on its way (null), or not to be had. */
type Read<T> = T | 'failed' | null

/** What a page's diff is of: a pull request, or two branches compared. Both list commits and end at a head. */
type Subject = Pull | Comparison
const isPull = (subject: Subject): subject is Pull => isPullRef(subject.ref)

interface Session {
  ref: IssueRef | CompareRef
  /** What the reader saw of it is kept under this key. */
  key: string
  /** The client of the workspace it opened in: every read goes through it. */
  gh: GitHub
  subject: Read<Subject>
  problem: string | null
  missing: string | null
  /** Whether the latest background refresh failed transiently while keeping warm content on screen. */
  refreshFailed: boolean
  /** The visit before this one, which the marks count from. Null on a first visit. */
  lastVisit: Visit | null
  /**
   * The patches of the files' changes the last visit saw, by path, once read: only where its diff started elsewhere,
   * as after a rebase. Undefined till then.
   */
  visitPatches: Read<Map<string, string | null>> | undefined
  runs: Read<CheckRuns>
  /** The head commit OID `runs` belongs to, so stale runs from an earlier head are never shown. */
  runsHead: string | null
  /** The aggregate check state `runs` belongs to, so runs from an earlier status (e.g. success before a rerun failure) are never kept. */
  runsChecks: Checks | null
  /** What each run of commits changed, by its key: ALL for the whole pull request. */
  changes: Map<string, Read<Changes>>
  /** Those reads, by the same key, on their way or done. One that failed is asked again by whoever asks next. */
  reads: Map<string, Promise<Changes | null>>
  /** The repository's .gitattributes at the head, for generated files. */
  attributes: string | null
  /** File texts by `commit:path`, and those asked for, here or on their way. */
  texts: Map<string, Content>
  asked: Set<string>
  /** Files' versions by `commit:path`: read with their texts, or alone for the commits list's ticks. */
  versions: Map<string, string>
  /** Files' bytes by their blobs or `commit:path`, and the types they're read as, here or on their way: see bytesOf. */
  bytes: Map<string, Promise<Blob>>
  /** Markdown files drawn as GitHub draws them, by their blobs, here or on their way. */
  drawn: Map<string, Promise<Drawn>>
  /** Keys in `drawn` whose HTML contained expiring signed upload URLs, and when they were drawn. */
  signedDrawn: Map<string, number>
  /**
   * The head whose commits the commits list read, or is reading, with those on screen: null till then, and after
   * GitHub couldn't answer.
   */
  commitsReadAt: string | null
  /** Commits whose tick from the commits list is on its way, and whether it marks them viewed. */
  ticking: Map<string, boolean>
  textsDone: number
  textsTotal: number
  /**
   * The files' new sides, by `commit:path`, with what their marks go by, and the marks of those whose text says they're
   * generated. A mark goes with the text, by its blob, so a push that changes the file takes it off, one that leaves the
   * file as it was keeps it, and a commit with another text doesn't share it. The text alone gives it: .gitattributes
   * and Settings can change, and are read as they are now.
   */
  newSides: Map<string, NewSide>
  marked: Set<string>
  /** The commits shown, by key, whose diff is read by folder, as their files' areas took too long to come. */
  byFolder: Set<string>
  /**
   * The folders around all the changes' files, with their manifests, which tell the files' areas: until they're read,
   * the files have none, and whether the last read failed. Those read, by `commit:path`, stay for a read again after a
   * push, and the last read's folders say whether it's the one to read.
   */
  folders: Folders | null
  foldersFailed: boolean
  listings: Map<string, Listing | null>
  manifests: Map<string, string | null>
  foldersFor: string | null
  /** What the last read that ended was for: the files it was for have the areas their folders give. */
  foldersRead: string | null
  /** The area the diff narrows its files to, or all of them (null). */
  only: Area | null
  diffs: Map<string, FileDiff>
  /** Its read again on its way, which says whether the page took GitHub's answer, and whether to read once more after. */
  refreshing: Promise<boolean> | null
  refreshAgain: boolean
  /** Whether the queued refresh was explicitly asked for by the reader (bypassing short-lived check-run caches). */
  refreshForce: boolean
  /**
   * The list's copy it was last read again for, the sync that brought it, and how many reads it had, until the page
   * and the list agree. The page can still be behind it after a read, as when GitHub's search runs ahead of the pull
   * request: it's read again on the next syncs, a few times.
   */
  readFor: { copy: string; syncedAt: number | null; reads: number } | null
  /**
   * The checks and conflicts the list's copies had when the page's last read started, of the pull request and the other
   * layers of its stack, each until a copy agrees with the page on it: a copy that differs from them and the page has
   * news, where one that differs from the page alone is just behind it. And when that read started, for a list without
   * a copy then.
   */
  listed: Listed
  readAt: number
  /** When a live read from GitHub last succeeded for this session (0 while only hydrated from IndexedDB). */
  liveReadAt: number
  /** Monotonic request-start order of the latest live read for this session, used to order cross-tab snapshot writes. */
  liveOrder: number
  /** Set when this session was definitively purged (locally or by a peer tab) so in-flight reads cannot resurrect it. */
  purged: boolean
  /**
   * Whether the reader went to GitHub's form for the compared branches' pull request: until they have one, their tab
   * coming back reads them at once.
   */
  pullForm: boolean
  /** Last sync timestamp when a failed background refresh was automatically retried. */
  retrySyncedAt: number | null
  /** How many times its checks were asked for: only the last answer counts. */
  runsAsked: number
  /** Until its own read says, the stack the page before showed, when this pull request is one of its layers. */
  stack: Stack | null
}

const ALL = 'all'

function newSession(ref: IssueRef | CompareRef, gh: GitHub): Session {
  return shallowReactive({
    ref,
    key: subjectKey(ref),
    gh,
    subject: null,
    problem: null,
    missing: null,
    refreshFailed: false,
    lastVisit: null,
    visitPatches: undefined,
    runs: null,
    runsHead: null,
    runsChecks: null,
    changes: shallowReactive(new Map()),
    reads: new Map(),
    attributes: null,
    texts: shallowReactive(new Map()),
    asked: new Set(),
    versions: shallowReactive(new Map()),
    bytes: new Map(),
    drawn: new Map(),
    signedDrawn: new Map(),
    commitsReadAt: null,
    ticking: shallowReactive(new Map()),
    textsDone: 0,
    textsTotal: 0,
    newSides: new Map(),
    marked: shallowReactive(new Set()),
    byFolder: shallowReactive(new Set()),
    folders: null,
    foldersFailed: false,
    listings: new Map(),
    manifests: new Map(),
    foldersFor: null,
    foldersRead: null,
    only: null,
    diffs: new Map(),
    refreshing: null,
    refreshAgain: false,
    refreshForce: false,
    readFor: null,
    listed: {},
    readAt: 0,
    liveReadAt: 0,
    liveOrder: 0,
    purged: false,
    retrySyncedAt: null,
    pullForm: false,
    runsAsked: 0,
    stack: null,
  })
}

const session = shallowRef<Session | null>(null)

/** A visit: when, at which head, and where its diff started, once known. */
interface Visit {
  at: number
  head: string
  base?: string
}

/** Where a visit's diff started, if it was read at that visit's head. */
const visitBase = (seen: Seen) => (Array.isArray(seen.base) && seen.base[0] === seen.head ? seen.base[1] : undefined)

// The visit before this session's first look at each pull request or comparison. Reading one again in the session, or
// reloading the workspace, keeps counting from there.
const sessionVisits = new Map<string, Visit | null>()

/**
 * Reads what a session is of, telling `onHeads` where its diff starts and ends as soon as that's known: from a pull
 * request's first answer, before a long one's other pages. Two branches compared where the head has nothing the base
 * hasn't have no diff. Read again, it keeps from the session's last read what can't have changed since.
 */
async function readSubject(s: Session, onHeads: (heads: Heads) => void, force = false): Promise<Subject> {
  const known = s.subject === 'failed' ? null : s.subject
  if (isPullRef(s.ref))
    return readPull(
      s.gh,
      s.ref,
      (pulled) => onHeads(headsOf(pulled)),
      known && isPull(known) ? known : undefined,
      force,
    )
  const comparison = await readComparison(s.gh, s.ref, known && !isPull(known) ? known : undefined, force)
  if (hasDiff(comparison)) onHeads(headsOf(comparison))
  return comparison
}

// Warm sessions kept in memory per client so stepping between PRs, comparisons, and stack layers renders in 0ms while
// revalidating in the background. Bounded by LRU and automatically dropped on workspace/token switch or cross-tab clear.
const MAX_WARM_SESSIONS = 25
// Rapid same-tab stepping (e.g. `{`/`}` across stack layers or `Shift+J`/`Shift+K`) skips a redundant `readPull` when
// this session had a healthy live read moments ago, the tab hasn't left sight since, and the list reports no news.
const RAPID_STEP_FRESH = 15_000
const sessionsFor = new WeakMap<GitHub, Map<string, Session>>()
const hookedPullRemoves = new WeakSet<GitHub>()

function checkCacheKeyOf(sub: Subject): string {
  return isPull(sub) ? `checks:${sub.id}` : `commitChecks:${sub.ref.repo.toLowerCase()}@${sub.headOid}`
}

function hookPullRemove(gh: GitHub) {
  if (hookedPullRemoves.has(gh)) return
  hookedPullRemoves.add(gh)
  warmOf(gh)?.onRemove((kind, name, fromPeer) => {
    if (kind !== 'view') return
    if (name.startsWith('pull:')) {
      const key = name.slice(5)
      const pooled = sessionsFor.get(gh)?.get(key)
      if (pooled) {
        pooled.purged = true
        pooled.runsAsked++
        pooled.subject = 'failed'
        sessionsFor.get(gh)?.delete(key)
      }
      const active = session.value
      if (fromPeer && active && active.gh === gh && active.key === key) {
        active.purged = true
        active.runsAsked++
        active.subject = 'failed'
        active.problem ??= 'Not found'
        active.refreshFailed = false
        active.retrySyncedAt = null
      }
    } else if (name.startsWith('checks:') || name.startsWith('commitChecks:')) {
      const active = session.value
      const pool = sessionsFor.get(gh)
      if (pool) {
        for (const pooled of pool.values()) {
          if (pooled === active) continue
          const sub = pooled.subject
          if (!sub || sub === 'failed' || checkCacheKeyOf(sub) !== name) continue
          pooled.runsAsked++
          pooled.runs = 'failed'
          pooled.runsHead = null
          pooled.runsChecks = null
        }
      }
      const sub = active?.subject
      if (active && active.gh === gh && sub && sub !== 'failed' && checkCacheKeyOf(sub) === name) {
        if (fromPeer || (active.runs && active.runs !== 'failed')) {
          active.runsAsked++
          active.runs = 'failed'
          active.runsHead = null
          active.runsChecks = null
        }
      }
    }
  })
}
watch(
  client,
  (gh) => {
    if (gh) hookPullRemove(gh)
  },
  { immediate: true },
)
let tabChangedAt = 0
const markTabChanged = () => {
  tabChangedAt = Date.now()
}
globalThis.document?.addEventListener('visibilitychange', markTabChanged)
globalThis.addEventListener?.('focus', markTabChanged)
globalThis.addEventListener?.('blur', markTabChanged)

function getWarmSession(gh: GitHub, key: string): Session | undefined {
  const pool = sessionsFor.get(gh)
  const hit = pool?.get(key)
  if (!hit) return undefined
  pool!.delete(key)
  pool!.set(key, hit)
  return hit
}

function rememberSession(s: Session) {
  if (!s.subject || s.subject === 'failed') return
  hookPullRemove(s.gh)
  const pool = clientCache(sessionsFor, s.gh)
  if (pool.has(s.key)) pool.delete(s.key)
  pool.set(s.key, s)
  while (pool.size > MAX_WARM_SESSIONS) {
    const oldest = pool.keys().next().value
    if (oldest === undefined) break
    pool.delete(oldest)
  }
}

/** Builds a `commit:path -> blobOid` map from folder listings so unchanged manifests hit content-addressed cache. */
function manifestBlobsOf(
  expressions: readonly string[],
  listingOf: (expression: string) => Listing | null | undefined,
): Map<string, string> {
  const blobs = new Map<string, string>()
  for (const expression of expressions) {
    const listing = listingOf(expression)
    const oids = listing?.oids
    if (!oids) continue
    for (const name of manifestsIn(listing)) {
      const oid = oids[name]
      if (oid) blobs.set(expression + name, oid)
    }
  }
  return blobs
}

interface PullSnapshot {
  subject: Subject
  savedAt: number
  order?: number
}

function isNewerSnapshot(next: PullSnapshot, current: unknown): boolean {
  const prev = current as PullSnapshot | undefined
  if (!prev) return true
  if (isPull(next.subject) && isPull(prev.subject) && next.subject.updatedAt !== prev.subject.updatedAt)
    return next.subject.updatedAt > prev.subject.updatedAt
  if (prev.order !== undefined && next.order !== undefined && next.order !== prev.order) return next.order > prev.order
  return next.savedAt >= prev.savedAt
}

function persistSnapshot(s: Session, expectedGen?: number) {
  const warm = warmOf(s.gh)
  if (!warm || s.purged || !s.subject || s.subject === 'failed') return
  const snap: PullSnapshot = {
    subject: s.subject,
    savedAt: Date.now(),
    ...(s.liveOrder && { order: s.liveOrder }),
  }
  void warm.set('view', `pull:${s.key}`, snap, undefined, expectedGen, (cur) => isNewerSnapshot(snap, cur))
}

function purgePullOnDefinitive(s: Session, error: unknown) {
  // Cancel any in-flight check-runs read and mark the session failed before purging so a late read
  // cannot persist this PR snapshot back into L1 or IndexedDB after navigation or across tabs.
  s.purged = true
  s.runsAsked++
  s.subject = 'failed'
  sessionsFor.get(s.gh)?.delete(s.key)
  void warmOf(s.gh)?.remove('view', `pull:${s.key}`)
  if (session.value === s) {
    s.problem = error instanceof Error ? error.message : 'failed'
    s.missing = error instanceof MissingBranch ? error.branch : null
    s.refreshFailed = false
    s.retrySyncedAt = null
  }
}

/**
 * Hydrates a fresh session from a persisted snapshot and the workspace's immutable Git cache (changes, .gitattributes,
 * file texts/versions, folder listings/manifests, and dedicated check-run cache) before setting `s.subject`, so a
 * reload paints the full page in one flicker-free frame while `readAgain` revalidates against GitHub.
 */
async function hydrateFromWarm(s: Session, snap: PullSnapshot, expectedGen: number): Promise<boolean> {
  const warm = warmOf(s.gh)
  if (!warm || s.purged || warm.generation() !== expectedGen) return false
  const read = snap.subject
  const checksRead = read.checks
    ? isPull(read)
      ? peekCheckRuns(s.gh, read)
      : peekCommitRuns(s.gh, read.ref.repo, read.headOid, `${read.headOid} ${read.checks}`)
    : null
  const before = isPull(read) ? adoptComparison(read) : seenAll[s.key]
  if (!sessionVisits.has(s.key))
    sessionVisits.set(s.key, before ? { at: before.at, head: before.head, base: visitBase(before) } : null)
  const lastVisit = sessionVisits.get(s.key) ?? null
  s.lastVisit = lastVisit

  if (hasDiff(read)) {
    const cached = await cachedChanges(warm, headsOf(read))
    if (session.value !== s || s.purged || warm.generation() !== expectedGen) return false
    if (cached) {
      s.attributes = cached.attributes
      s.changes.set(ALL, cached.changes)
      s.reads.set(ALL, Promise.resolve(cached.changes))
      recordRangeVersions(s, cached.changes, read.headOid)
      const byPath = generatedIn(s.ref.repo, cached.attributes)
      const blobs = new Map<string, string>()
      const textExprs: string[] = []
      const folderCommits = new Map<string, string>()
      const present = new Set<string>()
      for (const file of cached.changes.files) {
        const { old, new: next } = sides(file, cached.changes.mergeBase, read.headOid)
        if (old) {
          textExprs.push(old)
          if (file.status === 'removed') blobs.set(old, file.blob)
        }
        if (next) {
          textExprs.push(next)
          blobs.set(next, file.blob)
          s.newSides.set(next, { path: file.path, mark: markOf(file) })
        }
        const visitAt = lastVisit?.head && lastVisit.head !== read.headOid ? blobAt(lastVisit.head, file.path) : null
        if (visitAt) textExprs.push(visitAt)
        if (!byPath(file.path)?.generated && needsFolders(file.path)) {
          for (const folder of foldersAround(file.path)) {
            if (present.has(folder)) continue
            if (next) present.add(folder)
            if (next || !folderCommits.has(folder))
              folderCommits.set(folder, next ? read.headOid : cached.changes.mergeBase)
          }
        }
      }
      const foldersMap = new Map([...folderCommits].map(([folder, commit]) => [folder, `${commit}:${folder}`]))
      const wantedFolderExprs = [...foldersMap.values()]
      const [{ texts, versions }, listings] = await Promise.all([
        cachedTexts(warm, s.ref.repo, textExprs, blobs),
        cachedListings(warm, s.ref.repo, wantedFolderExprs),
      ])
      if (session.value !== s || s.purged || warm.generation() !== expectedGen) return false
      for (const [at, content] of texts) {
        s.texts.set(at, content)
        s.asked.add(at)
        markGenerated(s, at)
      }
      for (const [at, version] of versions) s.versions.set(at, version)
      s.textsTotal += texts.size
      s.textsDone += texts.size
      for (const [expression, listing] of listings) s.listings.set(expression, listing)
      const manifestExprs = wantedFolderExprs.flatMap((expression) =>
        manifestsIn(s.listings.get(expression)).map((name) => expression + name),
      )
      if (manifestExprs.length) {
        const manifestBlobs = manifestBlobsOf(wantedFolderExprs, (expression) => s.listings.get(expression))
        const { texts: mTexts } = await cachedTexts(
          warm,
          s.ref.repo,
          manifestExprs,
          manifestBlobs.size ? manifestBlobs : undefined,
        )
        if (session.value !== s || s.purged || warm.generation() !== expectedGen) return false
        for (const [expr, content] of mTexts) s.manifests.set(expr, 'text' in content ? content.text : null)
      }
      const allFoldersHit =
        wantedFolderExprs.every((expression) => s.listings.has(expression)) &&
        manifestExprs.every((expression) => s.manifests.has(expression))
      if (allFoldersHit) {
        const resolved = new Map<string, Folder>()
        for (const [folder, expression] of foldersMap) {
          const listing = s.listings.get(expression)
          if (!listing) continue
          const manifests: Record<string, string> = {}
          for (const name of manifestsIn(listing)) {
            const text = s.manifests.get(expression + name)
            if (text) manifests[name] = text
          }
          resolved.set(folder, { ...listing, manifests })
        }
        const key = readKey(foldersMap)
        s.folders = resolved
        s.foldersFailed = false
        s.foldersFor = key
        s.foldersRead = key
      }
    }
  }
  const cachedRuns = checksRead ? await checksRead : null
  if (session.value !== s || s.purged || warm.generation() !== expectedGen) return false
  if (cachedRuns) {
    s.runs = cachedRuns.runs
    s.runsHead = read.headOid
    s.runsChecks = read.checks
  } else {
    s.runs = null
    s.runsHead = null
    s.runsChecks = null
  }
  s.subject = read
  rememberSession(s)
  // If the immutable diff entry was evicted from the `git` store, start fetching it now in parallel with `readPull`.
  if (hasDiff(read) && !s.changes.has(ALL)) void readWhole(s, read)
  return true
}

/** Whether a warm L1 session was just read live in this tab with no intervening tab leave, list news, or partial error. */
function isRapidStepFresh(s: Session): boolean {
  if (!s.liveReadAt || Date.now() - s.liveReadAt >= RAPID_STEP_FRESH) return false
  if (tabChangedAt >= s.liveReadAt || behindBy.value !== null) return false
  return !s.refreshFailed && !s.foldersFailed && s.runs !== 'failed' && s.changes.get(ALL) !== 'failed'
}

/** Starts a background revalidation for a warm/hydrated session, counting it against any list news already present. */
function revalidateWarm(s: Session) {
  const behind = behindBy.value
  const reading = behind ? { copy: behind, syncedAt: status.value.syncedAt, reads: 1 } : null
  if (reading) s.readFor = reading
  void refreshPull(false).then((done) => {
    if (!done && reading && s.readFor === reading) s.readFor = { ...reading, reads: 0 }
  })
}

/** Releases in-memory image Blob handles held by a session when navigating away; <=2 MiB images stay in IndexedDB. */
function releaseSessionMedia(s: Session | null) {
  if (s) s.bytes.clear()
}

// Every step writes into the session it started in: once another pull request opens, nothing reads that one again.
async function open(ref: IssueRef | CompareRef, gh: GitHub) {
  hookPullRemove(gh)
  const key = subjectKey(ref)
  const was = session.value
  const warmSession = getWarmSession(gh, key)
  if (warmSession && warmSession.subject && warmSession.subject !== 'failed') {
    if (was && was !== warmSession) releaseSessionMedia(was)
    warmSession.only = null
    warmSession.byFolder.clear()
    if (warmSession.foldersFor !== warmSession.foldersRead) warmSession.foldersFor = null
    // Drop cached Markdown drawings with expiring signed upload URLs so they re-render with fresh links.
    for (const drawnKey of warmSession.signedDrawn.keys()) warmSession.drawn.delete(drawnKey)
    warmSession.signedDrawn.clear()
    if (isPull(warmSession.subject)) adoptComparison(warmSession.subject)
    warmSession.lastVisit = sessionVisits.get(key) ?? warmSession.lastVisit
    session.value = warmSession
    if (hasDiff(warmSession.subject)) {
      if (!warmSession.changes.has(ALL) || warmSession.changes.get(ALL) === 'failed')
        void readWhole(warmSession, warmSession.subject)
      const run = scope.value
      if (run && (!warmSession.changes.has(run.key) || warmSession.changes.get(run.key) === 'failed'))
        void runChanges(warmSession, run)
    }
    if (!isRapidStepFresh(warmSession)) revalidateWarm(warmSession)
    return
  }
  if (was) releaseSessionMedia(was)
  let s = newSession(ref, gh)
  const shown =
    was?.gh === gh
      ? was.subject && was.subject !== 'failed' && isPull(was.subject)
        ? was.subject.stack
        : was.stack
      : null
  if (isPullRef(ref) && shown?.layers.some((layer) => sameRef(layer.ref, ref))) s.stack = shown
  session.value = s
  const own = isPullRef(ref) ? listCopy(ref) : undefined
  if (own) s.listed = listedOf(withStack(own))
  s.readAt = Date.now()
  const warm = warmOf(gh)
  const gen = warm?.generation()
  if (warm && gen !== undefined) {
    const snap = await warm.get<PullSnapshot>('view', `pull:${key}`)
    if (session.value !== s || s.purged) return
    if (snap && warm.generation() === gen) {
      if (await hydrateFromWarm(s, snap, gen)) {
        if (scope.value && hasDiff(snap.subject)) void runChanges(s, scope.value)
        revalidateWarm(s)
        return
      }
      // Navigating away or receiving a peer purge while `hydrateFromWarm` awaited IDB must not fall through.
      if (session.value !== s || s.purged) return
      // Hydration aborted mid-flight (e.g. workspace reset): start from a clean session so partial cached diffs/texts
      // cannot mix with the fresh cold GitHub read below.
      const clean = newSession(ref, gh)
      clean.stack = s.stack
      clean.listed = s.listed
      clean.readAt = s.readAt
      s = clean
      session.value = s
    }
  }
  const readGen = warm?.generation()
  const readOrder = monotonicNow()
  let subject: Subject
  try {
    // What it changed is read as soon as its first answer says where it starts and ends.
    subject = await readSubject(s, (heads) => void allChanges(s, heads))
  } catch (error) {
    if (s.purged) return
    if (error instanceof MissingBranch || isDefinitiveRefusal(error)) {
      purgePullOnDefinitive(s, error)
      return
    }
    if (session.value !== s) return
    s.problem = error instanceof Error ? error.message : 'failed'
    s.missing = null
    s.subject = 'failed'
    return
  }
  if (session.value !== s || s.purged) return
  const before = isPull(subject) ? adoptComparison(subject) : seenAll[s.key]
  if (!sessionVisits.has(s.key))
    sessionVisits.set(s.key, before ? { at: before.at, head: before.head, base: visitBase(before) } : null)
  s.lastVisit = sessionVisits.get(s.key) ?? null
  recordVisit(s, subject)
  s.liveReadAt = Date.now()
  s.liveOrder = readOrder
  s.refreshFailed = false
  s.subject = subject
  const freshGen = !warm || warm.generation() === readGen
  if (freshGen) {
    rememberSession(s)
    persistSnapshot(s, readGen)
  }
  pullFound(subject)
  if (!hasDiff(subject)) return
  if (freshGen) readRuns(s, subject, false, readGen)
  // What the address shows first, then all the changes, which the marks since the last visit count in.
  if (scope.value) void runChanges(s, scope.value)
  void readWhole(s, subject)
}

/** Tells the list two branches compared have a pull request now, so the head's row gives way to the pull request's. */
function pullFound(subject: Subject) {
  if (!isPull(subject) && subject.pull) branchOpened(subject.ref.repo, subject.ref.head)
}

/** Whether there's a diff to read: a pull request always has one. */
const hasDiff = (subject: Subject) => isPull(subject) || hasCommits(subject)

/**
 * The comparison a pull request opened from its branches would have been, before it was opened. A fork that's gone
 * leaves its head without an owner, so no comparison can be told to be its.
 */
function comparedAs(pull: Pull) {
  if (pull.cross && !pull.headOwner) return null
  return compareKey({ repo: pull.ref.repo, base: pull.base, head: headLabel(pull) })
}

/**
 * What the reader saw of a pull request, with what they saw of its branches compared before it was opened: the
 * ticks, and on its first visit that visit too, which its marks then count from, and the file mode. A tick on all the
 * changes starts at the base, so only the comparison with the pull request's own base gives its ticks. They go from
 * its record, so they aren't taken again after the reader unticks them here. The record stays: a tab yet to hear that
 * it went would bring it back with them, but not ticks taken off one by one.
 */
function adoptComparison(pull: Pull): Seen | undefined {
  const key = refKey(pull.ref)
  const from = comparedAs(pull)
  const compared = from === null ? undefined : seenAll[from]
  if (from === null || !compared) return seenAll[key]
  const own = seenAll[key]
  seenAll[key] = own
    ? {
        ...own,
        ticked: { ...compared.ticked, ...own.ticked },
        unticked: { ...compared.unticked, ...own.unticked },
      }
    : compared
  seenAll[from] = { ...compared, ticked: {}, unticked: {} }
  return seenAll[key]
}

// The visit the next one counts from.
function recordVisit(s: Session, subject: Subject) {
  const before = seenAll[s.key]
  seenAll[s.key] = {
    ...before,
    ticked: before?.ticked ?? {},
    unticked: before?.unticked ?? {},
    at: Date.now(),
    head: subject.headOid,
  }
}

/**
 * Once what all the changes at `head` changed is read: where the visit's diff starts, if it's at this head, the ticks
 * a rewritten pull request carries (see carriedTicks), and what the last visit saw, if a push rewrote it since.
 */
function changesRead(s: Session, found: Changes, head: string) {
  recordRangeVersions(s, found, head)
  readVisitPatches(s, found, head)
  const seen = seenAll[s.key]
  if (!seen) return
  if (seen.head === head && visitBase(seen) !== found.mergeBase) seen.base = [head, found.mergeBase]
  for (const file of found.files) {
    const change = { patch: file.patchId, base: found.mergeBase, to: lastVersion(file) }
    const next = carriedTicks(ticksIn(s.key, file.path), change)
    if (next) keep(seen.ticked, file.path, next.ticked)
  }
}

// Once all the changes at the head shown are read, whoever read them: as the page opens, after a push, or as the diff
// goes back to them after a read that failed. And once a visit is recorded at a head read before, out of sight. A
// second time changes nothing. Two branches drawn even have no diff, and what they changed before isn't theirs now.
watch(
  () => {
    const s = session.value
    const all = s?.changes.get(ALL)
    const read = s?.subject
    if (!s || !all || all === 'failed' || !read || read === 'failed' || !hasDiff(read)) return null
    return { s, all, head: read.headOid, visited: seenAll[s.key]?.head }
  },
  (now) => now && changesRead(now.s, now.all, now.head),
)

/**
 * Whether the last visit saw another head than `head` and its diff started elsewhere than `all`'s: a push rewrote the
 * pull request since, as a rebase does.
 */
function rewrittenSince(visit: Visit | null, all: Changes, head: string): visit is Visit & { base: string } {
  return !!visit?.base && visit.base !== all.mergeBase && visit.head !== head
}

/** Reads the patches the last visit saw, once, if a push rewrote the pull request since. */
function readVisitPatches(s: Session, all: Changes, head: string) {
  const visit = s.lastVisit
  if (s.visitPatches !== undefined || !rewrittenSince(visit, all, head)) return
  s.visitPatches = null
  readRange(s.gh, s.ref.repo, visit.base, visit.head).then(
    (found) => (s.visitPatches = new Map(found.files.map((file) => [file.path, file.patchId]))),
    () => (s.visitPatches = 'failed'),
  )
}

// The checks of the head read last.
function readRuns(s: Session, subject: Subject, force = false, expectedGen?: number) {
  const asked = ++s.runsAsked
  if (!subject.checks) {
    s.runs = null
    s.runsHead = null
    s.runsChecks = null
    return
  }
  const warm = warmOf(s.gh)
  const gen = expectedGen ?? warm?.generation()
  if (warm && gen !== undefined && warm.generation() !== gen) return
  const read = isPull(subject)
    ? readCheckRuns(s.gh, subject, force)
    : readCommitRuns(s.gh, subject.ref.repo, subject.headOid, `${subject.headOid} ${subject.checks}`, force)
  read.then(
    (found) => {
      if (asked === s.runsAsked && !s.purged && (!warm || warm.generation() === gen)) {
        s.runs = found
        s.runsHead = subject.headOid
        s.runsChecks = subject.checks
      }
    },
    (error) => {
      if (asked !== s.runsAsked || s.purged) return
      const definitive = isDefinitiveRefusal(error)
      if (definitive || !s.runs || s.runsHead !== subject.headOid || s.runsChecks !== subject.checks) {
        s.runs = 'failed'
        s.runsHead = null
        s.runsChecks = null
      } else {
        // Retain compatible warm runs on transient check-endpoint failure, but flag that refresh failed so the user
        // sees the warning bar and Retry / next-sync auto-retry recovers automatically.
        s.refreshFailed = true
      }
    },
  )
}

/** Whether the commits list is on screen: only then does it read what each commit changed, for its ticks. */
export const commitsOnScreen = shallowRef(false)
/**
 * The commits whose rows the list has on screen, by their IDs: it reads what those changed as they come, so a long
 * list's others wait till they're scrolled to. Null where the browser can't tell, which reads them all.
 */
export const commitsInSight = shallowRef<ReadonlySet<string> | null>(
  typeof IntersectionObserver === 'function' ? new Set() : null,
)
// Whether anything in the pull request is viewed: till then no commit is viewed whole.
function anyViewed(s: Session, read: Subject) {
  if (Object.keys(seenAll[s.key]?.ticked ?? {}).length) return true
  return isPull(read) && read.files.some((file) => file.viewedOnGitHub === 'VIEWED')
}
// It reads them once anything is viewed, after the page's own list of changes, and again after each read of the pull
// request, as others come on screen: a push brings new commits, and a read GitHub couldn't answer is tried again.
watch(
  [
    () => {
      const s = session.value
      const read = s?.subject
      if (!s || !read || read === 'failed' || !commitsOnScreen.value) return null
      const all = s.changes.get(ALL)
      return anyViewed(s, read) && all && all !== 'failed' ? `${read.headOid} ${s.readAt}` : null
    },
    commitsInSight,
  ],
  ([now]) => {
    const read = session.value?.subject
    if (now && read && read !== 'failed') void readCommits(session.value!, read)
  },
)

export function reloadPull() {
  const ref = openSubject.value
  const gh = client.value
  if (!ref || !gh) return Promise.resolve()
  sessionsFor.get(gh)?.delete(subjectKey(ref))
  return open(ref, gh)
}

/**
 * Reads the open pull request or comparison again, as GitHub has it now, without starting over: what's on screen stays
 * until the new answer is in. When its head or base moved, what it changed is read again before the page takes the new
 * answer, so the diff never shows one head's files at another's. So is what it changed when that couldn't be read last
 * time, and the commits shown. Asked again while it reads, it reads once more after. Pass `force` on an explicit
 * reader refresh to bypass short-lived check-run caches too.
 */
export async function refreshPull(force = false): Promise<boolean> {
  const s = session.value
  if (!s || s.subject === null) return false
  if (s.subject === 'failed') {
    await reloadPull()
    return true
  }
  s.refreshAgain = true
  s.refreshForce ||= force
  s.refreshing ??= readAgain(s)
  return s.refreshing
}

async function readAgain(s: Session): Promise<boolean> {
  try {
    while (s.refreshAgain && session.value === s && !s.purged) {
      s.refreshAgain = false
      const force = s.refreshForce
      s.refreshForce = false
      if (s.subject === null || s.subject === 'failed') return false
      const before: Subject = s.subject
      const warm = warmOf(s.gh)
      const gen = warm?.generation()
      const listed = listedOf(copies.value.map(({ item }) => item))
      const readAt = Date.now()
      const readOrder = monotonicNow()
      const heads: { moved: boolean; read?: Promise<{ changes: Changes; attributes: string | null } | null> } = {
        moved: false,
      }
      const next = await readSubject(
        s,
        (found) => {
          heads.moved = found.headOid !== before.headOid || found.baseOid !== before.baseOid
          if (heads.moved || !s.changes.has(ALL) || s.changes.get(ALL) === 'failed')
            heads.read = readChanges(s.gh, found).catch(() => null)
        },
        force,
      )
      const found = heads.read && (await heads.read)
      if (session.value !== s || s.purged) return false
      if (heads.read) {
        s.reads.delete(ALL)
        if (found) {
          s.reads.set(ALL, Promise.resolve(found.changes))
          s.changes.set(ALL, found.changes)
          s.attributes = found.attributes
        } else s.changes.set(ALL, 'failed')
      }
      if (isPull(next)) adoptComparison(next)
      // A tab out of sight reads it again for when it's back, which isn't a visit.
      if (inSight()) recordVisit(s, next)
      // Branches that drew apart have a diff now, read whole.
      const diffNow = hasDiff(next) && !hasDiff(before)
      // Texts GitHub couldn't give are asked for again as the files come in with the new answer.
      for (const [at, content] of s.texts) if ('failed' in content) s.asked.delete(at)
      // So are the patches the last visit saw, as the page takes the new answer.
      if (s.visitPatches === 'failed') s.visitPatches = undefined
      // Clear incompatible check runs before publishing or persisting the updated subject.
      if (next.headOid !== s.runsHead || next.checks !== s.runsChecks) {
        s.runs = null
        s.runsHead = null
        s.runsChecks = null
      }
      s.refreshFailed = false
      s.retrySyncedAt = null
      s.liveOrder = readOrder
      s.subject = next
      const freshGen = !warm || warm.generation() === gen
      if (freshGen) {
        rememberSession(s)
        persistSnapshot(s, gen)
      }
      pullFound(next)
      if (isPull(next)) s.listed = listedAfter(listed, s.listed, next)
      s.readAt = readAt
      s.liveReadAt = readAt
      if (!hasDiff(next)) continue
      if (freshGen) readRuns(s, next, force, gen)
      if (diffNow) void readWhole(s, next)
      if (s.foldersFailed && wantedFolders.value) void readFolders(s, wantedFolders.value, true)
      const run = scope.value
      if (run && s.changes.get(run.key) === 'failed') void runChanges(s, run)
    }
    return session.value === s
  } catch (error) {
    // Definitive refusals (deleted branch, 404/NOT_FOUND, 401/403/FORBIDDEN) purge warm data even if the reader
    // navigated away mid-refresh. Transient errors (network, 5xx, rate limits, or GraphQL `{ data: null }` hiccups)
    // keep warm content visible and flag `refreshFailed` for the warning bar.
    const definitive = error instanceof MissingBranch || isDefinitiveRefusal(error)
    if (definitive) {
      purgePullOnDefinitive(s, error)
    } else if (session.value === s) {
      s.refreshFailed = true
    }
    return false
  } finally {
    s.refreshing = null
  }
}

/** Where a pull request's or two branches' diff starts and ends, as reading its files needs it. */
function headsOf(read: PullHeads | Comparison): Heads {
  const heads = { repo: read.ref.repo, baseOid: read.baseOid, headOid: read.headOid }
  return 'changedFiles' in read
    ? { ...heads, pull: { number: read.ref.number, changedFiles: read.changedFiles } }
    : heads
}

/** What all the changes from `heads` changed, with the repository's .gitattributes there: null when it can't be read. */
const allChanges = (s: Session, heads: Heads) => readOnce(s, ALL, () => readChanges(s.gh, heads))
/** What a run of commits changed: null when it can't be read. */
const runChanges = (s: Session, run: Scope, gh = s.gh) =>
  readOnce(s, run.key, () => readRange(gh, s.ref.repo, run.base, run.head).then((changes) => ({ changes })))
/** What the diff shows changed: a run of commits, or all the changes (null). */
const shownChanges = (s: Session, subject: Subject, run: Scope | null) =>
  run ? runChanges(s, run) : allChanges(s, headsOf(subject))

/** Reads what changed by its key, unless a read of it is on its way or done. One that failed is read again. */
function readOnce(
  s: Session,
  key: string,
  ask: () => Promise<{ changes: Changes; attributes?: string | null }>,
): Promise<Changes | null> {
  let read = s.reads.get(key)
  if (!read) {
    s.changes.set(key, null)
    const asked = ask()
    // A read whose place a newer one took, as a refresh after a push does, leaves the page alone and gives nothing.
    const current: Promise<Changes | null> = asked.then(
      ({ changes, attributes }) => {
        if (s.reads.get(key) !== current) return null
        if (attributes !== undefined) s.attributes = attributes
        s.changes.set(key, changes)
        return changes
      },
      () => {
        if (s.reads.get(key) !== current) return null
        s.reads.delete(key)
        s.changes.set(key, 'failed')
        return null
      },
    )
    read = current
    s.reads.set(key, read)
  }
  return read
}

/** Reads all the changes, then their files' texts. */
async function readWhole(s: Session, subject: Subject) {
  const found = await allChanges(s, headsOf(subject))
  if (found) await readTextsOf(s, toFiles(s, found, subject.headOid), null)
}

/** A file's new side as a mark of generated text goes by: its path, and its blob, whatever commit it's read at. */
interface NewSide {
  path: string
  mark: string
}
const markOf = (file: { path: string; blob: string }) => `${file.blob} ${file.path}`

/**
 * Reads the texts of the files a run's diff shows, or all the changes': each file's two sides, and in all the changes
 * its copy from the last visit, together, so the top of the page fills first.
 */
function readTextsOf(s: Session, files: PullFile[], run: Scope | null) {
  return readTextsInto(
    s,
    files.flatMap((file) => [
      { at: file.oldAt, blob: file.status === 'removed' ? file.blob : undefined },
      {
        at: file.newAt,
        blob: file.status !== 'removed' ? file.blob : undefined,
        side: { path: file.path, mark: markOf(file) },
      },
      { at: run ? null : visitedAt(s, file) },
    ]),
  )
}

/**
 * Reads the texts not asked for yet: a small first read, so the top of the page fills first, then the rest side by
 * side. A read that fails leaves its own files unreadable, not the whole diff. A file's new side may mark it generated.
 */
async function readTextsInto(s: Session, wanted: { at: string | null; blob?: string; side?: NewSide }[]) {
  // A file's new side may have been read already, as another diff's old side.
  for (const { at, side } of wanted)
    if (at && side && !s.newSides.has(at)) {
      s.newSides.set(at, side)
      markGenerated(s, at)
    }
  const fresh = wanted.filter(
    (each): each is { at: string; blob?: string; side?: NewSide } => !!each.at && !s.asked.has(each.at),
  )
  for (const { at } of fresh) s.asked.add(at)
  s.textsTotal += fresh.length
  const reads: (typeof fresh)[] = []
  for (let start = 0, size = 24; start < fresh.length; start += size, size = BLOBS_PER_READ)
    reads.push(fresh.slice(start, start + size))
  await Promise.all(
    reads.map(async (read) => {
      const blobs = new Map<string, string>()
      for (const each of read) if (each.blob) blobs.set(each.at, each.blob)
      const answers = await readTexts(
        s.gh,
        s.ref.repo,
        read.map((each) => each.at),
        blobs.size ? blobs : undefined,
      )
      read.forEach(({ at }, index) => {
        const { content, version } = answers[index]
        // A read that failed leaves a text a later read found, as a Refresh asks again while it's on its way: a
        // commit's text doesn't change.
        const had = s.texts.get(at)
        if ('failed' in content && had && !('failed' in had)) return
        s.texts.set(at, content)
        if (version !== undefined) s.versions.set(at, version)
        markGenerated(s, at)
      })
      s.textsDone += read.length
    }),
  )
}

function markGenerated(s: Session, at: string) {
  const side = s.newSides.get(at)
  const content = s.texts.get(at)
  if (side && content && 'text' in content && generatedText(side.path, content.text)) s.marked.add(side.mark)
}

/**
 * Records known Git blob OIDs from a fetched diff range (`head:path` and, for added/removed files, `mergeBase:path`)
 * into `s.versions`, so later commits touching the same files skip redundant GraphQL `readVersions` lookups.
 */
function recordRangeVersions(s: Session, found: Changes, head: string) {
  if (!isImmutableOid(head)) return
  const baseImmutable = isImmutableOid(found.mergeBase)
  for (const file of found.files) {
    if (!isImmutableOid(file.blob)) continue
    if (file.status === 'removed') {
      if (baseImmutable) s.versions.set(blobAt(found.mergeBase, file.oldPath ?? file.path), file.blob)
      s.versions.set(blobAt(head, file.path), NO_FILE)
    } else {
      s.versions.set(blobAt(head, file.path), file.blob)
      if (file.status === 'added' && baseImmutable) s.versions.set(blobAt(found.mergeBase, file.path), NO_FILE)
    }
  }
}

// Match GitHub client's 4-slot lane so visible commits load concurrently after a rebase without queuing past scroll-away
// or starving user-initiated `.first()` reads.
const COMMIT_CONCURRENCY = 4

/**
 * What each commit on screen changed and its files' first versions, for the commits list's ticks: bounded concurrent
 * commit reads, then one batched version lookup without their texts. Commits GitHub listed only some files of never
 * read viewed whole. Stops once another pull request opens, another head comes, or other commits come on screen.
 */
async function readCommits(s: Session, subject: Subject) {
  const sight = commitsInSight.value
  const runs = [...ownRuns(subject.commits)].flatMap(([oid, run]) => (run && (!sight || sight.has(oid)) ? [run] : []))
  const asked = sight ? `${subject.headOid} ${runs.map((run) => run.head).join(' ')}` : subject.headOid
  if (s.commitsReadAt === asked) return
  s.commitsReadAt = asked
  const warm = warmOf(s.gh)
  const gen = warm?.generation()
  const current = () =>
    session.value === s && !s.purged && s.commitsReadAt === asked && (!warm || warm.generation() === gen)
  let failed = false
  const succeeded: { run: Scope; found: Changes }[] = []
  let next = 0
  async function worker() {
    while (current() && next < runs.length) {
      const run = runs[next++]
      const found = await runChanges(s, run)
      if (s.purged || (warm && warm.generation() !== gen)) return
      if (!found) {
        failed = true
        continue
      }
      recordRangeVersions(s, found, run.head)
      succeeded.push({ run, found })
    }
  }
  await Promise.all(Array.from({ length: Math.min(COMMIT_CONCURRENCY, runs.length) }, worker))
  if (!current()) return
  const coming = (at: string) => s.asked.has(at) && !s.texts.has(at)
  const firsts = new Set<string>()
  for (const { run, found } of succeeded) {
    for (const at of firstsOf(s, found, run.head)) {
      if (!coming(at)) firsts.add(at)
    }
  }
  const wanted = [...firsts]
  const versions = await readFirsts(s, wanted)
  if (current() && (failed || wanted.some((at) => !versions.has(at)))) s.commitsReadAt = null
}

/** The first versions of a run's files that aren't known: none for a run GitHub listed only some files of. */
const firstsOf = (s: Session, found: Changes, head: string) =>
  found.capped
    ? []
    : toFiles(s, found, head).flatMap((file) => (file.oldAt && !s.versions.has(file.oldAt) ? [file.oldAt] : []))

/** Reads files' versions without their texts. */
async function readFirsts(s: Session, at: string[], gh = s.gh) {
  const versions = at.length ? await readVersions(gh, s.ref.repo, at) : new Map<string, string>()
  for (const [each, version] of versions) s.versions.set(each, version)
  return versions
}

/** The expressions not read yet, or not to be had, of those asked for. */
const unread = <T>(read: Map<string, T>, expressions: string[]) =>
  expressions.filter((expression) => !read.has(expression))

/**
 * The folders around files that their projects may place, which tell their areas, as `commit:folder` expressions by
 * folder: at the commit the first file in it is shown at, or at the base where only removed files were in it.
 */
function foldersOf(files: PullFile[]): Map<string, string> {
  const commits = new Map<string, string>()
  // The folders read where a file is, rather than where one was removed.
  const present = new Set<string>()
  // Which files are generated by their texts grows as the texts come: the folders go by their paths alone.
  for (const file of files.filter((each) => !generatedBy.value(each.path)?.generated && needsFolders(each.path)))
    for (const folder of foldersAround(file.path)) {
      if (present.has(folder)) continue
      if (file.newAt) present.add(folder)
      if (file.newAt || !commits.has(folder)) commits.set(folder, file.newAt ? file.at : file.base)
    }
  return new Map([...commits].map(([folder, commit]) => [folder, `${commit}:${folder}`]))
}
// What a read of folders is for: the same folders at the same commits, whatever the files.
const readKey = (folders: Map<string, string>) => [...folders.values()].toSorted().join(' ')

/**
 * Reads the `folders` around the changes' files, each folder's listing, then the manifests in them. What was read
 * before isn't read again, and until the new folders are in, the files keep the areas they had, and new ones take what
 * those read so far say. A read that another took the place of, as after a push, gives nothing. Folders that can't be
 * read keep what the last read had of them, and are read `again` on the next refresh.
 */
async function readFolders(s: Session, folders: Map<string, string>, again = false) {
  const at = (folder: string) => folders.get(folder)!
  const wanted = [...folders.values()]
  const key = readKey(folders)
  if (key === s.foldersFor && !again) return
  s.foldersFor = key
  for (const [expression, listing] of await readListings(s.gh, s.ref.repo, unread(s.listings, wanted)))
    s.listings.set(expression, listing)
  if (session.value !== s) {
    if (s.foldersFor === key) s.foldersFor = null
    return
  }
  const manifests = wanted.flatMap((expression) =>
    manifestsIn(s.listings.get(expression)).map((name) => expression + name),
  )
  const manifestBlobs = manifestBlobsOf(wanted, (expression) => s.listings.get(expression))
  for (const [expression, text] of await readAllTexts(
    s.gh,
    s.ref.repo,
    unread(s.manifests, manifests),
    manifestBlobs.size ? manifestBlobs : undefined,
  ))
    s.manifests.set(expression, text)
  if (s.foldersFor !== key) return
  const read = new Map<string, Folder>()
  let failed = false
  for (const folder of folders.keys()) {
    const listing = s.listings.get(at(folder))
    const names = manifestsIn(listing)
    const texts: Record<string, string> = {}
    for (const name of names) {
      const text = s.manifests.get(at(folder) + name)
      if (text) texts[name] = text
    }
    // A folder that couldn't be read whole keeps what the last read had of it.
    if (listing === undefined || names.some((name) => !s.manifests.has(at(folder) + name))) {
      failed = true
      const kept = s.folders?.get(folder)
      if (kept) read.set(folder, kept)
    } else if (listing) read.set(folder, { ...listing, manifests: texts })
  }
  s.folders = read
  s.foldersFailed = failed
  s.foldersRead = key
}

// What the open session holds, as what's on screen reads it.
const current = <T>(read: (s: Session) => T, otherwise: T) =>
  computed(() => (session.value ? read(session.value) : otherwise))

/** The open pull request, or the two branches compared: what the diff, the commits and the checks are of. */
export const subject = current((s) => (s.subject === 'failed' ? null : s.subject), null)
export const pull = computed(() => (subject.value && isPull(subject.value) ? subject.value : null))
/** The stack the page shows: the pull request's, or while it's read, the one the page before showed it in. */
export const pageStack = computed(() => (pull.value ? pull.value.stack : (session.value?.stack ?? null)))
export const comparison = computed(() => (subject.value && !isPull(subject.value) ? subject.value : null))

/**
 * The parts the open page has beside its diff: two branches compared have no conversation, and only a pull request in
 * a stack has its stack. Until its page is read, the list's copy says whether it's in one, or the address that asks
 * for its stack.
 */
export const pageParts = computed<readonly PullPart[]>(() => {
  if (openCompare.value) return PULL_PARTS.filter((part) => part !== 'conversation' && part !== 'stack')
  const ref = openPull.value
  const stacked = !!pageStack.value || (!pull.value && !!ref && (!!listCopy(ref)?.stack || pullPart.value === 'stack'))
  return stacked ? PULL_PARTS : PULL_PARTS.filter((part) => part !== 'stack')
})
export const problem = current((s) => s.problem, null)
/** The branch a comparison can't find, when that's why it can't be read. */
export const missingBranch = current((s) => s.missing, null)
/** Whether the last background refresh failed transiently while keeping warm content visible. */
export const refreshFailed = current((s) => s.refreshFailed, false)

/** A commit on GitHub: in its pull request, or on its own. */
export function commitLink(oid: string) {
  const ref = session.value?.ref
  if (!ref) return '#'
  return isPullRef(ref) ? commitUrl(ref, oid) : repoCommitUrl(ref.repo, oid)
}

/** Whose commits the commits list needn't name: the pull request's author, or whoever made a branch's last commit. */
export const usualAuthor = computed(() =>
  pull.value ? (pull.value.post.author?.login ?? null) : (comparison.value?.author ?? null),
)
/** Every check on the last commit, once here, and whether they're on their way or couldn't be read. */
export const runs = current((s) => (s.runs === 'failed' ? null : s.runs), null)
export const runsState = current((s) => (s.runs === 'failed' ? 'failed' : s.runs ? 'ready' : 'loading'), 'loading')
const lastVisit = current((s) => s.lastVisit, null)
export const textsDone = current((s) => s.textsDone, 0)
export const textsTotal = current((s) => s.textsTotal, 0)

// --- Files ----------------------------------------------------------------------------------------------------------

export interface PullFile extends FileChange {
  generated: boolean
  /** Its area, and why: null until the folders around the files are read. */
  place: Placed | null
  /** The commit the diff shows it at: the head, or the last of the commits shown. */
  at: string
  /** The commit its old side is read at: where the base and the head meet, or the commit before those shown. */
  base: string
  /** Expressions of its two sides' texts, null for a side it doesn't have. */
  oldAt: string | null
  newAt: string | null
}

/** Which of the pull request's files are generated by their paths, and what says so. */
const generatedBy = computed(() => generatedIn(session.value?.ref.repo ?? '', session.value?.attributes ?? null))

/** What says whether a file is generated: what its path does, or else its text, which marks it or doesn't. */
export function generatedWhy(file: PullFile): GeneratedBy['by'] | 'text' | 'none' {
  return generatedBy.value(file.path)?.by ?? (file.generated ? 'text' : 'none')
}

/**
 * The files' areas: by the folders around them, the repository's .gitattributes and the reader's own rules for it.
 * Null until those folders are read; when they can't be, by the paths alone.
 */
const areaOf = computed(() => {
  const s = session.value
  if (!s?.folders) return null
  const ruled = ruleIn(s.ref.repo)
  return areaReader({ folders: s.folders, attributes: s.attributes, ruleOf: (path) => ruled('area', path) })
})
/** Whether the files' areas are still being read, or could be read by their paths alone. */
export const areasState = current((s) => (s.foldersFailed ? 'paths' : s.folders ? 'ready' : 'reading'), 'reading')

// Generated files are left out of the areas, as the diff leaves them out.
const GENERATED: Placed = { area: null, why: { by: 'generated' } }

/** Files from the base, or the commit before a run of commits, to `head`. */
function toFiles(s: Session, found: Changes, head: string): PullFile[] {
  const place = areaOf.value
  return found.files
    .map((file) => {
      const { old, new: next } = sides(file, found.mergeBase, head)
      const generated = generatedBy.value(file.path)?.generated ?? (next !== null && s.marked.has(markOf(file)))
      const placed = generated ? GENERATED : (place?.(file.path) ?? null)
      return { ...file, at: head, base: found.mergeBase, oldAt: old, newAt: next, generated, place: placed }
    })
    .toSorted((a, b) => comparePaths(a.path, b.path))
}

// Folders before files at each level, as a file tree lists them.
function comparePaths(a: string, b: string): number {
  const pa = a.split('/')
  const pb = b.split('/')
  for (let index = 0; index < Math.min(pa.length, pb.length); index++) {
    const lastA = index === pa.length - 1
    const lastB = index === pb.length - 1
    if (pa[index] !== pb[index]) {
      if (lastA !== lastB) return lastA ? 1 : -1
      return pa[index].localeCompare(pb[index])
    }
  }
  return pa.length - pb.length
}

/** A run's files, or the whole pull request's (null): read, on their way (null), or not to be had. */
function filesOf(run: Scope | null): Read<PullFile[]> {
  const s = session.value
  const found = s?.changes.get(keyOf(run))
  if (!s || !subject.value || !found) return null
  return found === 'failed' ? 'failed' : toFiles(s, found, run?.head ?? subject.value.headOid)
}

/** Every file the pull request changes, whatever commits the diff shows: read, on their way (null), or not to be had. */
const wholeRead = computed(() => filesOf(null))
const allFiles = computed(() => (Array.isArray(wholeRead.value) ? wholeRead.value : []))

// --- Commits shown --------------------------------------------------------------------------------------------------

/** A run of the pull request's commits, by place in its list, from the commit before the first to the last. */
export interface Scope {
  key: string
  base: string
  head: string
  from: number
  to: number
  commits: Commit[]
}

/** The commits the diff shows, as the address names them. Null for all the changes, or for commits it can't find. */
export const scope = computed<Scope | null>(() => {
  const named = pullScope.value
  const commits = subject.value?.commits ?? []
  if (!named || !commits.length) return null
  const at = (sha: string) => commits.findIndex((commit) => commit.oid.startsWith(sha))
  let from: number
  let to: number
  const { before, last } = named
  if (before) {
    to = at(last)
    // The run starts after a commit of the pull request's, or with the first, after the commit before it.
    const after = at(before)
    from = after >= 0 ? after + 1 : commits[0].parent?.startsWith(before) ? 0 : -1
  } else from = to = at(last)
  return from < 0 || to < from ? null : runOf(commits, from, to)
})

/** A run's key, or all the changes' (null). */
const keyOf = (run: Scope | null) => run?.key ?? ALL

/** Where a run starting at the `from`th commit starts: the commit before it. A root commit has none. */
const baseOf = (commits: Commit[], from: number) => commits[from].parent ?? commits[from - 1]?.oid ?? null

/** Each commit's own run, by its oid: null for one with no parent to diff it against. */
const ownRuns = (commits: Commit[]) =>
  new Map(commits.map((commit, index) => [commit.oid, runOf(commits, index, index)]))
const commitRuns = computed(() => ownRuns(subject.value?.commits ?? []))

/** The run of commits from the `from`th to the `to`th, or null from a root commit. */
function runOf(commits: Commit[], from: number, to: number): Scope | null {
  const base = baseOf(commits, from)
  const head = commits[to].oid
  return base ? { key: `${base}..${head}`, base, head, from, to, commits: commits.slice(from, to + 1) } : null
}

/** How many of the commits, the oldest, aren't listed: a very long pull request's are left out. */
export const earlierCommits = computed(() =>
  subject.value ? Math.max(0, subject.value.commitCount - subject.value.commits.length) : 0,
)

/**
 * Shows a run of commits, from the `from`th to the `to`th, or one alone. All of them shows all the changes: all those
 * listed, when they're not all of them, are a run.
 */
export function showCommits(from: number, to = from) {
  const commits = subject.value?.commits ?? []
  const [first, last] = from <= to ? [from, to] : [to, from]
  if (!commits[first] || !commits[last]) return
  const base = baseOf(commits, first)
  const all = first === 0 && last === commits.length - 1 && commits.length > 1 && !earlierCommits.value
  if (!base || all) pullScope.value = null
  else pullScope.value = { before: first === last ? null : base, last: commits[last].oid }
}
export function showAllChanges() {
  pullScope.value = null
}

/** The files the diff can show: the pull request's, or those the commits shown changed. */
const files = computed(() => filesOf(scope.value))

/**
 * The folders the files whose areas are asked for need, once the pull request's are read: the pull request's files,
 * then those of the commits shown, which can be others, as a change a later commit took back. A folder around both is
 * read at the head.
 */
const wantedFolders = computed(() => {
  const whole = wholeRead.value
  if (!Array.isArray(whole)) return null
  const shown = scope.value ? files.value : null
  return foldersOf(Array.isArray(shown) ? [...whole, ...shown] : whole)
})
watch(wantedFolders, (folders) => {
  const s = session.value
  if (s && folders) void readFolders(s, folders)
})
/** Whether those files have the areas their folders give, rather than what the folders read before say. */
const placed = computed(() => !!wantedFolders.value && session.value?.foldersRead === readKey(wantedFolders.value))

// The diff shown reads its files' texts once its files are known, whoever read them.
watch(scope, (run) => {
  const s = session.value
  if (s && subject.value) void shownChanges(s, subject.value, run)
})
watch(files, (found) => {
  const s = session.value
  if (s && Array.isArray(found)) void readTextsOf(s, found, scope.value)
})
export const filesState = computed(() => (files.value === 'failed' ? 'failed' : files.value ? 'ready' : 'loading'))
/** Whether GitHub listed only the first files a run of commits changed, or the whole pull request (null). */
function cappedOf(run: Scope | null) {
  const found = session.value?.changes.get(keyOf(run))
  return !!found && found !== 'failed' && found.capped
}
export const filesCapped = computed(() => cappedOf(scope.value))

/** The files of the diff shown, generated ones too. */
export const listedFiles = computed(() => (Array.isArray(files.value) ? files.value : []))
/** Of some files, those that count, as viewed or in a size: generated ones don't. */
export const countedOf = (found: PullFile[]) => found.filter((file) => !file.generated)
/** Of some files, those whose viewed marks a run of commits goes by: all of them, when none counts, as in a lockfile's update. */
const ticksCount = (found: PullFile[]) => {
  const counted = countedOf(found)
  return counted.length ? counted : found
}

/** The area the tree and the diff narrow their files to, or null for all of them. */
export const onlyArea = computed({
  get: () => session.value?.only ?? null,
  set: (area) => {
    if (session.value) session.value.only = area
  },
})
/** Narrows the tree and the diff to an area, or back to all of them when it's the one they're narrowed to. */
export const showOnly = (area: Area) => (onlyArea.value = onlyArea.value === area ? null : area)

const inArea = (file: PullFile, area: Area | null) => !area || file.place?.area === area

/** Where a file is in a diff read by area: in its area, or with those left out of the areas, as generated ones. */
export type Section = Area | 'vendored' | 'generated'
const SECTIONS: Section[] = [...AREAS, 'vendored', 'generated']
/** A file's section, or null while its area is still being read. */
export function sectionOf(file: PullFile): Section | null {
  if (file.generated) return 'generated'
  return file.place && (file.place.area ?? 'vendored')
}
/** The files the tree and the diff can show: those in the area they're narrowed to, by folder. */
const narrowed = computed(() => listedFiles.value.filter((file) => inArea(file, onlyArea.value)))

// A diff read by area waits for its files' areas before the tree and the diff show any, so its files don't change places
// under the reader. Waiting too long, it reads by folder, and stays so until the reader picks an order. With a
// workspace's own sync running, the areas of a pull request of 137 files came 1.5 to 3 s after its files, while their
// texts were still coming.
const AREAS_WAIT = 10_000
const runKey = computed(() => scope.value?.key ?? '')
const byFolder = computed(() => settings.fileOrder === 'folders' || !!session.value?.byFolder.has(runKey.value))
/** The order the diff's files are in: by area, as the reader likes it, or by folder. Picking one keeps it. */
export const fileOrder = computed<FileOrder>({
  get: () => (byFolder.value ? 'folders' : 'areas'),
  set: (order) => {
    session.value?.byFolder.clear()
    settings.fileOrder = order
  },
})
/** Whether the tree and the diff wait for the files' areas before they show any. */
export const awaitingAreas = computed(
  () => filesState.value === 'ready' && !byFolder.value && narrowed.value.some((file) => !sectionOf(file)),
)
let waiting: ReturnType<typeof setTimeout> | undefined
watch([session, runKey, awaitingAreas], ([s, key, waits]) => {
  clearTimeout(waiting)
  if (s && waits) waiting = setTimeout(() => s.byFolder.add(key), AREAS_WAIT)
})

/**
 * The diff's files in sections, in the order they're read in. By area, a section for each area and the files left out
 * of the areas, by folder within each. By folder, the files in one section with no name, and the generated ones in
 * their own after it. Null while the diff waits for the files' areas.
 */
export const sections = computed<{ section: Section | null; files: PullFile[] }[] | null>(() => {
  if (awaitingAreas.value) return null
  const placeOf = (file: PullFile) => (!byFolder.value ? sectionOf(file)! : file.generated ? 'generated' : null)
  const by = new Map<Section | null, PullFile[]>()
  for (const file of narrowed.value) {
    const key = placeOf(file)
    const some = by.get(key)
    if (some) some.push(file)
    else by.set(key, [file])
  }
  return [null, ...SECTIONS].flatMap((section) => (by.has(section) ? [{ section, files: by.get(section)! }] : []))
})

/** Whether the sections show, in the diff and the tree: a diff of one area reads as one by folder does. */
export const sectioned = computed(() => (sections.value?.length ?? 0) > 1)
/**
 * Whether a section has its own header in the diff and its own row in the tree: a named one, where the sections show,
 * and the generated files' always, which says why they're folded.
 */
export const headed = (section: Section | null) => section === 'generated' || (!!section && sectioned.value)

/** The files the tree and the diff show, in the order the reader reads them in: by area, or by folder. */
export const shownFiles = computed(() => sections.value?.flatMap((section) => section.files) ?? [])

// An area narrowed to that has no files left, as after a rule moved them, gives way to all of them: once they're read,
// as another commit's are, and placed, as the folders a commit's files need are read after them.
watch([files, placed], ([found, done]) => {
  if (done && Array.isArray(found) && !found.some((file) => inArea(file, onlyArea.value))) onlyArea.value = null
})

// What a test can be named for: code, and the tooling around it.
const TESTED: (Area | undefined | null)[] = ['database', 'backend', 'code', 'mobile', 'frontend', 'config']

const pathsIn = (areas: (Area | undefined | null)[]) =>
  listedFiles.value.filter((file) => areas.includes(file.place?.area)).map((file) => file.path)
/** The file each test of the diff's is named for, where the diff has it too. */
export const subjects = computed(() => subjectsOf(pathsIn(['tests']), pathsIn(TESTED)))

/** Makes a file one the tree and the diff show, whatever the commits shown: in another area. */
export function revealFile(path: string) {
  const file = [...listedFiles.value, ...allFiles.value].find((each) => each.path === path)
  if (file && !inArea(file, onlyArea.value)) onlyArea.value = null
}

/** The pull request's lines added and removed, without generated files, whatever commits the diff shows. */
export const totals = computed(() => sizeOf(allFiles.value))
/** The same for the commits shown. */
export const shownTotals = computed(() => sizeOf(listedFiles.value))
/**
 * The lines added and removed with generated files too: GitHub's count for a pull request, which lists them all, and
 * what two branches' files add up to.
 */
export const wholeTotals = computed(() =>
  pull.value
    ? { additions: pull.value.additions, deletions: pull.value.deletions }
    : {
        additions: allFiles.value.reduce((sum, file) => sum + file.additions, 0),
        deletions: allFiles.value.reduce((sum, file) => sum + file.deletions, 0),
      },
)

function sizeOf(list: PullFile[]) {
  const counted = countedOf(list)
  return {
    additions: counted.reduce((sum, file) => sum + file.additions, 0),
    deletions: counted.reduce((sum, file) => sum + file.deletions, 0),
    files: counted.length,
    left: list.length - counted.length,
  }
}

// --- Diffs ----------------------------------------------------------------------------------------------------------

const EMPTY: Content = { text: '' }

/** A side's text: here, on its way (undefined), or empty for a side the file doesn't have. */
export function contentOf(at: string | null): Content | undefined {
  return at === null ? EMPTY : session.value?.texts.get(at)
}

/** What `read` gives for `key`, read once a page: one that couldn't be read is asked for again next time. */
function readOnPage<T>(cache: (s: Session) => Map<string, Promise<T>>, key: string, read: (s: Session) => Promise<T>) {
  const s = session.value
  if (!s) return Promise.reject(new Error('No pull request open'))
  const kept = cache(s)
  let found = kept.get(key)
  if (!found) {
    const reading = read(s)
    reading.catch(() => kept.get(key) === reading && kept.delete(key))
    kept.set(key, (found = reading))
  }
  return found
}

/**
 * A changed file's old and new versions as the images or videos they are by their names, once read: null for a side it
 * doesn't have, and for the file while a side is on its way or isn't one.
 */
export function picturesOf(file: PullFile): { old: Picture | null; new: Picture | null } | null {
  // A side whose name says nothing, as one renamed from `icon.xml` to `icon.svg`, is what the file's name says it is.
  const media = (path: string) => mediaOf(path) ?? mediaOf(file.path)
  const old = file.oldAt === null ? null : pictureAt(file.oldAt, media(file.oldPath ?? file.path))
  const next = file.newAt === null ? null : pictureAt(file.newAt, media(file.path))
  return old === undefined || next === undefined ? null : { old, new: next }
}

/** A side as an image or a video, read by its blob: a text one, as an SVG, is its own image. */
function pictureAt(at: string, media: ReturnType<typeof mediaOf>): Picture | undefined {
  const s = session.value
  const id = s?.versions.get(at)
  const content = contentOf(at)
  if (!s || !media || !id || !content) return undefined
  const { kind, type } = media
  const { commit, path } = blobPlace(at)
  const link = blobUrl(s.ref.repo, commit, path)
  if ('text' in content) {
    const { text } = content
    return { kind, id, link, read: async () => new Blob([text], { type }) }
  }
  return {
    kind,
    id,
    link,
    read: () => bytesOf(id, type, kind),
    bytes: 'binary' in content ? content.binary : undefined,
  }
}

/**
 * A blob's bytes, as a file of `type`. An image's are read once a page: the page shows the same images again as the
 * commits it shows change. A video's, which can be a hundred megabytes, are read each time it's asked for, and kept
 * only while it shows.
 */
function bytesOf(oid: string, type: string, kind: Picture['kind']): Promise<Blob> {
  const read = (s: Session) => readBlob(s.gh, s.ref.repo, oid, type)
  if (kind === 'image') return readOnPage((s) => s.bytes, `${oid} ${type}`, read)
  return session.value ? read(session.value) : Promise.reject(new Error('No pull request open'))
}

/** A file's bytes at a commit, as a file of `type`, read once a page, as an image a Markdown file shows. */
export const bytesAt = (commit: string, path: string, type: string) =>
  readOnPage(
    (s) => s.bytes,
    `${blobAt(commit, path)} ${type}`,
    (s) => readFileAt(s.gh, s.ref.repo, commit, path, type),
  )

// Signed upload URLs in rendered Markdown expire in 5 minutes; never reuse them in memory past 60s.
const SIGNED_DRAWN_TTL = 60_000

/**
 * A Markdown file's text at a `commit:path`, as GitHub draws it, with where it was read, once its text is in. Drawn
 * once a page by its blob: the same text renamed, or at another commit, isn't drawn again unless it held an expiring
 * signed upload link.
 */
export async function drawnOf(at: string): Promise<Version> {
  const s = session.value
  const content = s?.texts.get(at)
  if (!s || !content || !('text' in content)) throw new Error('No text to draw')
  const { text } = content
  const key = s.versions.get(at) ?? at
  const signedAt = s.signedDrawn.get(key)
  if (signedAt !== undefined && Date.now() - signedAt >= SIGNED_DRAWN_TTL) {
    s.drawn.delete(key)
    s.signedDrawn.delete(key)
  }
  const drawn = await readOnPage(
    (each) => each.drawn,
    key,
    async (each) => {
      const out = await drawMarkdown(each.gh, each.ref.repo, text, each.versions.get(at))
      if (hasSignedUpload(out.html)) each.signedDrawn.set(key, Date.now())
      return out
    },
  )
  return { ...drawn, repo: s.ref.repo, ...blobPlace(at) }
}

/**
 * The file's diff, once both its sides are in. Null while they load. Otherwise why it can't be shown: a binary file, a
 * text too long for GitHub to give, or a side GitHub couldn't read.
 */
export const diffOf = (file: PullFile) => readDiff(file, true)
/** A file's diff only if it's worked out already: a folded file's, which isn't worked out until it opens. */
export const knownDiffOf = (file: PullFile) => readDiff(file, false)

function readDiff(file: PullFile, work: boolean): FileDiff | null | 'binary' | 'tooBig' | 'failed' {
  const s = session.value
  const old = contentOf(file.oldAt)
  const next = contentOf(file.newAt)
  if (!s || !old || !next) return null
  if ('binary' in old || 'binary' in next) return 'binary'
  if ('tooBig' in old || 'tooBig' in next) return 'tooBig'
  if (!('text' in old) || !('text' in next)) return 'failed'
  const visit = visitOf(file)
  if (visit === 'loading') return null
  // What the last visit saw of the file: its text then, as it is now (seen whole), or nothing, without a visit.
  const seen = visit ? (visit.text === next.text ? 'now' : 'then') : 'none'
  const key = `${file.oldAt}|${file.newAt}|${settings.ignoreSpace}|${seen}`
  let diff = s.diffs.get(key)
  if (!diff && work) {
    diff = diffFiles({ old: old.text, new: next.text, ignoreSpace: settings.ignoreSpace, visited: visit?.text })
    s.diffs.set(key, diff)
  }
  return diff ?? null
}

// --- Since the last visit -------------------------------------------------------------------------------------------

/** Whether the marks since the last visit show: there was one, and the diff shows the whole pull request. */
const marking = computed(() => !!lastVisit.value && !scope.value)

/** A file as it was at the last visit, when that visit saw an earlier head than now. */
function visitedAt(s: Session, file: { path: string }): string | null {
  const head = s.lastVisit?.head
  const now = s.subject && s.subject !== 'failed' ? s.subject.headOid : null
  return head && head !== now ? blobAt(head, file.path) : null
}

/**
 * The file's new side as the last visit saw it: its text, null when it wasn't there. 'loading' while it's read, and
 * undefined when there are no marks or it can't be told.
 */
function visitOf(file: PullFile): { text: string | null } | 'loading' | undefined {
  const s = session.value
  if (!s || !marking.value) return undefined
  const at = visitedAt(s, file)
  const same = at ? sameAsVisited(s, file) : false
  if (same === 'loading') return 'loading'
  // The same head as now, or the same change under a push that rewrote the pull request: whatever the file says now
  // was seen.
  const then = at && !same ? s.texts.get(at) : file.newAt ? contentOf(file.newAt) : { missing: true as const }
  if (!then) return 'loading'
  if ('missing' in then) return { text: null }
  return 'text' in then ? { text: then.text } : undefined
}

/**
 * Whether a file's change is the one the last visit saw, by its patch, if a push rewrote the pull request since, as a
 * rebase does. 'loading' while the patches that visit saw are read.
 */
function sameAsVisited(s: Session, file: PullFile): boolean | 'loading' {
  const all = s.changes.get(ALL)
  if (!file.patchId || !all || all === 'failed' || !rewrittenSince(s.lastVisit, all, file.at)) return false
  const then = s.visitPatches
  if (!then) return 'loading'
  return then !== 'failed' && then.get(file.path) === file.patchId
}

/**
 * Changed since the last visit: the file is new since, gone since, or its text differs from then, unless a push that
 * rewrote the pull request since, as a rebase does, left its change as it was.
 */
export function freshFile(file: PullFile): boolean {
  const visit = visitOf(file)
  if (!visit || visit === 'loading') return false
  const now = file.newAt ? contentOf(file.newAt) : { text: null }
  return !!now && 'text' in now && now.text !== visit.text
}

/** When something counts as new since the last visit. */
export const markTime = computed(() => lastVisit.value?.at ?? null)
export const isFresh = (time: string) => markTime.value !== null && Date.parse(time) > markTime.value

/**
 * The commits after the last visit's head: all of them when that head isn't listed, as after a force push, or where it
 * is among a very long pull request's oldest, left out.
 */
const freshCommits = computed(() => {
  const read = subject.value
  const head = lastVisit.value?.head
  if (!read || !head) return new Set<string>()
  const at = read.commits.findIndex((commit) => commit.oid === head)
  return new Set(read.commits.slice(at + 1).map((commit) => commit.oid))
})
export const freshCommit = (commit: Commit) => freshCommits.value.has(commit.oid)
/** Where the new commits start, when some came since the last visit and not all of them. */
export const firstFreshCommit = computed(() => {
  const count = freshCommits.value.size
  const total = subject.value?.commits.length ?? 0
  return count && count < total ? total - count : null
})

/** What's new since the last visit: commits, comments (replies in threads too), and files. Null on a first visit. */
export const freshCounts = computed(() => {
  if (!subject.value || markTime.value === null) return null
  const talk = shownEntries.value.filter((entry) => isPost(entry) && isFresh(entry.at))
  const replies = shownThreads.value
    .flatMap((thread) => thread.comments.slice(1))
    .filter((comment) => isFresh(comment.createdAt))
  return {
    commits: freshCommits.value.size,
    comments: talk.length + replies.length,
    files: countedOf(allFiles.value).filter(freshFile).length,
  }
})

// --- Viewed ---------------------------------------------------------------------------------------------------------

const seenNow = computed(() => (session.value ? seenAll[session.value.key] : undefined))

/** A file's version at a `commit:path`, NO_FILE for a side it doesn't have, or undefined while it isn't known. */
const versionAt = (s: Session, at: string | null) => (at === null ? NO_FILE : s.versions.get(at))
/** A file's version as a diff leaves it. */
const lastVersion = (file: FileChange) => (file.status === 'removed' ? NO_FILE : file.blob)

/**
 * The pull request's own files, by path, and by the path a renamed one came from: all the changes start them. A file
 * still at the path another came from, as a copy's source is, keeps it.
 */
const wholeFiles = computed(() => {
  const byPath = new Map<string, PullFile>()
  for (const file of allFiles.value) if (file.oldPath) byPath.set(file.oldPath, file)
  for (const file of allFiles.value) byPath.set(file.path, file)
  return byPath
})

/**
 * A file's change in a run's diff, from its first version to its last, or in all the changes (null), from BASE. Null
 * while a run's first version isn't known.
 */
function changeOf(s: Session, file: PullFile, run: Scope | null) {
  const from = run ? versionAt(s, file.oldAt) : BASE
  return from === undefined ? null : { from, to: lastVersion(file) }
}

/** A file's version at the pull request's base, once known. */
function baseVersion(s: Session, file: PullFile) {
  const whole = wholeFiles.value.get(file.path)
  return whole && versionAt(s, whole.oldAt)
}

const viewedOnGitHub = computed(() => new Map(pull.value?.files.map((file) => [file.path, file.viewedOnGitHub])))

/** GitHub's own tick on a file, which is on all the changes: VIEWED, DISMISSED once a change took it off, or none. */
function gitHubOf(file: PullFile) {
  const whole = wholeFiles.value.get(file.path)
  return whole && { state: viewedOnGitHub.value.get(whole.path), head: lastVersion(whole) }
}

// A file's ticks by path. Only a list is ticks: the record's object has names of its own, like `constructor`.
function ticksAt(record: Record<string, string[]> | undefined, path: string | null | undefined): string[] {
  const ticks = record && path ? record[path] : undefined
  return Array.isArray(ticks) ? ticks : []
}

/** A file's own ticks, under its path in a diff. */
const ownOf = (file: PullFile): FileTicks => ticksIn(session.value?.key ?? '', file.path)

/** A file's ticks under its names before or after a rename. */
function renamedTicks(file: PullFile): string[] {
  const whole = wholeFiles.value.get(file.path)
  const key = session.value?.key ?? ''
  return ticksUnder(file.path, [file.oldPath, whole?.path, whole?.oldPath], (name) => ticksIn(key, name))
}

/** The ticks a file reads by besides its own: under its other names, and GitHub's own. */
function othersOf(file: PullFile): string[] {
  const onGitHub = gitHubOf(file)
  return otherTicks(renamedTicks(file), onGitHub?.state, onGitHub?.head ?? '')
}

/** How a file's change in a run's diff, or all the changes' (null), reads, or undefined while that can't be told. */
function readingOf(file: PullFile, run: Scope | null): Reading | undefined {
  const s = session.value
  const change = s && changeOf(s, file, run)
  if (!s || !change) return undefined
  return readTicked(ownOf(file), renamedTicks(file), gitHubOf(file), change, baseVersion(s, file))
}

const readings = computed(() => new Map(listedFiles.value.map((file) => [file.path, readingOf(file, scope.value)])))

/** How a file of the diff shown reads: viewed, viewed but changed since (so no longer ticked), or not. */
export const viewedState = (file: PullFile): Reading => readings.value.get(file.path) ?? null
/** Whether files of the diff shown all take a tick: once their first versions are known, in a run of commits. */
export const canTick = (found: PullFile[]) => found.every((file) => readings.value.get(file.path) !== undefined)

/** Ticks files of the diff shown viewed, or unticks them. */
export function setViewed(picked: PullFile[], on: boolean) {
  const s = session.value
  if (s) tickIn(s, scope.value, picked, on)
}

/** Unticks files of the diff shown when they're all viewed, and ticks them otherwise. */
export const toggleViewed = (picked: PullFile[]) => setViewed(picked, !allViewed(picked))

/** Ticks files of a run's diff, or all the changes' (null), viewed, or unticks them. */
function tickIn(s: Session, run: Scope | null, picked: PullFile[], on: boolean) {
  const seen = seenAll[s.key]
  if (!seen) return
  for (const file of picked) {
    const change = changeOf(s, file, run)
    if (!change) continue
    const next = tickFile(ownOf(file), othersOf(file), change, baseVersion(s, file), on)
    keep(seen.ticked, file.path, next.ticked)
    keep(seen.unticked, file.path, next.unticked)
    // A change unticked can't come back with a push: the change last read whole goes, even before all the changes are
    // read. While the file still reads viewed by the reader's own ticks, it's kept again (see patchesToKeep).
    if (on) continue
    const path = wholeFiles.value.get(file.path)?.path ?? file.path
    keep(seen.ticked, path, withPatch(ticksIn(s.key, path), null).ticked)
  }
}

/**
 * The changes to keep as last read whole, by path, for a push that rewrites the pull request without changing them
 * (see carriedTicks): each file's change in all the changes that the reader's own ticks read viewed, however they add
 * up, on all the changes or commit by commit (once its version at the base is known), before patches were kept too.
 * GitHub's tick doesn't count: unticked there, a push would bring the file back viewed.
 */
const patchesToKeep = computed(() => {
  const s = session.value
  if (!s) return []
  return allFiles.value.flatMap((file) => {
    const own = ownOf(file)
    const change = { patch: file.patchId, base: file.base, to: lastVersion(file) }
    if (change.patch === null || !own.ticked.length || keepsPatch(own, change)) return []
    const read = readTicked(own, renamedTicks(file), undefined, { from: BASE, to: change.to }, baseVersion(s, file))
    return read === 'viewed' ? [{ path: file.path, change }] : []
  })
})
watch(patchesToKeep, (found) => {
  const s = session.value
  const seen = s && seenAll[s.key]
  if (seen)
    for (const { path, change } of found) keep(seen.ticked, path, withPatch(ticksIn(s.key, path), change).ticked)
})

/** How a commit's tick shows: as the reader asked while its tick is on its way, and viewed or not after. */
export const commitTicked = (oid: string) => session.value?.ticking.get(oid) ?? viewedWhole.value.commits.has(oid)
/** Whether a commit's tick from the commits list is on its way. */
export const commitBusy = (oid: string) => !!session.value?.ticking.has(oid)
/** Whether a commit takes a tick from the commits list: not one with no parent, nor one GitHub listed only some files of. */
export function commitTickable(oid: string) {
  const run = commitRuns.value.get(oid)
  return !!run && !cappedOf(run)
}

/**
 * Ticks a commit from the commits list as its tick showed when clicked: marks its files viewed, or unmarks them if it
 * showed the commit viewed whole. It first reads, ahead of the page's other reads, what the commit changed and its
 * files' first versions; meanwhile its tick shows as the reader asked. `apply` makes the change, as the diff wants it
 * made. False when GitHub couldn't give all that, and nothing changed: a tick on only some of its files would read as
 * done.
 */
export async function commitTick(oid: string, apply = (change: () => void): unknown => change()): Promise<boolean> {
  const s = session.value
  const run = commitRuns.value.get(oid)
  if (!s || !run || s.ticking.has(oid)) return true
  // Until what the commit changed is read, it isn't viewed whole, though its files may be viewed in all the changes:
  // the reader asked to mark it, whatever the read finds.
  const on = !viewedWhole.value.commits.has(oid)
  s.ticking.set(oid, on)
  try {
    const gh = s.gh.first()
    const found = await runChanges(s, run, gh)
    if (session.value !== s) return true
    if (!found || found.capped) return false
    recordRangeVersions(s, found, run.head)
    const wanted = firstsOf(s, found, run.head)
    const versions = await readFirsts(s, wanted, gh)
    if (session.value !== s) return true
    if (wanted.some((at) => !versions.has(at))) return false
    await apply(() => {
      const changed = filesOf(run)
      if (session.value === s && Array.isArray(changed)) tickIn(s, run, changed, on)
    })
    return true
  } finally {
    s.ticking.delete(oid)
  }
}

// A file without ticks leaves no trace.
function keep(record: Record<string, string[]>, path: string, ticks: readonly string[]) {
  if (ticks.length) record[path] = [...ticks]
  else delete record[path]
}

/** Whether files all read viewed by `read`. None isn't viewed. */
const allOf = (found: PullFile[], read: (file: PullFile) => Reading | undefined) =>
  found.length > 0 && found.every((file) => read(file) === 'viewed')

/** Whether files of the diff shown all read viewed, as a folder's, leaving generated ones out as the count does. */
export const allViewed = (found: PullFile[]) => allOf(ticksCount(found), viewedState)
/** How a Viewed toggle for files of the diff shown reads: all viewed, some of them ('mixed'), or none. */
export const viewedPressed = (found: PullFile[]): boolean | 'mixed' =>
  allViewed(found) || (ticksCount(found).some((file) => viewedState(file) === 'viewed') && 'mixed')

/**
 * How many of the pull request's files read viewed in all its changes, of how many, leaving generated ones out, as a
 * stack counts each of its layers: still being read, or null where they couldn't be, or GitHub didn't list them all.
 */
export const viewedOfAll = computed(() => {
  const found = wholeRead.value
  if (!found) return 'reading'
  if (found === 'failed' || cappedOf(null)) return null
  const counted = ticksCount(found)
  return { n: counted.filter((file) => readingOf(file, null) === 'viewed').length, of: counted.length }
})

/**
 * The paths of the pull request's files that only their texts mark as generated, at its head: a stack counts this
 * layer by them once another layer opens, as it can't read every text.
 */
export const generatedByText = computed(() => {
  const head = subject.value?.headOid
  const found = wholeRead.value
  if (!head || !Array.isArray(found)) return null
  const paths = found.filter((file) => file.generated && !generatedBy.value(file.path))
  return { head, paths: new Set(paths.map((file) => file.path)) }
})

/** A file's own ticks in a pull request the reader saw, by the pull request's key: as a stack counts its other layers. */
export function ticksIn(key: string, path: string): FileTicks {
  const seen = seenAll[key]
  return { ticked: ticksAt(seen?.ticked, path), unticked: ticksAt(seen?.unticked, path) }
}

/** How many of the files shown are viewed, of how many, once there are some. */
export const viewed = computed(() => {
  const counted = countedOf(shownFiles.value)
  return counted.length
    ? { n: counted.filter((file) => viewedState(file) === 'viewed').length, of: counted.length }
    : null
})

/** Whether a run's diff, or all the changes', reads viewed whole: every file it shows, and none GitHub left out. */
function viewedThrough(run: Scope | null) {
  const found = filesOf(run)
  return Array.isArray(found) && !cappedOf(run) && allOf(ticksCount(found), (file) => readingOf(file, run))
}

/** Whether all the changes are viewed, and the commits viewed whole, of those whose changes are read. */
export const viewedWhole = computed(() => {
  const done = [...commitRuns.value].flatMap(([oid, run]) => (run && viewedThrough(run) ? [oid] : []))
  return { all: viewedThrough(null), commits: new Set(done) }
})

/** One file at a time, or all in one scroll: this pull request's choice, or the setting. */
export const fileMode = computed<FileMode>(() => seenNow.value?.files ?? settings.files)
export function setFileMode(mode: FileMode) {
  if (seenNow.value) seenNow.value.files = mode
}

// --- The conversation and its threads -------------------------------------------------------------------------------

/** The conversation, without the bots' posts Settings hide. */
export const shownEntries = computed(() =>
  (pull.value?.entries ?? []).filter((entry) => !isPost(entry) || postShown(entry.post.author)),
)
/** The review threads, without the bots' ones Settings hide. */
const shownThreads = computed(() =>
  (pull.value?.threads ?? []).filter((thread) => postShown(thread.comments[0]?.author)),
)

// A thread's line is a line of the file as the pull request leaves it. In a run of commits, threads show on the files
// those commits leave as they are now, on the new side; elsewhere their lines would point at other code.
export const threadsByPath = computed(() => {
  const map = new Map<string, ReviewThread[]>()
  const now = scope.value ? new Map(allFiles.value.map((file) => [file.path, file.blob])) : null
  const shown = now && new Map(listedFiles.value.map((file) => [file.path, file.blob]))
  for (const thread of shownThreads.value) {
    if (shown && (thread.side !== 'new' || !shown.has(thread.path) || shown.get(thread.path) !== now.get(thread.path)))
      continue
    map.set(thread.path, [...(map.get(thread.path) ?? []), thread])
  }
  return map
})

/** Makes a thread's file one the diff shows: all the changes when the commits shown hide it. */
export function showThreadsFile(thread: ReviewThread) {
  if (scope.value && !threadsByPath.value.get(thread.path)?.includes(thread)) showAllChanges()
  revealFile(thread.path)
}

// --- Keeping up with the list ---------------------------------------------------------------------------------------

/** A field of the list's copy as a value to compare: null for one the copy doesn't know. */
type Said = string | null

/**
 * What the page says of a pull request the list has a copy of: the open one, or another layer of its stack, said with
 * the open one's stack.
 */
type OnPage = Pick<Pull, 'id' | 'updatedAt' | 'checks' | 'merge' | 'stack'>

/** What the page says of the pull requests it shows: the open one, then the other layers of its stack. */
const onPageOf = (shown: Pull): OnPage[] => [
  shown,
  ...(shown.stack?.layers ?? [])
    .filter((layer) => layer.id !== shown.id)
    .map((layer) => ({ ...layer, stack: shown.stack })),
]

/**
 * What the list's copy of a pull request says that the page reads too, besides when it last changed: each as the list
 * and the page put it. `known`: the list differs only on what it knows, as whether a pull request conflicts.
 */
const LISTED = {
  checks: { onList: (item: Item): Said => item.checks, onPage: (shown: OnPage): Said => shown.checks, known: false },
  merge: { onList: (item: Item): Said => item.merge, onPage: (shown: OnPage): Said => shown.merge, known: true },
  // A stack is its number and size. A copy kept from before Zimam read stacks says nothing of them.
  stack: {
    onList: ({ stack }: Item): Said => (stack ? `${stack.number} ${stack.size}` : null),
    onPage: ({ stack }: OnPage): Said => (stack ? `${stack.number} ${stack.size}` : null),
    known: true,
  },
}
type Field = keyof typeof LISTED
const FIELDS = Object.keys(LISTED) as Field[]

/** Whether the list and the page differ on a field. */
const differs = (field: Field, onList: Said | undefined, onPage: Said) =>
  (!LISTED[field].known || onList !== null) && onList !== onPage

/** What the list's copy of a pull request says. */
type ListStatus = Partial<Record<Field, Said>>
const statusOf = (item: Item): ListStatus =>
  Object.fromEntries(FIELDS.map((field) => [field, LISTED[field].onList(item)]))

/** What the list's copies of pull requests say, by their ids. */
type Listed = Record<string, ListStatus>
const listedOf = (copies: Item[]): Listed => Object.fromEntries(copies.map((item) => [item.id, statusOf(item)]))

/** Where the list's copy of a pull request and the page differ, by field. */
const differences = (item: Item, shown: OnPage) =>
  Object.fromEntries(
    FIELDS.map((field) => [field, differs(field, LISTED[field].onList(item), LISTED[field].onPage(shown))]),
  ) as Record<Field, boolean>

/**
 * What the next copies' news counts from after the page was read again: what the list's copies had as the read
 * started, `started`, but what they counted from before, `before`, where the page came back without the list's news
 * then, as when GitHub's pull request lags behind its list. That news stays news, for the next syncs to read it again:
 * without a copy to count from before, as for a page read before the list had one, the news is what syncs bring after
 * the read. The page can't tell that from a list behind it then, so a copy behind the page reads it a few times too.
 */
function listedAfter(started: Listed, before: Listed, page: Pull): Listed {
  const after: Listed = {}
  for (const shown of onPageOf(page)) {
    const from = started[shown.id]
    if (!from) continue
    const kept = { ...from }
    for (const field of FIELDS) {
      if (!(field in from) || !differs(field, from[field], LISTED[field].onPage(shown))) continue
      const earlier = before[shown.id]
      if (earlier && field in earlier) kept[field] = earlier[field]
      else delete kept[field]
    }
    after[shown.id] = kept
  }
  return after
}

/** The list's copy of the pull request a ref names, before the page says its id. */
function listCopy(ref: IssueRef): Item | undefined {
  for (const item of items.value.values()) if (item.kind === 'pr' && sameRef(itemRef(item), ref)) return item
  return undefined
}

/** The list's copies of the pull requests the page shows, each with what the page says of it. */
const copies = computed(() =>
  (pull.value ? onPageOf(pull.value) : []).flatMap((page) => {
    const item = items.value.get(page.id)
    return item ? [{ item, page }] : []
  }),
)

/**
 * The list's copies of the pull requests the page shows that say it's behind, as after a new comment, a push, or
 * checks that finished, on the open pull request or another layer of its stack: null when none does, or when there's
 * no page yet. The checks and conflicts the list reads now and then can be older than the page's, so only those that
 * changed in the list since the page's read started count, or, without a copy then, those a sync since brought.
 */
const behindBy = computed(() => {
  const s = session.value
  const read = pull.value
  if (!s || !read) return null
  const behind = copies.value.filter(({ item, page }) => {
    const differ = differences(item, page)
    const known = s.listed[item.id] ?? {}
    const onList = statusOf(item)
    const news = (field: Field) =>
      differ[field] && (field in known ? onList[field] !== known[field] : (status.value.syncedAt ?? 0) > s.readAt)
    return item.updatedAt > page.updatedAt || (item.state === 'open' && FIELDS.some(news))
  })
  if (!behind.length) return null
  // Every copy says what the page is behind, not only those behind now: one without a copy to count from is behind
  // only after a sync, and a key that came and went with it would never run out of reads.
  const said = copies.value.flatMap(({ item }) => [
    item.id,
    item.updatedAt,
    ...FIELDS.map((field) => LISTED[field].onList(item)),
  ])
  return [read.id, ...said].join(' ')
})

// Where a copy agrees with the page, as one that caught up with it, is what the next copies' news count from.
watch(copies, (found) => {
  const s = session.value
  if (!s) return
  const known = { ...s.listed }
  for (const { item, page } of found) {
    const differ = differences(item, page)
    const onList = statusOf(item)
    known[item.id] = {
      ...known[item.id],
      ...Object.fromEntries(FIELDS.filter((field) => !differ[field]).map((field) => [field, onList[field]])),
    }
  }
  if (JSON.stringify(known) !== JSON.stringify(s.listed)) s.listed = known
})

// How many times the page is read for one copy of the list's, a sync apart, when each read leaves it behind.
const READS = 3

/**
 * Whether the list's copies of the pull requests the page shows and the page agree: with no copy newer than the page,
 * and on checks, conflicts and the stack, where the copy is open. A closed or merged one isn't read again, so what it
 * says of those can stay behind for good. They agree while the page is missing.
 */
const agree = computed(() =>
  copies.value.every(
    ({ item, page }) =>
      item.updatedAt <= page.updatedAt &&
      (item.state !== 'open' || !FIELDS.some((field) => differences(item, page)[field])),
  ),
)

// Once they agree, whichever caught up, as the list after the page's last read, the same news counts again, as checks
// that run again.
watch(agree, (agreed) => {
  if (agreed && session.value) session.value.readFor = null
})

/** Reads the open pull request again when the list says it's behind, once its tab is in sight. */
function catchUp() {
  const s = session.value
  if (!s) return
  const behind = behindBy.value
  // A copy that only stops counting as news, as one read since the last sync without a copy to count from, keeps the
  // reads it had, until the page and the list agree. When a previous background refresh failed (e.g. offline), retry
  // once after the next successful sync so the warning bar clears on its own.
  if (!behind) {
    const syncedAt = status.value.syncedAt
    if (s.refreshFailed && inSight() && syncedAt && s.retrySyncedAt !== syncedAt) {
      s.retrySyncedAt = syncedAt
      void refreshPull()
    }
    return
  }
  const last = s.readFor?.copy === behind ? s.readFor : null
  const syncedAt = status.value.syncedAt
  if ((last && (last.syncedAt === syncedAt || last.reads >= READS)) || !inSight()) return
  const reading = { copy: behind, syncedAt, reads: (last?.reads ?? 0) + 1 }
  s.readFor = reading
  void refreshPull().then((done) => {
    if (!done && s.readFor === reading) s.readFor = { ...reading, reads: reading.reads - 1 }
  })
}

// Every sync reads the list's copy again: whichever comes first, the page or the copy, they're compared once both are
// here, and again after each sync while the page is behind it.
watch([behindBy, () => status.value.syncedAt], catchUp)
globalThis.document?.addEventListener('visibilitychange', catchUp)

// Two branches compared have no list to say they moved: once read, they're read again as their tab comes back in
// sight, at most once a minute: back sooner, when that minute is up, if their tab is still in sight. Back from GitHub's
// form for their pull request, they're read at once. What couldn't be read waits for Retry.
const AGAIN_AFTER = 60_000
let readLater: ReturnType<typeof setTimeout> | undefined
globalThis.document?.addEventListener('visibilitychange', () => {
  clearTimeout(readLater)
  const s = session.value
  const shown = comparison.value
  if (!s || !shown || !inSight()) return
  const wait = s.pullForm && !shown.pull ? 0 : s.readAt + AGAIN_AFTER - Date.now()
  if (wait <= 0) {
    void refreshPull()
    return
  }
  const readAt = s.readAt
  readLater = setTimeout(() => {
    if (session.value === s && s.readAt === readAt && inSight()) void refreshPull()
  }, wait)
})

/** Notes that the reader went to GitHub's form for the compared branches' pull request. */
export function openedPullForm() {
  if (session.value) session.value.pullForm = true
}

// Opens the pull request or the comparison the address names, once a workspace can read it.
watch(
  [openSubjectKey, client],
  () => {
    const ref = openSubject.value
    if (ref && client.value) void open(ref, client.value)
    else {
      releaseSessionMedia(session.value)
      session.value = null
    }
  },
  { immediate: true },
)
