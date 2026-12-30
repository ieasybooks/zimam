<script setup lang="ts">
// One changed file, diffed by Zimam from its two whole texts, with its review threads under their lines.
import UButton from '@nuxt/ui/components/Button.vue'
import UFieldGroup from '@nuxt/ui/components/FieldGroup.vue'
import UIcon from '@nuxt/ui/components/Icon.vue'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'

import { useArming } from '@/components/armed'
import CopyText from '@/components/CopyText.vue'
import LineCounts from '@/components/LineCounts.vue'
import { shown } from '@/components/pressed'
import DiffRows, { type Cell, type Row } from '@/components/pull/DiffRows.vue'
import { tagTip } from '@/components/pull/fileCard'
import FileTag from '@/components/pull/FileTag.vue'
import { diffsFold, foldDiff, isDiffFolded } from '@/components/pull/folds'
import { useGaps } from '@/components/pull/gaps'
import { FILE_LOOKS } from '@/components/pull/looks'
import MediaDiff from '@/components/pull/MediaDiff.vue'
import { asked, foldInPlace, reveal, showEnd, showFile } from '@/components/pull/navigation'
import { isRendered, showRendered } from '@/components/pull/rendered'
import RenderedFile from '@/components/pull/RenderedFile.vue'
import { scroller } from '@/components/pull/scroller'
import { vSplit } from '@/components/pull/split'
import SplitDivider from '@/components/pull/SplitDivider.vue'
import ThreadCard from '@/components/pull/ThreadCard.vue'
import ViewedButton from '@/components/pull/ViewedButton.vue'
import { scrollSideways } from '@/components/sideways'
import SkeletonLines from '@/components/SkeletonLines.vue'
import { splitRows, type FileDiff, type SplitRow } from '@/lib/diff'
import { headingsOf } from '@/lib/headings'
import { tokenize, type Token } from '@/lib/highlight'
import { languageOf } from '@/lib/languages'
import type { MoveEnd } from '@/lib/moves'
import type { ReviewThread } from '@/lib/pull'
import { changedFileUrl } from '@/lib/refs'
import { renderedAs } from '@/lib/rendered'
import { formatNumber, rtl } from '@/locale'
import { movesOf } from '@/stores/moves'
import {
  contentOf,
  diffOf,
  knownDiffOf,
  freshFile,
  picturesOf,
  subjects,
  threadsByPath,
  viewedState,
  subject,
  type PullFile,
} from '@/stores/pull'
import { linesOf } from '@/stores/rules'
import { settings } from '@/stores/settings'
import { phone } from '@/stores/ui'

const props = defineProps<{ file: PullFile; single?: boolean }>()
const { t } = useI18n()
const root = useTemplateRef<HTMLElement>('root')
const grid = useTemplateRef<HTMLElement>('grid')
// A long pull request has hundreds of files: each header's tooltips wait for it to be pointed at or focused.
const head = useTemplateRef<HTMLElement>('head')
const { tip, arming } = useArming(head)

const folded = computed({ get: () => isDiffFolded(props.file), set: (value) => foldDiff(props.file, value) })
// A folded file isn't diffed till it opens, as a generated one, which starts folded, can be a lockfile that takes a
// second to. Once it's diffed, the diff stays, folded or not.
const diff = computed(() => (folded.value ? knownDiffOf(props.file) : diffOf(props.file)))
const ready = computed<FileDiff | null>(() => (typeof diff.value === 'object' ? diff.value : null))

// A file with lines on one side only, as one that only gains lines, takes the full width even in a split view: the
// other side would be mostly empty. Its lines keep both their numbers, which its threads and links go by, but a new or
// deleted file has only one side, and numbers only that one.
const oneColumn = computed(() => !ready.value?.additions || !ready.value.deletions)
const oneSided = computed(() => !props.file.oldAt || !props.file.newAt)
const mode = computed(() => (settings.diffView === 'split' && !oneColumn.value && !phone.value ? 'split' : 'unified'))
const longLines = computed(() => linesOf(subject.value?.ref.repo ?? '', props.file.path))
const wrap = computed(() => longLines.value.value === 'wrap')

