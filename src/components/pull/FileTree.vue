<script setup lang="ts">
// The changed files as a tree, with what's viewed, what's new since the last visit, and generated files left out. A
// folder is viewed when the files it lists are, and a tick on it ticks them. The tree follows the diff: the file being
// read stays in sight, or the folded folder it's in.
import UIcon from '@nuxt/ui/components/Icon.vue'
import UInput from '@nuxt/ui/components/Input.vue'
import USkeleton from '@nuxt/ui/components/Skeleton.vue'
import { computed, nextTick, onBeforeUnmount, onMounted, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'

import { roving, unfolds, useKeys } from '@/components/keys'
import { still } from '@/components/motion'
import AreaBar from '@/components/pull/AreaBar.vue'
import AreaMark from '@/components/pull/AreaMark.vue'
import { areaOf, placeName, reasonOf, sectionName, tagOf } from '@/components/pull/areas'
import { FILE_LOOKS, tickLook } from '@/components/pull/looks'
import { activeFile, showFile } from '@/components/pull/navigation'
import { fileFilter } from '@/components/pull/parts'
import { filter, foldAll, groups, isFolded, ownRow, toggleFold, type Folder } from '@/components/pull/tree'
import { formatNumber } from '@/locale'
import {
  allViewed,
  canTick,
  freshFile,
  generatedFiles,
  showGenerated,
  textsDone,
  textsTotal,
  threadsByPath,
  toggleViewed,
  viewedState,
  awaitingAreas,
  sectioned,
  type PullFile,
  type Section,
} from '@/stores/pull'

const { t } = useI18n()

/** A row: a section's group, a folder or a file, with the files it stands for and whether they're all viewed, or some of them. */
type Row = { key: string; name: string; depth: number; files: PullFile[]; viewed: boolean; partly: boolean } & (
  | { kind: 'group'; id: string; section: Section }
  | { kind: 'folder'; id: string; path: string; section: Section | null }
  | { kind: 'file'; file: PullFile }
)

function marked(files: PullFile[]) {
  const viewed = allViewed(files)
  return { files, viewed, partly: !viewed && files.some((file) => viewedState(file) === 'viewed') }
}

const rows = computed<Row[]>(() => {
  const out: Row[] = []
  function walk(folder: Folder, depth: number, section: Section | null) {
    for (const child of folder.folders.values()) {
      // A folder holding one folder and nothing else shows as one row: `packages/nuxt/src`.
      let shown = child
      let name = child.name
      while (!ownRow(shown)) {
        shown = [...shown.folders.values()][0]
        name += `/${shown.name}`
      }
      const { id, path } = shown
      out.push({ kind: 'folder', key: `d:${id}`, name, id, path, section, depth, ...marked(shown.all) })
      if (!isFolded(id)) walk(shown, depth + 1, section)
    }
    for (const file of folder.files)
      out.push({
        kind: 'file',
        key: `f:${file.path}`,
        file,
        name: file.path.split('/').pop()!,
        depth,
        ...marked([file]),
      })
  }
  for (const { section, tree } of groups.value) {
    if (!sectioned.value || !section) walk(tree, 0, section)
    else {
      out.push({
        kind: 'group',
        key: `g:${section}`,
        name: sectionName(section),
        id: tree.id,
        section,
        depth: 0,
        ...marked(tree.all),
      })
      if (!isFolded(tree.id)) walk(tree, 1, section)
    }
  }
  return out
})

const sectionAt = computed(
  () => new Map(groups.value.flatMap(({ section, tree }) => tree.all.map((file) => [file.path, section] as const))),
)

/** The row that stands for a file or a folder: its own, or the folded folder or group it's in. */
function standIn(path: string, section = sectionAt.value.get(path) ?? null): string | null {
  let found: string | null = null
  for (const row of rows.value) {
    if (row.kind === 'file') {
      if (row.file.path === path) return row.key
    } else if (row.section === section) {
      if (row.kind === 'folder' && row.path === path) return row.key
      if (isFolded(row.id) && (row.kind === 'group' || path.startsWith(`${row.path}/`))) found = row.key
    }
  }
  return found
}
const holder = computed(() => activeFile.value && standIn(activeFile.value))

// Keeps the holder in sight with a row or two around it, gliding there when it's near and jumping when it's far.
const list = useTemplateRef<HTMLElement>('list')
const filterBox = useTemplateRef<{ inputRef: HTMLInputElement | null }>('filterBox')
watch(filterBox, (box) => (fileFilter.value = box?.inputRef ?? null), { immediate: true, flush: 'post' })
onBeforeUnmount(() => (fileFilter.value = null))
const ROOM = 2
function follow(glide: boolean) {
  const box = list.value
  const row = holder.value && box?.querySelector<HTMLElement>(`[data-key="${CSS.escape(holder.value)}"]`)
  if (!box || !row || !box.clientHeight) return
  const top = row.offsetTop
  const height = row.offsetHeight
  const room = Math.min(ROOM * height, box.clientHeight / 4)
  let to: number
  if (top < box.scrollTop + room) to = top - room
  else if (top + height > box.scrollTop + box.clientHeight - room) to = top + height + room - box.clientHeight
  else return
  const far = Math.abs(to - box.scrollTop) > box.clientHeight
  if (far) to = top - (box.clientHeight - height) / 2
  box.scrollTo({ top: to, behavior: glide && !far && !still() ? 'smooth' : 'instant' })
}
watch(holder, () => follow(true), { flush: 'post' })
// Shown again after another part, or the column unfolded: it finds the file at once.
let sizer: ResizeObserver | null = null
let shown = false
onMounted(() => {
  if (!list.value) return
  sizer = new ResizeObserver(() => {
    const now = !!list.value?.clientHeight
    if (now && !shown) follow(false)
    shown = now
  })
  sizer.observe(list.value)
})
onBeforeUnmount(() => sizer?.disconnect())

const tickable = (row: Row) => row.files.every(canTick)

const rowOf = (element: Element | null, among = rows.value) =>
  among.find((row) => row.key === element?.closest<HTMLElement>('[data-key]')?.dataset.key)

// A fold that takes the focused row away, from a tick that fills its folder or folding them all, hands the focus to the
// folder's row. Asked before the rows are drawn again, while the focused one is still in the page.
watch(rows, async (_, before) => {
  const focused = list.value?.contains(document.activeElement) && rowOf(document.activeElement, before)
  if (!focused) return
  await nextTick()
  // A group gone, as once the diff reads by folder, hands it to its first file's row, or the folder that stands for it.
  const key =
    !list.value?.contains(document.activeElement) &&
    (focused.kind === 'folder' ? standIn(focused.path, focused.section) : standIn(focused.files[0].path))
  if (key) list.value?.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"] [data-row]`)?.focus()
})

useKeys(
  {
    viewed: () => {
      const row = rowOf(document.activeElement)
      if (row && tickable(row)) toggleViewed(row.files)
    },
    // The page's keys fold the folders too, but not from the phone's sheet: in a dialog, only what's in it answers.
    folders: [() => foldAll(true), () => foldAll(false)],
  },
  { level: 'focus', root: list },
)

// Arrows: ↓ and ↑ from row to row, and toward the reading end to open a folder, back to fold it.
const arrows = roving('[data-row]')
function onKey(event: KeyboardEvent) {
  const row = rowOf(event.target as Element)
  const open = unfolds(event)
  if (row && row.kind !== 'file' && open !== null) {
    event.preventDefault()
    if (open === isFolded(row.id)) toggleFold(row.id)
  } else arrows(event)
}

const indent = (depth: number) => ({ paddingInlineStart: `${0.5 + depth * 0.875}rem` })
</script>

<template>
  <nav class="flex h-full min-h-0 flex-col" :aria-label="t('pull.files')">
    <div class="shrink-0 space-y-2 border-b border-default p-3">
      <AreaBar />
      <UInput
        ref="filterBox"
        v-model="filter"
        size="sm"
        icon="i-octicon-filter-16"
        :placeholder="t('pull.filterFiles')"
        class="w-full"
      />
    </div>

    <ul ref="list" class="relative min-h-0 flex-1 overflow-y-auto py-1 text-[13px]" @keydown="onKey">
      <li
        v-for="row in rows"
        :key="row.key"
        :data-key="row.key"
        class="group relative flex h-7 items-center gap-1 pe-1 transition-colors hover:bg-elevated pointer-coarse:h-10"
        :class="[
          holder !== row.key
            ? row.viewed
              ? 'text-muted'
              : 'text-toned'
            : row.kind === 'file'
              ? 'picked text-highlighted'
              : 'picked-bar text-highlighted before:opacity-60',
        ]"
      >
        <button
          v-if="row.kind === 'group'"
          type="button"
          data-row
          class="cover flex min-w-0 flex-1 items-center gap-2 self-stretch text-start"
          :style="indent(row.depth)"
          :aria-expanded="!isFolded(row.id)"
          @click="toggleFold(row.id)"
        >
          <UIcon
            :name="isFolded(row.id) ? 'i-octicon-chevron-right-16' : 'i-octicon-chevron-down-16'"
            class="size-3.5 shrink-0 text-muted rtl:-scale-x-100"
          />
          <AreaMark :area="areaOf(row.section)" />
          <span class="truncate text-[12px] font-medium">{{ row.name }}</span>
          <span class="font-mono text-[11px] text-muted">{{ formatNumber(row.files.length) }}</span>
          <span v-if="row.viewed" class="sr-only">{{ t('pull.viewed') }}</span>
        </button>
        <button
          v-else-if="row.kind === 'folder'"
          type="button"
          data-row
          class="cover flex min-w-0 flex-1 items-center gap-1.5 self-stretch text-start"
          :style="indent(row.depth)"
          :aria-expanded="!isFolded(row.id)"
          @click="toggleFold(row.id)"
        >
          <UIcon
            :name="isFolded(row.id) ? 'i-octicon-chevron-right-16' : 'i-octicon-chevron-down-16'"
            class="size-3.5 shrink-0 text-muted rtl:-scale-x-100"
          />
          <UIcon name="i-octicon-file-directory-fill-16" class="size-4 shrink-0 text-muted" />
          <span class="truncate font-mono text-[12px]" dir="ltr">{{ row.name }}</span>
          <span v-if="row.viewed" class="sr-only">{{ t('pull.viewed') }}</span>
        </button>
        <button
          v-else
          type="button"
          data-row
          class="cover flex min-w-0 flex-1 items-center gap-1.5 self-stretch text-start"
          :style="indent(row.depth + 1)"
          :aria-current="holder === row.key || undefined"
          @click="showFile(row.file.path)"
        >
          <UIcon
            :name="FILE_LOOKS[row.file.status].icon"
            class="size-4 shrink-0"
            :class="FILE_LOOKS[row.file.status].color"
          />
          <span class="min-w-0 flex-1 truncate font-mono text-[12px] rtl:text-right" dir="ltr">{{ row.name }}</span>
          <span v-if="row.viewed" class="sr-only">{{ t('pull.viewed') }}</span>
          <span
            v-if="freshFile(row.file)"
            class="relative z-1 size-1.5 shrink-0 rounded-full bg-primary"
            :title="t('pull.changedSince')"
          />
          <span
            v-if="threadsByPath.get(row.file.path)?.length"
            class="inline-flex shrink-0 items-center gap-0.5 text-[11px] text-muted"
          >
            <UIcon name="i-octicon-comment-16" class="size-3" />{{ threadsByPath.get(row.file.path)!.length }}
          </span>
        </button>
        <!-- The file's area, which opens the card that says why. Out of the Tab order, as the tick is. -->
        <button
          v-if="row.kind === 'file' && row.file.place && !row.file.generated"
          v-bind="tagOf(row.file.path, row.file.place)"
          tabindex="-1"
          class="relative z-1 grid size-6 shrink-0 place-items-center rounded-sm pointer-coarse:size-10"
          :title="`${placeName(row.file.place)}: ${reasonOf(row.file.place)}`"
          @mousedown.prevent
        >
          <AreaMark :area="row.file.place.area" />
        </button>
        <!-- Out of the Tab order, and the focus stays where it was: arrows go from row to row, and `v` ticks a row. -->
        <button
          type="button"
          tabindex="-1"
          class="relative z-1 grid size-6 shrink-0 place-items-center rounded-sm transition-opacity disabled:invisible pointer-coarse:size-10"
          :class="[tickLook(row.viewed).color, !row.viewed && 'reveal hover:text-highlighted']"
          :aria-label="t(row.kind === 'file' ? 'pull.fileViewed' : 'pull.folderViewed', { name: row.name })"
          :aria-pressed="row.viewed || (row.partly && 'mixed')"
          :title="t('pull.viewed')"
          :disabled="!tickable(row)"
          @mousedown.prevent
          @click="toggleViewed(row.files)"
        >
          <UIcon :name="tickLook(row.viewed).icon" class="size-4" />
        </button>
      </li>
      <li v-if="awaitingAreas" class="space-y-2 px-3 py-2" aria-busy="true">
        <USkeleton v-for="n in 6" :key="n" class="h-4" :style="{ width: `${90 - (n % 3) * 20}%` }" />
      </li>
      <li v-if="textsTotal && textsDone < textsTotal" class="px-3 py-2 text-[12px] text-muted">
        {{ t('pull.reading', { n: formatNumber(textsDone), of: formatNumber(textsTotal) }) }}
      </li>
    </ul>

    <div v-if="generatedFiles.length" class="shrink-0 border-t border-default px-3 py-2 text-[12px] text-muted">
      <template v-if="!showGenerated">
        {{ t('pull.generatedHidden', { n: formatNumber(generatedFiles.length) }, generatedFiles.length) }} ·
        <button
          type="button"
          class="font-medium text-toned transition-colors hover:text-highlighted hover:underline"
          @click="showGenerated = true"
        >
          {{ t('issue.show') }}
        </button>
      </template>
      <button
        v-else
        type="button"
        class="font-medium text-toned transition-colors hover:text-highlighted hover:underline"
        @click="showGenerated = false"
      >
        {{ t('pull.hideGenerated', { n: formatNumber(generatedFiles.length) }, generatedFiles.length) }}
      </button>
    </div>
  </nav>
</template>
