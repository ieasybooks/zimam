// The stack the open pull request is in: its layers, how much of each the reader viewed, and moving between them.
import { computed, ref, shallowReactive, watch } from 'vue'

import { blobAt, readTexts, readVersions } from '@/lib/changes'
import type { GitHub } from '@/lib/github'
import { readFileSummaries, type ChangedFileSummary } from '@/lib/pull'
import { sameRef, subjectKey, type Place } from '@/lib/refs'
import { baseLayer, isOpen, type Layer } from '@/lib/stack'
import { BASE, readTicked, type Reading } from '@/lib/ticks'

import { client } from './data'
import { generatedByText, pageStack, pull, ticksIn, viewedOfAll } from './pull'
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
  const at = openLayer.value
  const next = at && openStack.value?.layers.find((layer) => layer.position === at.position + by)
  if (next) showLayer(next)
  return !!next
}

// --- How much of each layer the reader viewed ----------------------------------------------------------------------
// The open layer counts as its files part does. The others are read lightly, once the stack is on screen: their files
// with GitHub's ticks, and their .gitattributes for which are generated. Where the reader ticked files in Zimam, those
// files' versions at both ends are read too, as the ticks hold versions. A file only its text marks as generated counts
// until its layer opens, which reads the texts, and the stack remembers it from then on. GitHub's ticks are read again
// as the reader asks for GitHub's news, and a layer's own page, read after, brings them as they are now. What a layer
// showed stays while it's read anew, as when it opens, or leaves its page for another layer's.

/** How many of a layer's files read viewed in all its changes, of how many, leaving generated ones out. */
interface Progress {
  n: number
  of: number
}

/** A layer's files with GitHub's ticks, whether GitHub listed them all, and its .gitattributes. */
interface LayerFiles {
  files: ChangedFileSummary[]
  whole: boolean
  attributes: string | null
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
// A layer opened again starts with none of its texts read: at one head, what they mark only grows.
watch(generatedByText, (found) => {
  if (found) generatedAt.set(found.head, new Set([...(generatedAt.get(found.head) ?? []), ...found.paths]))
})

// A layer's own page brings its GitHub ticks as they are now, newer than any read of them still on its way, whose
// answer is dropped. Without a read to bring them into, the layer is read again as another layer's stack shows it.
watch(pull, (shown) => {
  if (!shown) return
  const key = filesKey(shown)
  const read = layerFiles.get(key)
  filesReads.delete(key)
  if (read && read !== 'failed') layerFiles.set(key, { ...read, files: shown.files })
  else filesAsked.delete(key)
})

// What one token sees, GitHub's ticks above all, isn't another's.
watch(client, () => {
  lastShown.clear()
  layerFiles.clear()
  filesAsked.clear()
  versions.clear()
  versionsAsked.clear()
})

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
  void readFilesOf(gh, layers)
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
      let read: LayerFiles | 'failed'
      try {
        const { files, whole } = await readFileSummaries(gh, layer.id, layer.headOid)
        const found = (await attributes)[index]
        if (found === undefined) throw new Error('No .gitattributes')
        read = { files, whole, attributes: found }
      } catch {
        read = 'failed'
      }
      if (client.value === gh && filesReads.get(key) === asked) layerFiles.set(key, read)
    }),
  )
}

// The versions the reader's own ticks on the other layers need: each such file's at the layer's base and head.
const versionsWanted = computed(() =>
  (openStack.value?.layers ?? []).flatMap((layer) => {
    const read = layerFiles.get(filesKey(layer))
    if (!read || read === 'failed' || layer === openLayer.value) return []
    const key = subjectKey(layer.ref)
    return read.files
      .filter((file) => hasOwnTicks(key, file.path))
      .flatMap((file) => [blobAt(layer.baseOid, file.path), blobAt(layer.headOid, file.path)])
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

function hasOwnTicks(key: string, path: string) {
  const own = ticksIn(key, path)
  return own.ticked.length > 0 || own.unticked.length > 0
}

/**
 * How a file of another layer reads in all its changes, as the open layer's would: by GitHub's tick alone, where the
 * reader ticked nothing of it in Zimam. Undefined while its versions are on their way. Its first version is read at
 * the tip of the layer's base, where the page reads it where the two branches met: the same, but for a push below it
 * that's yet to be restacked. Ticks under a name it had before a rename aren't read: the list of files has no such name.
 */
function readingIn(layer: Layer, file: ChangedFileSummary): Reading | undefined {
  const key = subjectKey(layer.ref)
  const onGitHub = file.viewedOnGitHub
  const byGitHub = onGitHub === 'VIEWED' ? 'viewed' : null
  if (!hasOwnTicks(key, file.path)) return byGitHub
  const to = versions.get(blobAt(layer.headOid, file.path))
  const base = versions.get(blobAt(layer.baseOid, file.path))
  if (to === undefined || base === undefined) return undefined
  // Without its last version, GitHub's tick alone says. Without its first, ticks on its commits lead nowhere.
  if (to === null) return byGitHub
  return readTicked(ticksIn(key, file.path), [], { state: onGitHub, head: to }, { from: BASE, to }, base ?? undefined)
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
    const reading = readingIn(layer, file)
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