const viewed = computed(() => viewedState(props.file))

// A Markdown file or an SVG can show rendered instead of as its source, once its texts are in: drawn, or as the image
// it is.
const renderable = computed(() => (ready.value ? renderedAs(props.file.path) : null))
const rendered = computed(() => (renderable.value && isRendered(props.file.path) ? renderable.value : null))
// A binary image or video shows as itself, its old version beside its new one, as does an SVG shown rendered.
const media = computed(() => (diff.value === 'binary' || rendered.value === 'image' ? picturesOf(props.file) : null))

// Highlighted once near the screen and diffed, and kept. Its lines are drawn once near while open, and forgotten
// when it folds: folded, every diff takes so little room that all would come near at once, and opening them all would
// draw them all. Near is within the diff's scroller: a page's margin stops at the scroller, which clips what's past its
// edge first.
const MARGIN = 1200
const near = ref(!!props.single)
const drawn = ref(!!props.single)
let observer: IntersectionObserver | null = null
function lookOut() {
  observer?.disconnect()
  if (drawn.value || (folded.value && near.value) || !root.value) return
  observer = onceNear(root.value, () => {
    near.value = true
    drawn.value = !folded.value
  })
}
/** Calls back once the file comes near, and stops looking. */
function onceNear(own: HTMLElement, then: () => void) {
  const looking = new IntersectionObserver(
    (entries) => {
      if (!entries.at(-1)?.isIntersecting) return
      looking.disconnect()
      then()
    },
    { root: scroller.value, rootMargin: `${MARGIN}px 0px` },
  )
  looking.observe(own)
  return looking
}
const isNear = () => {
  const own = root.value?.getBoundingClientRect()
  const box = scroller.value?.getBoundingClientRect()
  return !!own && !!box && own.bottom > box.top - MARGIN && own.top < box.bottom + MARGIN
}
onMounted(lookOut)
watch(folded, (isFolded) => {
  if (isFolded) {
    drawn.value = false
    lookOut()
  } else if (!drawn.value) requestAnimationFrame(drawIfNear)
})
// Opened, it's measured before the frame is painted, once laid out open and wherever the diff moved to keep the file
// being read in place: an observer tells only after that frame, which would show the diff blank.
function drawIfNear() {
  if (folded.value || drawn.value) return
  if (isNear()) near.value = drawn.value = true
  else lookOut()
}

const oldTokens = shallowRef<Token[][] | null>(null)
const newTokens = shallowRef<Token[][] | null>(null)
// The code theme it's colored in. Another one colors the files near the screen at once, and the others once they come
// near: a long pull request has hundreds, and the file being read would wait for all those above it. Till the new
// colors come, the old ones stay.
const theme = ref(settings.codeTheme)
let recolor: IntersectionObserver | null = null
watch(
  () => settings.codeTheme,
  (next) => {
    recolor?.disconnect()
    if (!near.value || !root.value || isNear()) theme.value = next
    else recolor = onceNear(root.value, () => (theme.value = next))
  },
)
watch(
  [near, ready, theme],
  async ([nearNow, value, colors], _, onCleanup) => {
    if (!nearNow || !value) return
    let stale = false
    onCleanup(() => (stale = true))
    // Both sides are text once the diff is ready: a side the file doesn't have is empty.
    const old = contentOf(props.file.oldAt)
    const next = contentOf(props.file.newAt)
    if (!old || !('text' in old) || !next || !('text' in next)) return
    // Its first line can tell its language: the new side's, or the old one's for a removed file.
    const lang = languageOf(props.file.path, (props.file.newAt === null ? old : next).text)
    const [a, b] = await Promise.all([tokenize(old, lang, colors), tokenize(next, lang, colors)])
    if (stale) return
    oldTokens.value = a
    newTokens.value = b
  },
  { immediate: true },
)

// --- Threads ---
const threads = computed(() => threadsByPath.value.get(props.file.path) ?? [])
const anchored = computed(() =>
  threads.value.filter((thread) => thread.line !== null && !thread.outdated && !thread.onFile),
)
const loose = computed(() => threads.value.filter((thread) => !anchored.value.includes(thread)))
const showLoose = ref(false)

