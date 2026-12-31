// The stack the open pull request is in: its layers, how much of each the reader viewed, and moving between them.
import { computed, ref, shallowReactive, watch } from 'vue'

import { blobAt, readFiles, readTexts, readVersions } from '@/lib/changes'
import type { GitHub } from '@/lib/github'
import { readFileSummaries, type ChangedFileSummary } from '@/lib/pull'
import { sameRef, subjectKey, type IssueRef, type Place } from '@/lib/refs'
import { baseLayer, isOpen, type Layer } from '@/lib/stack'
import { BASE, readTicked, ticksUnder, type Reading } from '@/lib/ticks'
import { isImmutableOid, warmOf } from '@/lib/warm'

import { client } from './data'
import {
  earlierCommits,
  generatedByText,
  pageStack,
  pull,
  scope,
  showCommits,
  subject,
  ticksIn,
  viewedOfAll,
} from './pull'
import { generatedIn } from './rules'
import { openPull, placeLink, pullPart, showPlace } from './view'

/**
 * The open pull request's stack, as its page read it: the page reads itself again when the list hears news of any of
 * its layers, as one merged or with checks that failed since. While another of its layers opens, it's the stack as the
 * layer before read it, so the Stack part stays as it is.
 */
export const openStack = pageStack

/** The open pull request, as its stack lists it, from the moment it opens. */
export const openLayer = computed(() => {
  const open = openPull.value
  return (open && openStack.value?.layers.find((layer) => sameRef(layer.ref, open))) ?? null
})

/** The layer the open one goes into, while that one isn't merged. */
export const layerBelow = computed(() =>
  openStack.value && openLayer.value ? baseLayer(openStack.value, openLayer.value) : null,
)

// A layer's page, on the part that's open.
const layerPlace = (layer: Layer): Place => ({ page: 'pull', ref: layer.ref, part: pullPart.value, run: null })

/** A layer's address, for a link to it. */
export const layerLink = (layer: Layer) => placeLink(layerPlace(layer))

/** Opens another layer of the stack, on the part that's open. */
export function showLayer(layer: Layer) {
  if (layer !== openLayer.value) showPlace(layerPlace(layer))
}

/** Opens the layer below the open one, or above it: false at either end. */
export function stepLayer(by: -1 | 1): boolean {
  const next = layerBeside(by)
  if (next) showLayer(next)
  return !!next
}

/** The layer below the open one, or above it: null at either end, or outside a stack. */
function layerBeside(by: -1 | 1): Layer | null {
  const at = openLayer.value
  return (at && openStack.value?.layers.find((layer) => layer.position === at.position + by)) ?? null
}

// --- Stepping through the commits ---------------------------------------------------------------------------------
// `[` and `]` show the commit before or after those shown: from all the changes, `]` shows the first. In a stack, past
// a layer's first or last, they open the layer below at its last commit or the layer above at its first, so the
// commits read on down the stack. A very long layer whose oldest commits are left out stops `[` at the first listed,
// and `]` from the layer below opens it on all its changes: the layer below isn't next to its first listed.

/** Where `[` or `]` goes: one of the open page's commits, by its place, or a layer beside it. */
type CommitStep = { commit: number } | { layer: Layer }

function stepTo(at: number, by: -1 | 1): CommitStep | null {
  if (at >= 0 && at < (subject.value?.commits.length ?? 0)) return { commit: at }
  if (by === -1 && earlierCommits.value) return null
  const layer = layerBeside(by)
  return layer && { layer }
}

/** Where `[` and `]` go from the commits shown: null at either end. */
export const commitSteps = computed<{ previous: CommitStep | null; next: CommitStep | null }>(() => {
  const shown = scope.value
  if (!shown) return { previous: null, next: subject.value?.commits.length ? { commit: 0 } : null }
  return { previous: stepTo(shown.from - 1, -1), next: stepTo(shown.to + 1, 1) }
})

