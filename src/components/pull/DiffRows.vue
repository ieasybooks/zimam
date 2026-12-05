<script lang="ts">
import type { Gap, Line, Reveal } from '@/lib/diff'
import type { MoveEnd, MoveMark } from '@/lib/moves'
import type { ReviewThread } from '@/lib/pull'

// A line row is its cells across the grid: a split view's two numbers and two texts, or a unified view's numbers and
// its text. Each text cell carries the threads on its side, for the margin's markers.
export type Cell =
  | {
      kind: 'num'
      key: string
      side?: 'old' | 'new'
      text: string | number
      css: (string | false)[]
      change: boolean
      fresh: boolean
    }
  | { kind: 'text'; key: string; line: Line | null; side?: 'old' | 'new'; css: string; threads: ReviewThread[] }
  /** A move's label, over its first line, or the blank beside it on the other side of a split view. */
  | { kind: 'move'; key: string; side?: 'old' | 'new'; mark: MoveMark | null }
export type Row =
  | { kind: 'line'; key: string; at: number; cells: Cell[]; threads: ReviewThread[] }
  | ({ kind: 'gap'; key: string; heading: string } & Gap)
</script>

<script setup lang="ts">
// A file's diff lines, in the grid FileDiff lays out. Apart from the file's header, so ticking a file viewed or
// folding it redraws the header, not every line.
import UIcon from '@nuxt/ui/components/Icon.vue'
import { useI18n } from 'vue-i18n'

import DiffGap from '@/components/pull/DiffGap.vue'
import ThreadCard from '@/components/pull/ThreadCard.vue'
import type { Token } from '@/lib/highlight'
import { paint } from '@/lib/paint'
import { rtl } from '@/locale'

const props = defineProps<{
  rows: Row[]
  mode: 'split' | 'unified'
  wrap: boolean
  /** Each side's syntax tokens, by line, once highlighted. */
  old: Token[][] | null
  new: Token[][] | null
}>()
const emit = defineEmits<{ expand: [gap: Gap, reveal: Reveal]; jump: [end: MoveEnd] }>()
const { t } = useI18n()

// A move's label names its other end: lines in this file, or a place in another. A move spans 2 lines or more.
const range = (mark: MoveMark) => `${mark.other.from}–${mark.other.to}`
const elsewhere = (mark: MoveMark) => mark.other.path !== mark.here.path
const labelOf = (mark: MoveMark) =>
  `pull.moved.${mark.here.side === 'old' ? 'to' : 'from'}${mark.changed ? 'Changed' : ''}`
// The whole label, for its link: a screen reader that lands on the link hears where it leads and why.
const labelText = (mark: MoveMark) =>
  t(labelOf(mark), {
    where: elsewhere(mark) ? `${mark.other.path}:${range(mark)}` : t('pull.moved.lines', { range: range(mark) }),
  })

const sign = (line: Line | null) => (!line ? '' : line.kind === 'add' ? '+' : line.kind === 'del' ? '−' : ' ')
const tokensOf = (line: Line) => (line.kind === 'del' ? props.old?.[line.old! - 1] : props.new?.[(line.new ?? 0) - 1])
const pieces = (line: Line | null) => (line ? paint(line.text, tokensOf(line), line.words) : [])
</script>

<template>
  <template v-for="row in rows" :key="row.key">
    <DiffGap
      v-if="row.kind === 'gap'"
      :gap="row"
      :heading="row.heading"
      :sticky="!wrap && mode === 'unified'"
      @expand="(reveal) => emit('expand', row, reveal)"
    />

    <template v-else>
      <template v-for="cell in row.cells" :key="cell.key">
        <div
          v-if="cell.kind === 'num'"
          class="diff-num"
          :class="cell.css"
          :data-side="cell.side"
          :data-row="row.at"
          :data-change="cell.change || undefined"
          :data-fresh="cell.fresh || undefined"
        >
          {{ cell.text }}
        </div>
        <div
          v-else-if="cell.kind === 'move'"
          class="diff-move"
          :class="cell.mark ? 'diff-moved' : 'diff-empty'"
          :data-side="cell.side"
          :data-row="row.at"
        >
          <span v-if="cell.mark" class="diff-move-label" :dir="rtl ? 'rtl' : 'ltr'">
            <UIcon name="i-octicon-arrow-switch-16" class="size-4 shrink-0" />
            <!-- In a row, so a long path is cut short rather than the link dropped whole. It's cut at its start, as a
                 right-to-left text is, so the file's name and lines stay. -->
            <i18n-t :keypath="labelOf(cell.mark)" scope="global" tag="span" class="flex min-w-0 gap-[1ch] p-0.5">
              <template #where>
                <button
                  type="button"
                  class="diff-move-link min-w-0 truncate rounded-sm focus-ring transition-colors"
                  :title="labelText(cell.mark)"
                  :aria-label="labelText(cell.mark)"
                  :dir="elsewhere(cell.mark) ? 'rtl' : undefined"
                  @click="emit('jump', cell.mark.other)"
                >
                  <bdi v-if="elsewhere(cell.mark)" dir="ltr">{{ cell.mark.other.path }}:{{ range(cell.mark) }}</bdi>
                  <i18n-t v-else keypath="pull.moved.lines" scope="global">
                    <template #range>
                      <bdi dir="ltr">{{ range(cell.mark) }}</bdi>
                    </template>
                  </i18n-t>
                </button>
              </template>
            </i18n-t>
          </span>
        </div>
        <div v-else class="diff-cell relative" :class="cell.css" :data-side="cell.side" :data-row="row.at">
          <span class="diff-text" :style="cell.side && { '--sx': `var(--sx-${cell.side}, 0px)` }"
            ><span class="diff-sign">{{ sign(cell.line) }}</span
            ><span
              v-for="(piece, index) in pieces(cell.line)"
              :key="index"
              :class="[piece.changed && 'diff-word', piece.italic && 'italic', piece.bold && 'font-medium']"
              :style="piece.color ? { color: piece.color } : undefined"
              >{{ piece.text }}</span
            ><span
              v-if="cell.line?.noEnd"
              role="img"
              class="ms-1.5 inline-flex align-[-2px] text-error"
              :aria-label="t('pull.noEnd')"
              :title="t('pull.noEnd')"
              ><UIcon name="i-octicon-no-entry-16" class="size-3.5" /></span
          ></span>
        </div>
      </template>
      <div
        v-for="thread in row.threads"
        :key="thread.id"
        class="diff-thread px-3 py-3"
        :class="mode === 'unified' && ['col-span-full', !wrap && 'sticky start-0 w-[100cqw]']"
        :data-side="mode === 'split' ? thread.side : undefined"
        :style="mode === 'split' && { gridColumn: thread.side === 'old' ? '1 / 3' : '3 / 5' }"
      >
        <ThreadCard :thread="thread" place="line" :class="mode === 'unified' && 'max-w-3xl'" />
      </div>
    </template>
  </template>
</template>