function indexOf(thread: ReviewThread): number {
  const lines = ready.value?.lines ?? []
  return thread.side === 'new'
    ? lines.findIndex((line) => line.new === thread.line && line.kind !== 'del')
    : lines.findIndex((line) => line.old === thread.line && line.kind !== 'add')
}

const threadsAt = computed(() => {
  const map = new Map<number, ReviewThread[]>()
  for (const thread of anchored.value) {
    const index = indexOf(thread)
    if (index >= 0) map.set(index, [...(map.get(index) ?? []), thread])
  }
  return map
})

// --- Folding unchanged lines: a thread's line shows with the lines around it, as a change does ---
const { blocks, expand, foldBack } = useGaps(ready, () => threadsAt.value.keys())

// What the lines below each bar are in. By the path alone, as the file's object is made anew whenever more is learned
// about it.
const path = computed(() => props.file.path)
const headings = computed(() => (ready.value ? headingsOf(path.value, ready.value) : () => ''))

// --- Moved lines: once every file is diffed, the moves this file takes part in ---
const fileMoves = computed(() => movesOf(props.file.path, ready.value))
// Its lines as drawn: a moved line's word marks are against its twin.
const shownLines = computed(() => fileMoves.value?.lines ?? ready.value?.lines ?? [])
const markOf = (at: number | null) => (at === null ? undefined : fileMoves.value?.marks.get(at))
const lineAt = (at: number | null) => (at === null ? null : shownLines.value[at])
/** A line's colors, for its numbers and its text: hatched where a side has no line. */
function tone(at: number | null): (string | false)[] {
  const line = lineAt(at)
  if (!line) return ['diff-empty']
  if (line.kind === 'same') return []
  return [line.kind === 'add' ? 'diff-add' : 'diff-del', !!markOf(at) && 'diff-moved', !!line.seen && 'diff-seen']
}
const freshBar = (at: number | null) => {
  const line = lineAt(at)
  return !!line && line.kind !== 'same' && line.seen === false
}
const rail = (at: number | null) => !!markOf(at) && 'diff-rail'
/**
 * A label row over a move's first line, from the line's own row: its numbers left blank where they are, its text
 * replaced by the label on the move's side, and the rail on the cell that has it in the line's row, so it runs on
 * unbroken.
 */
function labelRow(at: number, cells: Cell[]): Row[] {
  const mark = markOf(at)
  if (!mark?.first) return []
  // In a split view the other side has no line here, as beside the moved lines under it.
  const own = (cell: Cell) => (cell.side ?? mark.here.side) === mark.here.side
  const label = cells.map((cell): Cell => {
    const railed = cell.css.includes('diff-rail') && 'diff-rail'
    if (cell.kind === 'num')
      return {
        ...cell,
        text: '',
        css: own(cell) ? [...pinned(cell.key), railed] : ['diff-empty'],
        change: false,
        fresh: false,
      }
    return own(cell)
      ? { kind: 'move', key: cell.key, side: cell.side, mark, css: [railed] }
      : { kind: 'text', key: cell.key, side: cell.side, line: null, css: ['diff-empty'] }
  })
  return [{ kind: 'line', key: `m${at}`, at, cells: label, threads: [] }]
}

// --- Rows: DiffRows draws them ---

const changeStarts = computed(() => new Set(ready.value?.changes ?? []))