// The layer a step past another's commits opened, and the end of its commits it shows once its page reads them.
// Opening anything else first drops it.
let steppedInto: { ref: IssueRef; at: 'first' | 'last' } | null = null
watch(openPull, (open) => {
  if (steppedInto && !(open && sameRef(open, steppedInto.ref))) steppedInto = null
})
watch(pull, (read) => {
  if (!read || !steppedInto || !sameRef(read.ref, steppedInto.ref)) return
  if (steppedInto.at === 'last') showCommits(read.commits.length - 1)
  else if (!earlierCommits.value) showCommits(0)
  steppedInto = null
})

/** Shows the commit before or after those shown, or opens the layer beside at its nearest commit. */
export function stepCommits(by: -1 | 1) {
  const step = by === 1 ? commitSteps.value.next : commitSteps.value.previous
  if (!step) return
  if ('commit' in step) return showCommits(step.commit)
  steppedInto = { ref: step.layer.ref, at: by === 1 ? 'first' : 'last' }
  showLayer(step.layer)
}

// --- How much of each layer the reader viewed ----------------------------------------------------------------------
// The open layer counts as its files part does. The others are read lightly, once the stack is on screen: their files
// with GitHub's ticks, and their .gitattributes for which are generated. Where the reader ticked files in Zimam, those
// files' versions at both ends are read too, as the ticks hold versions. A layer with renamed files is listed once
// more, as its page lists it, for the names they came from: ticked commit by commit, a file is ticked under the name
// each commit has it by, and the base has it by its old name. A file only its text marks as generated counts until its
// layer opens, which reads the texts, and the stack remembers it from then on. GitHub's ticks are read again as the
// reader asks for GitHub's news, and a layer's own page, read after, brings them as they are now. What a layer showed
// stays while it's read anew, as when it opens, or leaves its page for another layer's.

/** How many of a layer's files read viewed in all its changes, of how many, leaving generated ones out. */
interface Progress {
  n: number
  of: number
}

/**
 * A layer's files with GitHub's ticks, whether GitHub listed them all, its .gitattributes, and where its renamed files
 * came from, by their paths.
 */
interface LayerFiles {
  files: ChangedFileSummary[]
  whole: boolean
  attributes: string | null
  oldPaths: ReadonlyMap<string, string>
}

// A layer's files by its two ends: a push to it, or to the branch it goes into, lists them again.
const filesKey = (layer: Pick<Layer, 'id' | 'baseOid' | 'headOid'>) => `${layer.id} ${layer.baseOid} ${layer.headOid}`
const layerFiles = shallowReactive(new Map<string, LayerFiles | 'failed'>())
const filesAsked = new Set<string>()
// The last read asked for of each layer's files, until its own page brings them: an answer to any other is old.
const filesReads = new Map<string, object>()
// Files' versions by `commit:path`, null where GitHub couldn't give one: what a commit holds never changes.
const versions = shallowReactive(new Map<string, string | null>())
const versionsAsked = new Set<string>()
// What each layer last showed, by its two ends.
const lastShown = new Map<string, Progress | null>()
// The files only their texts mark as generated, by the head of the layer they're in, once it opened.
const generatedAt = shallowReactive(new Map<string, ReadonlySet<string>>())
interface StoredLayerFiles {
  files: ChangedFileSummary[]
  whole: boolean
  attributes: string | null
  oldPaths: [string, string][]
}

function saveLayerFiles(gh: GitHub, key: string, read: LayerFiles, expectedGen?: number) {
  void warmOf(gh)?.set(
    'view',
    `stackLayer:${key}`,
    {
      files: read.files,
      whole: read.whole,
      attributes: read.attributes,
      oldPaths: [...read.oldPaths],
    } satisfies StoredLayerFiles,
    undefined,
    expectedGen,
  )
}

// A layer opened again starts with none of its texts read: at one head, what they mark only grows.
watch(generatedByText, (found) => {
  if (!found) return
  const merged = new Set([...(generatedAt.get(found.head) ?? []), ...found.paths])
  generatedAt.set(found.head, merged)
  const repo = pull.value?.ref.repo
  const gh = client.value
  if (repo && gh && isImmutableOid(found.head) && merged.size)
    void warmOf(gh)?.set('git', `gen:${repo.toLowerCase()}:${found.head}`, [...merged])
})

