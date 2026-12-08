<script setup lang="ts">
// Text the page cuts off with "…" shows whole in a tooltip, wherever it is, once a mouse rests on it or the keyboard
// reaches it. One tooltip for the whole app, placed under the text it shows, so a list of hundreds of rows pays for
// none. Touch shows none, as with every tooltip.
//
// The tooltip lets the mouse through to the page under it. A row's cut text shows from anywhere on the row, and the
// tooltip under the text can cover the row's next line, where the mouse rests: were the mouse on the tooltip, it would
// have left the row, and the tooltip would close, to open again a moment later, and again.
import UTooltip from '@nuxt/ui/components/Tooltip.vue'
import { onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'

import { CUT, isCut, seenText, SHOWS_WHOLE, WHOLE_TEXT_TIP } from '@/components/cut'

const DELAY = 400
// What shows the whole text some other way keeps to it: the browser's own hint, Reka's mark on a tooltip's or a hover
// card's trigger, whose tooltip or card would open over this one (useWholeText swaps in a tooltip's whole text), a
// tooltip's own text, which Nuxt UI cuts, and text marked so.
const SHOWN_ELSEWHERE = `[title], [data-grace-area-trigger], [data-reka-popper-content-wrapper]:has([role="tooltip"]), [${SHOWS_WHOLE}]`

/** The text shown, kept while the tooltip closes so it closes where it was. */
const tip = shallowRef<{ el: HTMLElement; text: string; font: string } | null>(null)
const open = ref(false)
/** The cut text the mouse or the keyboard rests on, until it moves on. */
let resting: { el: HTMLElement; by: 'pointer' | 'focus' } | null = null
let timer = 0

/** The cut text an element is in, or else the first that's cut in the link or button it's in, as a row's. */
function cutIn(target: Element) {
  if (target.closest(SHOWN_ELSEWHERE)) return null
  const own = target.closest<HTMLElement>(CUT)
  if (own) return own
  const holder = target.closest('a, button')
  return holder ? ([...holder.querySelectorAll<HTMLElement>(CUT)].find(isCut) ?? null) : null
}

function rest(el: HTMLElement, by: 'pointer' | 'focus') {
  hide()
  resting = { el, by }
  timer = window.setTimeout(() => {
    // A row's tooltips, drawn as the mouse or the keyboard reaches it, draw what they're on anew, and that has a tooltip
    // of its own: what was cut is gone, or is now in one.
    if (!el.isConnected || !isCut(el) || el.closest(SHOWN_ELSEWHERE)) return
    tip.value = { el, text: seenText(el), font: getComputedStyle(el).fontFamily }
    open.value = !!tip.value.text
  }, DELAY)
}

function hide() {
  clearTimeout(timer)
  open.value = false
  resting = null
}

function onPointerover(event: PointerEvent) {
  const target = event.target
  if (event.pointerType === 'touch' || !(target instanceof Element)) return
  const el = cutIn(target)
  if (el === resting?.el) return
  if (el) rest(el, 'pointer')
  else if (resting?.by === 'pointer') hide()
}
function onPointerout(event: PointerEvent) {
  if (!event.relatedTarget && resting?.by === 'pointer') hide()
}
// Only the keyboard's focus: a click focuses what it clicks too.
function onFocusin(event: FocusEvent) {
  const target = event.target
  if (!(target instanceof HTMLElement) || !target.matches(':focus-visible')) return
  const el = cutIn(target)
  if (el === resting?.el) return
  if (el) rest(el, 'focus')
  else if (resting?.by === 'focus') hide()
}
function onFocusout(event: FocusEvent) {
  if (!event.relatedTarget && resting?.by === 'focus') hide()
}
// Scrolling moves the text from under the mouse. The keyboard's focus stays on it, as when focusing it scrolled it
// into view, and the tooltip follows it.
function onScroll() {
  if (resting?.by === 'pointer') hide()
}

const listeners = [
  ['pointerover', onPointerover],
  ['pointerout', onPointerout],
  ['focusin', onFocusin],
  ['focusout', onFocusout],
  ['pointerdown', hide],
  ['scroll', onScroll],
] as const
onMounted(() => {
  for (const [name, listener] of listeners)
    document.addEventListener(name, listener as EventListener, { passive: true, capture: true })
  window.addEventListener('blur', hide)
})
onBeforeUnmount(() => {
  clearTimeout(timer)
  for (const [name, listener] of listeners)
    document.removeEventListener(name, listener as EventListener, { capture: true })
  window.removeEventListener('blur', hide)
})
</script>

<template>
  <UTooltip
    :open="open"
    :reference="tip?.el"
    :content="{ side: 'bottom', align: 'start', hideWhenDetached: true }"
    :ui="{ content: `${WHOLE_TEXT_TIP.content} pointer-events-none` }"
    @update:open="(value) => value || hide()"
  >
    <template #content="{ ui }">
      <span :class="ui.text({ class: WHOLE_TEXT_TIP.text })" :style="{ fontFamily: tip?.font }">{{ tip?.text }}</span>
    </template>
  </UTooltip>
</template>
