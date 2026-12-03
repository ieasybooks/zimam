// The files tree: its folders, the filter that looks through it, and which folders are folded. A diff read by area has
// a group of folders for each of its sections, which fold as folders do. A folder whose files are all viewed folds
// itself, and opens again once one isn't; a viewed folder opened by hand stays open. Folding or opening them all at
// once is the same as by hand. All of it outlasts the tree on screen, which the phone's sheet draws anew each time it
// opens. A pull request starts afresh.
import { computed, reactive, ref, watch } from 'vue'

import { allViewed, headed, sections, shownFiles, type PullFile, type Section } from '@/stores/pull'
import { openSubjectKey } from '@/stores/view'

/**
 * A folder: the folders and files right in it, and every file under it, however deep. Its `id` tells it from the same
 * folder in another section.
 */
export interface Folder {
  name: string
  path: string
  id: string
  folders: Map<string, Folder>
  files: PullFile[]
  all: PullFile[]
}

/** A folder's id in its section's group: the group's own is its section's, with no path. */
const folderId = (section: Section | null, path = '') => (section ? `${section}:${path}` : path)

/** The files as a tree, its folders and files in the order the files come. */
function treeOf(files: PullFile[], section: Section | null): Folder {
  const id = (path: string) => folderId(section, path)
  const top: Folder = { name: '', path: '', id: id(''), folders: new Map(), files: [], all: [] }
  for (const file of files) {
    top.all.push(file)
    let folder = top
    for (const name of file.path.split('/').slice(0, -1)) {
      let next = folder.folders.get(name)
      if (!next) {
        const path = folder.path ? `${folder.path}/${name}` : name
        folder.folders.set(name, (next = { name, path, id: id(path), folders: new Map(), files: [], all: [] }))
      }
      next.all.push(file)
      folder = next
    }
    folder.files.push(file)
  }
  return top
}

function* foldersIn(folder: Folder): Generator<Folder> {
  for (const child of folder.folders.values()) {
    yield child
    yield* foldersIn(child)
  }
}

/** Whether a folder has a row of its own: one holding one folder and nothing else shows on that folder's row. */
export const ownRow = (folder: Folder) => folder.files.length > 0 || folder.folders.size !== 1

/** What the tree's filter looks for in the files' paths. */
export const filter = ref('')
const needle = computed(() => filter.value.trim().toLowerCase())

/**
 * The tree's groups: one for each of the diff's sections, read by area, or one for all its files. Read by area, a
 * group's folders fold apart from the same folders in another group, and its top folder is the group's own row, which
 * folds too, where the diff has more than one.
 */
export interface Group {
  section: Section | null
  tree: Folder
}
function groupsOf(found: (files: PullFile[]) => PullFile[]): Group[] {
  if (!sections.value) return [{ section: null, tree: treeOf(found(shownFiles.value), null) }]
  return sections.value.flatMap(({ section, files }) => {
    const some = found(files)
    return some.length ? [{ section, tree: treeOf(some, section) }] : []
  })
}
/** A group's own row, where it has one: a named section's, where the diff has more than one. */
const ownGroupRow = (group: Group) => (headed(group.section) ? [group.tree] : [])
const foldersOf = (group: Group) => [...ownGroupRow(group), ...foldersIn(group.tree)]

const whole = computed(() => groupsOf((files) => files))
/** The tree of the files shown, or of those the filter finds. */
export const groups = computed(() =>
  needle.value
    ? groupsOf((files) => files.filter((file) => file.path.toLowerCase().includes(needle.value)))
    : whole.value,
)

const viewedFolders = computed(() => {
  const viewed = whole.value.flatMap(foldersOf).filter((folder) => allViewed(folder.all))
  return new Set(viewed.map((folder) => folder.id))
})

/** How a folder was folded or opened: by hand, or folded by itself once its files were all viewed. */
type Fold = 'folded' | 'opened' | 'self'
const folds = reactive(new Map<string, Fold>())
let wasViewed = new Set<string>()
watch(openSubjectKey, () => {
  filter.value = ''
  folds.clear()
  wasViewed = new Set()
})
watch(
  viewedFolders,
  (now) => {
    for (const path of now) if (!wasViewed.has(path) && !folds.has(path)) folds.set(path, 'self')
    for (const path of wasViewed) if (!now.has(path) && folds.get(path) === 'self') folds.delete(path)
    wasViewed = now
  },
  { immediate: true },
)

/** Whether a fold shows: while the filter looks for files, the folders that folded themselves show open. */
const shows = (how: Fold | undefined) => how === 'folded' || (how === 'self' && !needle.value)

// The generated files' group folds itself, as their diffs do, until opened: open while the filter looks, as other folds
// a folder made itself.
const GENERATED = folderId('generated')
export const isFolded = (id: string) => shows(folds.get(id) ?? (id === GENERATED ? 'self' : undefined))

/** Whether a viewed folder is open: one folds itself, so it's open only once opened by hand. */
const viewedOpen = (id: string) => viewedFolders.value.has(id) && folds.get(id) === 'opened'

function fold(id: string, folded: boolean) {
  if (folded) folds.set(id, 'folded')
  else if (viewedFolders.value.has(id) || id === GENERATED) folds.set(id, 'opened')
  else folds.delete(id)
}

/** Folds a folder by hand, or opens it. */
export const toggleFold = (id: string) => fold(id, !isFolded(id))

/** The folders the tree shows rows for, however deep, and the groups'. */
const rowFolders = computed(() =>
  groups.value.flatMap((group) => [...ownGroupRow(group), ...[...foldersIn(group.tree)].filter(ownRow)]),
)

/** Folds every folder the tree shows, as by hand, or opens every one. */
export function foldAll(folded: boolean) {
  for (const { id } of rowFolders.value) fold(id, folded)
}

/** Folds the viewed folders the tree shows open, as they'd fold themselves: each opens again once a file isn't viewed. */
export function foldViewed() {
  for (const { id } of rowFolders.value) if (viewedOpen(id)) folds.set(id, 'self')
}

/** What folding them all can change: `all` folds a folder, `none` opens one, `viewed` folds one. */
export const canFold = computed(() => {
  const rows = rowFolders.value
  return {
    all: rows.some((folder) => !isFolded(folder.id)),
    none: rows.some((folder) => isFolded(folder.id)),
    viewed: shows('self') && rows.some((folder) => viewedOpen(folder.id)),
  }
})