// A layer's own page brings its GitHub ticks as they are now, newer than any read of them still on its way, whose
// answer is dropped. Without a read to bring them into, the layer is read again as another layer's stack shows it.
watch(pull, (shown) => {
  if (!shown) return
  const key = filesKey(shown)
  const read = layerFiles.get(key)
  filesReads.delete(key)
  if (read && read !== 'failed') {
    const updated = { ...read, files: shown.files }
    layerFiles.set(key, updated)
    if (client.value) saveLayerFiles(client.value, key, updated)
  } else filesAsked.delete(key)
})

// What one token sees, GitHub's ticks above all, isn't another's. Clear derived layer caches on client switch or
// cross-tab workspace reset too.
let stopClearWatch: (() => void) | null = null
function resetStackState() {
  lastShown.clear()
  layerFiles.clear()
  filesAsked.clear()
  filesReads.clear()
  versions.clear()
  versionsAsked.clear()
  generatedAt.clear()
}
watch(
  client,
  (gh) => {
    stopClearWatch?.()
    stopClearWatch = null
    resetStackState()
    if (gh) stopClearWatch = warmOf(gh)?.onClear(resetStackState) ?? null
  },
  { immediate: true },
)

/** Whether the stack is on screen, as its part says: only then are its other layers read. */
export const stackOnScreen = ref(false)
const readOnScreen = () => stackOnScreen.value && readLayers()

// The other layers' files are read once the stack is on screen, what failed again each time it comes on screen, and
// layers new to it as they come.
watch(stackOnScreen, (now) => now && readFailedAgain())
watch(openStack, readOnScreen)

/** Reads the files of the stack's other open layers, those not read yet, while the stack is on screen. */
function readLayers() {
  const gh = client.value
  const open = openLayer.value
  const layers = (openStack.value?.layers ?? []).filter(
    (layer) => layer !== open && isOpen(layer) && !filesAsked.has(filesKey(layer)),
  )
  if (!gh || !layers.length) return
  for (const layer of layers) filesAsked.add(filesKey(layer))
  const warm = warmOf(gh)
  if (warm) void hydrateLayers(gh, layers)
  void readFilesOf(gh, layers)
}

/** Shows persisted stack progress at once on reload while `readFilesOf` revalidates GitHub's viewed ticks. */
async function hydrateLayers(gh: GitHub, layers: Layer[]) {
  const warm = warmOf(gh)
  if (!warm || !layers.length) return
  const warmGen = warm.generation()
  const repo = layers[0].ref.repo.toLowerCase()
  const [storedLayers, storedGen] = await Promise.all([
    warm.getMany<StoredLayerFiles>(
      'view',
      layers.map((layer) => `stackLayer:${filesKey(layer)}`),
    ),
    warm.getMany<string[]>(
      'git',
      layers.filter((layer) => isImmutableOid(layer.headOid)).map((layer) => `gen:${repo}:${layer.headOid}`),
    ),
  ])
  if (client.value !== gh || warm.generation() !== warmGen) return
  for (const layer of layers) {
    const gen = storedGen.get(`gen:${repo}:${layer.headOid}`)
    if (gen?.length) generatedAt.set(layer.headOid, new Set([...(generatedAt.get(layer.headOid) ?? []), ...gen]))
    const key = filesKey(layer)
    if (layerFiles.has(key)) continue
    const stored = storedLayers.get(`stackLayer:${key}`)
    if (stored)
      layerFiles.set(key, {
        files: stored.files,
        whole: stored.whole,
        attributes: stored.attributes,
        oldPaths: new Map(stored.oldPaths),
      })
  }
}

/**
 * Reads the other layers' files again, with GitHub's ticks, and the versions GitHub couldn't give, as the reader asks
 * for GitHub's news: once the page's own read, `page`, is back, with the heads it brings, while the stack is on screen,
 * or once it comes on screen. What they showed stays until the answers come.
 */
