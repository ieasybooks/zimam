<script setup lang="ts">
// A page's header that folds to a thin row as soon as the diff is scrolled, and comes back at the top of the diff. The
// pull request's and the comparison's: each gives what it says in full, and for its thin row its state, a title
// that unfolds it, and what goes at its end.
import UIcon from '@nuxt/ui/components/Icon.vue'
import UTooltip from '@nuxt/ui/components/Tooltip.vue'
import { onBeforeUnmount, ref, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'

import { easeOut } from '@/components/motion'
import { scrolledBySelf } from '@/components/pull/navigation'
import { scroller } from '@/components/pull/scroller'
import StatePill from '@/components/pull/StatePill.vue'

/** `state`: how the page's state looks, and its words, which the thin row shows as an icon. */
defineProps<{ state: { look: { icon: string; color: string; pill: string }; text: string } }>()
defineSlots<{ default(): unknown; title(): unknown; end(): unknown }>()
const { t } = useI18n()

const root = useTemplateRef<HTMLElement>('root')
const full = useTemplateRef<HTMLElement>('full')
const thinRow = useTemplateRef<HTMLElement>('thinRow')
const thin = () => thinRow.value?.offsetHeight ?? 0
const MOVE_MS = 300
// Asked back by hand, the details fold again once the diff has moved on this far from where they were asked.
const PAST_ASKED = 48
// The diff stays this much scrolled while the header is folded: at its very top, scrolling it up would send no scroll
// to bring the details back by.
const KEPT = 1
const folded = ref(false)
// The header folds once the diff is scrolled past this: its top, or a little past where the details were asked back.
let foldsPast = 0
let moving = false
let frame = 0

/**
 * Moves the header to a height. `steady`: the diff scrolls by what the header gives or takes each frame, so its lines
 * stay where they are on screen while everything around them moves. Near the diff's top there's too little above to
 * scroll back by, so folding there spends the reader's scroll on the header first, and the lines move up with it.
 */
function move(to: number, steady: boolean, done?: () => void) {
  const box = root.value
  if (!box) return
  cancelAnimationFrame(frame)
  const from = box.offsetHeight
  const ease = easeOut()
  // The clock starts at the first frame: a frame's time can come before this call.
  let start: number | null = null
  let last = from
  moving = true
  const step = (time: number) => {
    start ??= time
    const progress = Math.min(1, (time - start) / MOVE_MS)
    const height = Math.round(from + (to - from) * ease(progress))
    box.style.height = `${height}px`
    if (steady && scroller.value) scroller.value.scrollTop -= last - height
    last = height
    if (progress < 1) {
      frame = requestAnimationFrame(step)
      return
    }
    moving = false
    done?.()
  }
  frame = requestAnimationFrame(step)
}

function fold(steady: boolean) {
  folded.value = true
  foldsPast = 0
  move(thin(), steady, () => {
    const box = scroller.value
    if (box && box.scrollTop < KEPT) box.scrollTop = KEPT
  })
}
function unfold(steady: boolean, done?: () => void) {
  folded.value = false
  move(full.value?.offsetHeight ?? thin(), steady, () => {
    // Unfolded, the header takes its own height again, as the window's width changes it.
    root.value?.style.removeProperty('height')
    done?.()
  })
}

function follow() {
  const box = scroller.value
  if (!box || moving) return
  const top = box.scrollTop
  // A jump to a file or a thread moves the diff on its own: that may fold the header, never bring it back.
  const self = scrolledBySelf()
  if (folded.value) {
    if (top > 0) return
    // At the diff's top the details come back, unless a jump took it there: then it stays folded, with the diff kept
    // scrolled as folding keeps it, so scrolling up still brings them back.
    if (self && box.scrollHeight - box.clientHeight >= KEPT) box.scrollTop = KEPT
    else unfold(false)
    return
  }
  if (top <= 0) foldsPast = 0
  // A diff that would fit whole in the room folding gives it stays as it is: it couldn't be scrolled back up to bring
  // the details back.
  const room = box.scrollHeight - box.clientHeight - ((full.value?.offsetHeight ?? 0) - thin())
  if (top > foldsPast && room >= KEPT) fold(!self)
}
watch(
  scroller,
  (box, before) => {
    before?.removeEventListener('scroll', follow)
    box?.addEventListener('scroll', follow, { passive: true })
  },
  { immediate: true },
)
/** The details asked back by hand, from the thin row: the code stays where it is, or at the diff's top, stays there. */
function expand() {
  const top = scroller.value?.scrollTop ?? 0
  unfold(top > KEPT, () => (foldsPast = (scroller.value?.scrollTop ?? 0) + PAST_ASKED))
}

onBeforeUnmount(() => {
  cancelAnimationFrame(frame)
  scroller.value?.removeEventListener('scroll', follow)
})
</script>

<template>
  <div class="shrink-0 border-b border-default">
    <div ref="root" class="relative overflow-hidden">
      <div
        ref="full"
        class="px-4 py-3 transition-opacity sm:px-6"
        :class="folded ? 'opacity-0 duration-150' : 'duration-300'"
        :inert="folded"
      >
        <slot />
      </div>

      <div
        ref="thinRow"
        class="absolute inset-x-0 top-0 flex h-9 items-center gap-2 px-4 transition-opacity sm:px-6"
        :class="folded ? 'delay-100 duration-300' : 'pointer-events-none opacity-0 duration-150'"
        :inert="!folded"
      >
        <StatePill :look="state.look" :text="state.text" thin />
        <p class="min-w-0 flex-1 text-[14px] font-medium text-highlighted">
          <UTooltip :text="t('pull.showDetails')">
            <button
              type="button"
              class="group flex max-w-full items-center gap-1.5 rounded-sm text-start"
              @click="expand"
            >
              <slot name="title" />
              <UIcon
                name="i-octicon-chevron-down-16"
                class="size-4 shrink-0 text-muted transition-colors group-hover:text-highlighted"
              />
            </button>
          </UTooltip>
        </p>
        <slot name="end" />
      </div>
    </div>
  </div>
</template>
