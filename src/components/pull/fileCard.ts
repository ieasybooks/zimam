// The card on a file that says how Zimam reads it, and the file's tag, beside its diff or in the tree, which opens it.
import { shallowRef, watch } from 'vue'

import { placeName, reasonOf } from '@/components/pull/areas'
import type { Placed } from '@/lib/areas'
import { i18n } from '@/locale'
import { openSubjectKey } from '@/stores/view'
import type { LongLines } from '@/types'

/** The file whose card is open, and what it opened from, which it shows beside. One card for the page. */
export const fileCard = shallowRef<{ path: string; anchor: HTMLElement } | null>(null)
watch(openSubjectKey, () => (fileCard.value = null))

const TAG = 'data-file-tag'

// What a tag says beyond its area: how the file's long lines read, when a rule makes them read otherwise.
const linesSaid = (lines: LongLines | null) => (lines ? i18n.global.t(`rules.marked.${lines}`) : '')

/**
 * What makes a button a file's tag: its name for a screen reader, whether its card is open, and the click that opens
 * the card beside it, or closes it when it's this file's already.
 */
export const tagOf = (path: string, place: Placed, lines: LongLines | null = null) => ({
  type: 'button' as const,
  [TAG]: '',
  'aria-label': i18n.global.t('rules.tagLabel', { tag: placeName(place) + linesSaid(lines) }),
  'aria-expanded': fileCard.value?.path === path,
  onClick: (event: MouseEvent) => {
    fileCard.value = fileCard.value?.path === path ? null : { path, anchor: event.currentTarget as HTMLElement }
  },
})

/** A tag's tooltip: why the file is in its area, or out of them, and how a rule makes its long lines read. */
export const tagTip = (place: Placed, lines: LongLines | null) => reasonOf(place) + linesSaid(lines)

/** Whether a click is on a file's tag, which opens its own card. */
export const onTag = (target: EventTarget | null) => target instanceof Element && !!target.closest(`[${TAG}]`)