function splitCells({ left, right, leftAt, rightAt, start }: SplitRow): Cell[] {
  return [
    {
      kind: 'num',
      key: 'a',
      side: 'old',
      text: left?.old ?? '',
      css: [...tone(leftAt), freshBar(leftAt) && 'diff-fresh'],
      change: start,
      fresh: freshBar(leftAt),
    },
    {
      kind: 'text',
      key: 'b',
      line: left,
      side: 'old',
      css: [...tone(leftAt), rail(leftAt)],
    },
    {
      kind: 'num',
      key: 'c',
      side: 'new',
      text: right?.new ?? '',
      css: [...tone(rightAt), freshBar(rightAt) && 'diff-fresh'],
      change: false,
      fresh: freshBar(rightAt),
    },
    {
      kind: 'text',
      key: 'd',
      line: right,
      side: 'new',
      css: [...tone(rightAt), rail(rightAt)],
    },
  ]
}
// Long lines that scroll keep a unified view's numbers in place, so they stick at the start: the old number, then the
// new one, or a one-sided file's only one.
function pinned(key: string): string[] {
  if (wrap.value || mode.value === 'split') return []
  return key === 'a' ? ['sticky start-0 z-1'] : ['sticky z-1', oneSided.value ? 'start-0' : 'start-(--num-w)']
}
function unifiedCells(at: number): Cell[] {
  const line = shownLines.value[at]
  const own: Cell = {
    kind: 'num',
    key: 'b',
    text: (props.file.newAt ? line.new : line.old) ?? '',
    // The rail is on the number, which stays in place as long lines scroll sideways.
    css: [...tone(at), freshBar(at) && 'diff-fresh', rail(at), ...pinned('b')],
    change: oneSided.value && changeStarts.value.has(at),
    fresh: freshBar(at),
  }
  const text: Cell = { kind: 'text', key: 'c', line, css: tone(at) }
  if (oneSided.value) return [own, text]
  const old: Cell = {
    kind: 'num',
    key: 'a',
    text: line.old ?? '',
    css: [...tone(at), ...pinned('a')],
    change: changeStarts.value.has(at),
    fresh: false,
  }
  return [old, own, text]
}

const rows = computed<Row[]>(() => {
  if (!ready.value) return []
  const out: Row[] = []
  blocks.value.forEach((block) => {
    if (block.kind === 'gap') {
      out.push({ ...block, key: `g${block.id}`, heading: headings.value(block.to) })
      return
    }
    if (mode.value === 'split') {
      // Moved lines take rows of their own, and the rest of their changes pair without them: a row's moved line is its
      // only one.
      for (const row of splitRows(shownLines.value, block.from, block.to, fileMoves.value?.marks)) {
        const indexes = new Set([row.leftAt, row.rightAt])
        const here = [...indexes].flatMap((index) => (index === null ? [] : (threadsAt.value.get(index) ?? [])))
        const cells = splitCells(row)
        out.push(...labelRow(row.at, cells), { kind: 'line', key: `l${row.at}`, at: row.at, cells, threads: here })
      }
    } else {
      for (let index = block.from; index < block.to; index++) {
        const here = threadsAt.value.get(index) ?? []
        const cells = unifiedCells(index)
        out.push(...labelRow(index, cells), { kind: 'line', key: `l${index}`, at: index, cells, threads: here })
      }
    }
  })
  return out
})
// The grid's columns, by the layout and the line numbers' width: the stylesheet sizes them.
const layout = computed(() =>
  mode.value === 'split' ? 'diff-split' : oneSided.value ? 'diff-one-sided' : 'diff-unified',
)
const digits = computed(() => ({ '--digits': String(Math.max(ready.value?.lines.length ?? 0, 10)).length }))

// --- Long lines that scroll: a unified view's in their own box, a split view's sides as one, through a bar under the
// file, so a line and the line it became show the same columns ---
const longest = computed(() => {
  const value = ready.value
  let old = 0
  let next = 0
  for (const line of value?.lines ?? []) {
    if (line.kind !== 'add') old = Math.max(old, line.text.length)
    if (line.kind !== 'del') next = Math.max(next, line.text.length)
  }
  return { old, new: next }
})
const linesBox = useTemplateRef<HTMLElement>('linesBox')
const bar = useTemplateRef<HTMLElement>('bar')
// The bar's place shifts both sides' text. Without a bar, as unified or wrapped, nothing is shifted, and a new bar, as
// after the file folds and opens again, starts at the start.
const shift = () => linesBox.value?.style.setProperty('--sx', `${bar.value?.scrollLeft ?? 0}px`)
watch(bar, shift, { flush: 'post' })
// A sideways move anywhere over the file scrolls its lines: over its header, the bar of its hidden lines or a side with
// no line, as well as over the code.
const onWheel = (event: WheelEvent) =>
  scrollSideways(event, wrap.value ? null : mode.value === 'split' ? bar.value : linesBox.value)