export function readLayersAgain(page: Promise<unknown>) {
  filesAsked.clear()
  for (const [at, version] of versions) if (version === null) versionsAsked.delete(at)
  void page.then(readOnScreen, readOnScreen)
}

/**
 * Asks again for what GitHub failed to give, as the stack comes on screen: layers' files and files' versions. What
 * failed shows as it did until a new answer comes.
 */
function readFailedAgain() {
  for (const [key, read] of layerFiles) if (read === 'failed') filesAsked.delete(key)
  for (const [at, version] of versions) if (version === null) versionsAsked.delete(at)
  readLayers()
  if (client.value) void readVersionsOf(client.value, versionsWanted.value)
}

async function readFilesOf(gh: GitHub, layers: Layer[]) {
  const warm = warmOf(gh)
  const gen = warm?.generation()
  const repo = layers[0].ref.repo
  // A .gitattributes GitHub couldn't give fails its layer's read: without it, generated files would count.
  const attributes = readTexts(
    gh,
    repo,
    layers.map((layer) => blobAt(layer.headOid, '.gitattributes')),
  ).then((found) =>
    found.map(({ content }) => ('text' in content ? content.text : 'failed' in content ? undefined : null)),
  )
  await Promise.all(
    layers.map(async (layer, index) => {
      const key = filesKey(layer)
      const asked = {}
      filesReads.set(key, asked)
      // A read asked for since, another workspace's token, or a cross-tab reset makes this answer old.
      const current = () => client.value === gh && filesReads.get(key) === asked && (!warm || warm.generation() === gen)
      let read: LayerFiles | 'failed'
      try {
        const { files, whole } = await readFileSummaries(gh, layer.id, layer.headOid)
        const found = (await attributes)[index]
        if (found === undefined) throw new Error('No .gitattributes')
        if (!current()) return
        // Without where its renamed files came from, ticks on its commits would lead nowhere: they fail its read too.
        const oldPaths =
          whole && files.some((file) => file.renamed) ? await oldPathsIn(gh, layer, files.length) : new Map()
        read = { files, whole, attributes: found, oldPaths }
      } catch {
        read = 'failed'
      }
      if (current()) {
        layerFiles.set(key, read)
        if (read !== 'failed') saveLayerFiles(gh, key, read, gen)
      }
    }),
  )
}

/**
 * Where a layer's renamed files came from, by their paths, as its page lists its files. Read again at the same two ends,
 * as the reader asks for GitHub's news, a layer keeps those it had: they never change.
 */
async function oldPathsIn(gh: GitHub, layer: Layer, changedFiles: number): Promise<ReadonlyMap<string, string>> {
  const known = layerFiles.get(filesKey(layer))
  if (known && known !== 'failed') return known.oldPaths
  const listed = { number: layer.ref.number, changedFiles }
  const { files } = await readFiles(gh, {
    repo: layer.ref.repo,
    baseOid: layer.baseOid,
    headOid: layer.headOid,
    pull: listed,
  })
  return new Map(files.flatMap((file) => (file.oldPath ? [[file.path, file.oldPath]] : [])))
}

/**
 * What a file of another layer reads by in all its changes, as its page reads it: its own ticks, those under the name
 * it came from, and its versions at the layer's base, by that name, and at its head. Null where the reader ticked
 * nothing of it in Zimam: GitHub's tick alone says. Its first version is read at the tip of the layer's base, where the
 * page reads it where the two branches met: the same, but for a push below it that's yet to be restacked.
 */
function ticksOf(layer: Layer, read: LayerFiles, file: ChangedFileSummary) {
  const key = subjectKey(layer.ref)
  const oldPath = read.oldPaths.get(file.path)
  const own = ticksIn(key, file.path)
  const renamed = ticksUnder(file.path, [oldPath], (name) => ticksIn(key, name))
  if (!own.ticked.length && !own.unticked.length && !renamed.length) return null
  return { own, renamed, base: blobAt(layer.baseOid, oldPath ?? file.path), head: blobAt(layer.headOid, file.path) }
}

