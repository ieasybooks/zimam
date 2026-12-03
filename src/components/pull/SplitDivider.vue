<script setup lang="ts">
// The divider between a split view's sides, on the edge of the new side's numbers in a file's grid. It moves in every
// file at once, and a double click splits the sides evenly again.
import { useI18n } from 'vue-i18n'

import DragEdge, { type EdgeKey } from '@/components/DragEdge.vue'
import { setSplit, SPLIT, split } from '@/components/pull/split'

const { t } = useI18n()

// The grid reads left to right in either direction of writing, so a move to the right widens the old side, by its
// share of the width the sides have.
function grab(edge: HTMLElement) {
  const [, old = 0, , next = 0] = getComputedStyle(edge.parentElement!).gridTemplateColumns.split(' ').map(parseFloat)
  const from = split.value
  return (dx: number, done: boolean) => setSplit(from + dx / (old + next), done)
}

function press(key: EdgeKey, big: boolean) {
  const by = big ? 0.1 : 0.02
  setSplit({ ArrowRight: split.value + by, ArrowLeft: split.value - by, Home: SPLIT.min, End: 1 - SPLIT.min }[key])
}

const percent = (share: number) => Math.round(share * 100)
</script>

<template>
  <DragEdge
    class="z-2 col-3"
    :label="t('pull.splitResize')"
    :min="percent(SPLIT.min)"
    :max="percent(1 - SPLIT.min)"
    :now="percent(split)"
    :grab="grab"
    :press="press"
    @dblclick="setSplit(SPLIT.start)"
  />
</template>
