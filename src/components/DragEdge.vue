<script setup lang="ts">
// An edge between two parts that share a width, as the side column and the diff, or a split view's two sides. A pointer
// drags it, and the arrows move it while it has the focus, by bigger steps with Shift. Held with another key, the
// arrows are the browser's: Alt+← goes back.
import { onScopeDispose, ref } from 'vue'

import { modified } from '@/components/keys'

export type EdgeKey = 'ArrowLeft' | 'ArrowRight' | 'Home' | 'End'
const KEYS: string[] = ['ArrowLeft', 'ArrowRight', 'Home', 'End'] satisfies EdgeKey[]

const props = defineProps<{
  label: string
  min: number
  max: number
  now: number
  /** At a drag's start: what moving the pointer `dx` to the right does, and letting it go there. */
  grab: (edge: HTMLElement) => (dx: number, done: boolean) => void
  /** What a key does, by a bigger step with Shift. */
  press: (key: EdgeKey, big: boolean) => void
}>()

// While a drag lasts, the whole page shows the cursor and selects no text, wherever the pointer strays.
const dragging = ref(false)
function hold(on: boolean) {
  dragging.value = on
  document.documentElement.style.cursor = on ? 'col-resize' : ''
  document.documentElement.style.userSelect = on ? 'none' : ''
}

// The window hears the pointer: an edge taken off the page mid-drag, as when its file is read anew, loses the capture
// and with it the release. The drag ends with it then, where the pointer was. Another finger on a touch screen isn't
// the drag's, and a cancel ends it where the pointer last moved: browsers differ on where they say a cancel is.
let release: (() => void) | null = null
function drag(event: PointerEvent) {
  if (event.button !== 0 || release) return
  event.preventDefault()
  const edge = event.currentTarget as HTMLElement
  const id = event.pointerId
  edge.setPointerCapture(id)
  const to = props.grab(edge)
  const from = event.clientX
  let at = from
  let frame = 0
  const move = (moved: PointerEvent) => {
    if (moved.pointerId !== id) return
    at = moved.clientX
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(() => to(at - from, false))
  }
  const end = (ended?: PointerEvent) => {
    if (ended && ended.pointerId !== id) return
    if (ended?.type === 'pointerup') at = ended.clientX
    cancelAnimationFrame(frame)
    removeEventListener('pointermove', move)
    removeEventListener('pointerup', end)
    removeEventListener('pointercancel', end)
    release = null
    hold(false)
    to(at - from, true)
  }
  addEventListener('pointermove', move)
  addEventListener('pointerup', end)
  addEventListener('pointercancel', end)
  release = end
  hold(true)
}
onScopeDispose(() => release?.())

function key(event: KeyboardEvent) {
  if (modified(event) || !KEYS.includes(event.key)) return
  event.preventDefault()
  props.press(event.key as EdgeKey, event.shiftKey)
}
</script>

<template>
  <div
    role="separator"
    aria-orientation="vertical"
    tabindex="0"
    :aria-label="label"
    :aria-valuemin="min"
    :aria-valuemax="max"
    :aria-valuenow="now"
    class="group absolute inset-y-0 -start-1 w-2 cursor-col-resize touch-none outline-none"
    @pointerdown="drag"
    @keydown="key"
  >
    <span
      class="absolute inset-y-0 start-[3px] w-0.5 bg-primary transition-opacity group-focus-visible:opacity-100"
      :class="dragging ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 group-hover:delay-150'"
    />
  </div>
</template>
