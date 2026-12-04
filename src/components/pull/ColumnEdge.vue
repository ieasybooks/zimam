<script setup lang="ts">
// The edge between the side column and the diff. Dragging it sets the column's width; dragging well past the
// narrowest folds the column away, and dragging back out brings it back. A double click goes back to the first width.
import { useI18n } from 'vue-i18n'

import DragEdge, { type EdgeKey } from '@/components/DragEdge.vue'
import { COLUMN, columnOpen, columnWidth, setColumn, widest } from '@/components/pull/column'
import { rtl } from '@/locale'

const { t } = useI18n()

// Toward the diff widens the column, in either direction of writing.
const towardDiff = () => (rtl.value ? -1 : 1)

function grab() {
  const sign = towardDiff()
  const from = columnOpen.value ? columnWidth.value : 0
  const before = columnWidth.value
  return (dx: number, done: boolean) => {
    const width = from + dx * sign
    columnOpen.value = width >= COLUMN.fold
    if (columnOpen.value) setColumn(width, done)
    // Folded by dragging, it opens again at the width it had.
    else if (done) setColumn(before)
  }
}

function press(key: EdgeKey, big: boolean) {
  const by = (big ? 64 : 16) * towardDiff()
  const width = columnOpen.value ? columnWidth.value : 0
  const moves = { ArrowRight: width + by, ArrowLeft: width - by, Home: COLUMN.min, End: widest.value }
  columnOpen.value = true
  setColumn(moves[key])
}

function reset() {
  columnOpen.value = true
  setColumn(COLUMN.start)
}
</script>

<template>
  <div class="relative z-30 w-0 shrink-0">
    <DragEdge
      :label="t('pull.panel.resize')"
      :min="COLUMN.min"
      :max="widest"
      :now="columnOpen ? columnWidth : COLUMN.min"
      :grab="grab"
      :press="press"
      @dblclick="reset"
    />
  </div>
</template>