// The versions the reader's own ticks on the other layers need.
const versionsWanted = computed(() =>
  (openStack.value?.layers ?? []).flatMap((layer) => {
    const read = layerFiles.get(filesKey(layer))
    if (!read || read === 'failed' || layer === openLayer.value) return []
    return read.files.flatMap((file) => {
      const ticks = ticksOf(layer, read, file)
      return ticks ? [ticks.base, ticks.head] : []
    })
  }),
)

watch(versionsWanted, (wanted) => {
  if (client.value) void readVersionsOf(client.value, wanted)
})

/**
 * Reads the versions not asked for yet. One GitHub couldn't give is null until it's asked for again, and a read that
 * failed leaves one a later read found: a commit's version doesn't change.
 */
async function readVersionsOf(gh: GitHub, wanted: string[]) {
  const repo = pull.value?.ref.repo
  const fresh = wanted.filter((at) => !versionsAsked.has(at))
  if (!repo || !fresh.length) return
  for (const at of fresh) versionsAsked.add(at)
  const found = await readVersions(gh, repo, fresh)
  if (client.value === gh) for (const at of fresh) versions.set(at, found.get(at) ?? versions.get(at) ?? null)
}

/**
 * How a file of another layer reads in all its changes, as the open layer's would: by GitHub's tick alone, where the
 * reader ticked nothing of it in Zimam. Undefined while its versions are on their way.
 */
function readingIn(layer: Layer, read: LayerFiles, file: ChangedFileSummary): Reading | undefined {
  const onGitHub = file.viewedOnGitHub
  const byGitHub = onGitHub === 'VIEWED' ? 'viewed' : null
  const ticks = ticksOf(layer, read, file)
  if (!ticks) return byGitHub
  const to = versions.get(ticks.head)
  const base = versions.get(ticks.base)
  if (to === undefined || base === undefined) return undefined
  // Without its last version, GitHub's tick alone says. Without its first, ticks on its commits lead nowhere.
  if (to === null) return byGitHub
  return readTicked(ticks.own, ticks.renamed, { state: onGitHub, head: to }, { from: BASE, to }, base ?? undefined)
}

/**
 * A layer's progress: still being read, or null for a merged or closed one, or one GitHub didn't list whole, as one of
 * more files than the stack reads.
 */
function progressOf(layer: Layer): Progress | 'reading' | null {
  if (!isOpen(layer)) return null
  // The page's own count is its read's: the layer the address names counts so once its page is read.
  if (pull.value && sameRef(layer.ref, pull.value.ref)) return viewedOfAll.value
  const read = layerFiles.get(filesKey(layer))
  if (read === undefined) return 'reading'
  if (read === 'failed' || !read.whole) return null
  const byPath = generatedIn(layer.ref.repo, read.attributes)
  const byText = generatedAt.get(layer.headOid)
  // Generated files don't count, unless the layer has nothing else, as a lockfile's update.
  const counted = read.files.filter((file) => !(byPath(file.path)?.generated ?? byText?.has(file.path)))
  const files = counted.length ? counted : read.files
  let n = 0
  for (const file of files) {
    const reading = readingIn(layer, read, file)
    if (reading === undefined) return 'reading'
    if (reading === 'viewed') n++
  }
  return { n, of: files.length }
}

/** Each layer's progress, by position. */
export const progress = computed(
  () =>
    new Map(
      (openStack.value?.layers ?? []).map((layer) => {
        const key = filesKey(layer)
        const found = progressOf(layer)
        if (found !== 'reading') lastShown.set(key, found)
        return [layer.position, found === 'reading' && lastShown.has(key) ? lastShown.get(key)! : found]
      }),
    ),
)

/** How many files of these layers' open ones are viewed, of how many, once that's known of each of them. */
export function viewedIn(layers: Layer[]): Progress | null {
  let n = 0
  let of = 0
  for (const layer of layers.filter(isOpen)) {
    const found = progress.value.get(layer.position)
    if (!found || found === 'reading') return null
    n += found.n
    of += found.of
  }
  return of ? { n, of } : null
}