const rowOf = (thread: ReviewThread) =>
  rows.value.find((row): row is Extract<Row, { kind: 'line' }> => row.kind === 'line' && row.threads.includes(thread))

/** Lights up rows once, as lines asked for. */
function hot(indexes: number[]) {
  const lit = new Set(indexes.map(String))
  const cells = [...(grid.value?.querySelectorAll<HTMLElement>('[data-row]') ?? [])].filter((cell) =>
    lit.has(cell.dataset.row!),
  )
  // Off, a layout, and on again: rows lit a moment ago light up from the start.
  for (const cell of cells) cell.classList.remove('diff-hot')
  void grid.value?.offsetWidth
  for (const cell of cells) {
    cell.classList.add('diff-hot')
    cell.addEventListener('animationend', () => cell.classList.remove('diff-hot'), { once: true })
  }
}

function endRows(end: MoveEnd): number[] {
  const at: number[] = []
  ready.value?.lines.forEach((line, index) => {
    const number = end.side === 'old' ? line.kind === 'del' && line.old : line.kind === 'add' && line.new
    if (number && number >= end.from && number <= end.to) at.push(index)
  })
  return at
}

// Lines asked for from elsewhere, a thread's or a move's end: open the file, and once the lines are drawn, bring them
// into view and light them up. A thread off its lines shows on its own, under the file.
watch(
  [asked, rows, diff],
  async ([place]) => {
    if (!place || place.path !== props.file.path) return
    if (folded.value) folded.value = false
    // Lines are in its source.
    if (rendered.value) showRendered(props.file.path, false)
    near.value = drawn.value = true
    const thread = 'id' in place ? place : null
    if (thread && loose.value.includes(thread)) showLoose.value = true
    // The texts are still on their way: this runs again once they're in.
    if (diff.value === null) return
    await nextTick()
    const row = thread && rowOf(thread)
    const lit = 'id' in place ? (row ? [row.at] : []) : endRows(place)
    const target = lit.length
      ? grid.value?.querySelector(`[data-row="${lit[0]}"]`)
      : (thread && root.value?.querySelector(`[data-loose="${thread.id}"]`)) || root.value
    if (!target || asked.value !== place) return
    asked.value = null
    reveal(target, 'center')
    hot(lit)
    // A move's end has a label that leads back: the keys go on from there.
    if (!thread)
      grid.value?.querySelector<HTMLElement>(`[data-row="${lit[0]}"] .diff-move-link`)?.focus({ preventScroll: true })
  },
  { immediate: true, flush: 'post' },
)

onBeforeUnmount(() => {
  observer?.disconnect()
  recolor?.disconnect()
})

// --- Header ---
const dir = computed(() =>
  props.file.path.includes('/') ? props.file.path.slice(0, props.file.path.lastIndexOf('/') + 1) : '',
)
const base = computed(() => props.file.path.slice(dir.value.length))
const tested = computed(() => subjects.value.get(props.file.path) ?? null)
const fresh = computed(() => freshFile(props.file))
// The file as the commits shown leave it, or as it was before them when they removed it.
const onGitHub = computed(() => (subject.value ? changedFileUrl(subject.value.ref.repo, props.file) : '#'))
// How many lines a file likely shows before it's drawn: its changes and some around them.
const lines = computed(() => ({ '--lines': Math.max(3, props.file.additions + props.file.deletions + 6) }))
</script>

