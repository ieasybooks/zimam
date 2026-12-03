// The side column, on a wide screen: open or folded, and its width. One width for every part, so the diff stays put
// when the part changes, kept in this browser.
import { computed, ref } from 'vue'

import { keptNumber } from '@/components/kept'

/** The column's widths; the strip of part icons beside it; and dragging its edge below `fold` folds it. */
export const COLUMN = { min: 240, start: 384, strip: 48, fold: 160 }

export const columnOpen = ref(true)

const windowWidth = ref(innerWidth)
addEventListener('resize', () => (windowWidth.value = innerWidth))

/** The diff keeps at least half of the room it shares with the column. */
export const widest = computed(() => Math.max(COLUMN.min, Math.floor((windowWidth.value - COLUMN.strip) / 2)))
const clamp = (width: number) => Math.round(Math.min(widest.value, Math.max(COLUMN.min, width)))

const wanted = keptNumber('zimam:pull-column', COLUMN.start, (width) => width >= COLUMN.min)
export const columnWidth = computed(() => clamp(wanted.value.value))

/** Sets the width, within its limits. */
export const setColumn = (width: number, keep = true) => wanted.set(clamp(width), keep)
