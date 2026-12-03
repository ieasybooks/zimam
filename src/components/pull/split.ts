// Where a split view's divider sits: the old side's share of the width the two sides' lines have. One share for every
// file, as the side with the longer lines is mostly the same one through a pull request, kept in this browser.
import { computed, watchEffect, type ObjectDirective } from 'vue'

import { keptNumber } from '@/components/kept'

/** The old side's share: the narrowest either side gets, and the first, an even split. */
export const SPLIT = { min: 0.2, start: 0.5 }

const clamp = (share: number) => Math.min(1 - SPLIT.min, Math.max(SPLIT.min, share))
const kept = keptNumber('zimam:split', SPLIT.start, Number.isFinite)

export const split = computed(() => clamp(kept.value.value))
export const setSplit = (share: number, keep = true) => kept.set(clamp(share), keep)

// The stylesheet's `--split` doesn't inherit, so each element it lays out, a file's grid and the bars under it, sets it
// from the share itself.
const stops = new WeakMap<HTMLElement, () => void>()
export const vSplit: ObjectDirective<HTMLElement> = {
  mounted: (element) =>
    stops.set(
      element,
      watchEffect(() => element.style.setProperty('--split', String(split.value))),
    ),
  unmounted: (element) => stops.get(element)?.(),
}