<template>
  <section ref="root" class="border-b border-default" :data-path="file.path" @wheel="onWheel">
    <header
      ref="head"
      v-bind="arming"
      class="sticky top-0 z-10 flex min-h-11 items-center gap-2 border-b border-default bg-default/95 px-3 backdrop-blur sm:px-4"
    >
      <component :is="tip" v-if="diffsFold" :text="folded ? t('pull.unfold') : t('pull.fold')">
        <UButton
          :icon="folded ? 'i-octicon-chevron-right-16' : 'i-octicon-chevron-down-16'"
          color="neutral"
          variant="ghost"
          size="xs"
          :aria-label="folded ? t('pull.unfold') : t('pull.fold')"
          :ui="{ leadingIcon: 'rtl:-scale-x-100' }"
          @click="foldInPlace(file, !folded)"
        />
      </component>
      <component :is="tip" :text="t(`pull.status.${file.status}`)">
        <UIcon :name="FILE_LOOKS[file.status].icon" class="size-4 shrink-0" :class="FILE_LOOKS[file.status].color" />
      </component>
      <span class="flex min-w-0 flex-1 items-baseline gap-2 font-mono text-[13px]" dir="ltr">
        <CopyText :text="file.path" :label="t('copy.path')" :tip="tip" class="-mx-1 min-w-0 truncate px-1"
          ><span class="text-muted">{{ dir }}</span
          ><span class="font-medium text-highlighted">{{ base }}</span></CopyText
        >
        <span v-if="file.oldPath" class="hidden min-w-0 truncate text-[12px] text-muted md:inline"
          >← {{ file.oldPath }}</span
        >
        <component :is="tip" v-if="tested" :text="t('pull.testsFile', { path: tested })">
          <!-- In the reader's direction, though the path beside it reads left to right. -->
          <button
            type="button"
            class="hidden min-w-0 truncate font-sans text-[12px] text-muted transition-colors hover:text-highlighted md:inline"
            :dir="rtl ? 'rtl' : 'ltr'"
            :aria-label="t('pull.testsFile', { path: tested })"
            @click="showFile(tested)"
          >
            <i18n-t keypath="pull.tests" scope="global">
              <template #name>
                <bdi dir="ltr" class="font-mono">{{ tested.slice(tested.lastIndexOf('/') + 1) }}</bdi>
              </template>
            </i18n-t>
          </button>
        </component>
      </span>
      <span v-if="fresh" class="inline-flex shrink-0 items-center gap-1 text-[12px] font-medium text-primary">
        <span class="size-1.5 rounded-full bg-primary" /><span class="max-sm:hidden">{{ t('pull.changedSince') }}</span>
      </span>
      <component :is="tip" v-if="file.place" :text="tagTip(file.place, longLines.ruled)">
        <FileTag :path="file.path" :place="file.place" :lines="longLines.ruled" />
      </component>
      <span v-if="threads.length" class="inline-flex shrink-0 items-center gap-1 text-[12px] text-muted">
        <UIcon name="i-octicon-comment-discussion-16" class="size-4" />{{ formatNumber(threads.length) }}
      </span>
      <UFieldGroup v-if="renderable" size="xs" role="group" :aria-label="t('pull.rendered.label')" class="shrink-0">
        <component :is="tip" :text="t('pull.rendered.source')">
          <UButton
            v-bind="shown(!rendered)"
            size="xs"
            icon="i-octicon-code-16"
            :aria-pressed="!rendered"
            :aria-label="t('pull.rendered.source')"
            @click="showRendered(file.path, false)"
          />
        </component>
        <component :is="tip" :text="t('pull.rendered.rendered')">
          <UButton
            v-bind="shown(!!rendered)"
            size="xs"
            icon="i-octicon-file-16"
            :aria-pressed="!!rendered"
            :aria-label="t('pull.rendered.rendered')"
            @click="showRendered(file.path, true)"
          />
        </component>
      </UFieldGroup>
      <LineCounts
        :additions="ready?.additions ?? file.additions"
        :deletions="ready?.deletions ?? file.deletions"
        class="shrink-0 text-[12px] max-sm:hidden"
      />
      <component :is="tip" :text="t('pull.onGitHub')">
        <UButton
          :to="onGitHub"
          target="_blank"
          icon="i-octicon-link-external-16"
          color="neutral"
          variant="ghost"
          size="xs"
          :aria-label="t('pull.onGitHub')"
          class="max-sm:hidden"
        />
      </component>
      <ViewedButton :files="[file]" />
    </header>

    <div v-if="!folded" class="diff-body" :style="lines">
      <p
        v-if="viewed === 'changed'"
        class="flex items-center gap-2 border-b border-default bg-muted px-4 py-2 text-[12px] text-toned"
      >
        <UIcon name="i-octicon-dot-fill-16" class="size-4 text-primary" />{{ t('pull.unticked') }}
      </p>

      <div v-if="loose.length" class="border-b border-default bg-muted px-4 py-2 text-[13px]">
        <button
          type="button"
          class="inline-flex items-center gap-1.5 text-toned transition-colors hover:text-highlighted"
          @click="showLoose = !showLoose"
        >
          <UIcon
            :name="showLoose ? 'i-octicon-chevron-down-16' : 'i-octicon-chevron-right-16'"
            class="size-4 rtl:-scale-x-100"
          />
          {{ t('pull.looseThreads', { n: formatNumber(loose.length) }, loose.length) }}
        </button>
        <div v-if="showLoose" class="mt-2 max-w-3xl space-y-2 pb-2">
          <ThreadCard v-for="thread in loose" :key="thread.id" :thread="thread" :data-loose="thread.id" place="file" />
        </div>
      </div>

      <p
        v-if="rendered && anchored.length"
        class="flex flex-wrap items-center gap-x-2 border-b border-default bg-muted px-4 py-2 text-[12px] text-toned"
      >
        <UIcon name="i-octicon-comment-discussion-16" class="size-4" />
        {{ t('pull.rendered.threads', { n: formatNumber(anchored.length) }, anchored.length) }}
        <button
          type="button"
          class="font-medium text-highlighted underline-offset-2 hover:underline"
          @click="showRendered(file.path, false)"
        >
          {{ t('pull.rendered.showSource') }}
        </button>
      </p>

      <div v-if="!drawn" class="diff-unread" />
      <SkeletonLines v-else-if="diff === null" :lines="5" class="p-4" />
      <RenderedFile v-else-if="rendered === 'markdown'" :file="file" :link="onGitHub" />
      <MediaDiff v-else-if="media" :old="media.old" :new="media.new" :name="base" />
      <p v-else-if="diff === 'binary'" class="px-4 py-6 text-center text-[13px] text-muted">{{ t('pull.binary') }}</p>
      <p v-else-if="diff === 'tooBig' || diff === 'failed'" class="px-4 py-6 text-center text-[13px] text-muted">
        {{ diff === 'failed' ? t('pull.readFailed') : t('pull.tooBig') }}
        <a :href="onGitHub" target="_blank" rel="noopener" class="font-medium text-toned underline">{{
          t('pull.onGitHub')
        }}</a>
      </p>
      <p v-else-if="ready && !ready.lines.length" class="px-4 py-6 text-center text-[13px] text-muted">
        {{ t('pull.empty') }}
      </p>
      <!-- A container: rows that keep to the visible width size by `cqw`, so a resize restyles them alone, not every line.
           Code reads left to right, and so does its scroller: one that takes a right-to-left page's direction starts
           scrolled to its far end, with the line numbers held over the code. -->
      <div
        v-else-if="ready"
        ref="linesBox"
        class="@container"
        :class="!wrap && mode === 'unified' && 'overflow-x-auto overscroll-x-contain'"
        dir="ltr"
      >
        <div
          ref="grid"
          v-split
          class="diff-code relative grid"
          :class="[layout, wrap ? 'diff-wrap' : 'diff-scroll', !wrap && mode === 'unified' && 'w-max min-w-full']"
          :style="digits"
        >
          <SplitDivider v-if="mode === 'split'" />
          <DiffRows
            :rows="rows"
            :mode="mode"
            :wrap="wrap"
            :old="oldTokens"
            :new="newTokens"
            @expand="expand"
            @fold="foldBack"
            @jump="showEnd"
          />
        </div>

        <div
          v-if="!wrap && mode === 'split'"
          ref="bar"
          class="diff-bar sticky bottom-0 z-1 h-3 overflow-x-auto overscroll-x-contain"
          :style="{ ...digits, '--longest-old': longest.old, '--longest-new': longest.new }"
          @scroll="shift"
        >
          <div v-split class="diff-span h-px" />
        </div>
      </div>

      <p v-if="ready?.rewritten" class="border-t border-default px-4 py-2 text-[12px] text-muted">
        {{ t('pull.rewritten') }}
      </p>
    </div>
  </section>
</template>
