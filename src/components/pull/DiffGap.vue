<script setup lang="ts">
// Unchanged lines a diff hides between its changes: arrows show a few of them, the button all, and the lines shown
// fold back from the bar they were shown from. After them, what the lines below are in, as a patch names it after its
// `@@ … @@`. A long pull request has hundreds of gaps, so each draws its arrows' tooltips only once it's pointed at or
// focused, as a file's header does.
import UButton from '@nuxt/ui/components/Button.vue'
import UIcon from '@nuxt/ui/components/Icon.vue'
import { computed, nextTick, useTemplateRef, type ShallowRef } from 'vue'
import { useI18n } from 'vue-i18n'

import { useArming } from '@/components/armed'
import { keepOnScreen } from '@/components/pull/scroller'
import { arrowsOf, GAP_STEP, type Fold, type Gap, type Reveal } from '@/lib/diff'
import { formatNumber } from '@/locale'

const props = defineProps<{
  gap: Gap
  /** The method, class or heading the lines below are in, or nothing. */
  heading: string
  /** Kept to the visible width of a unified diff that scrolls sideways. */
  sticky: boolean
}>()
const emit = defineEmits<{ expand: [reveal: Reveal]; fold: [fold: Fold] }>()
const { t } = useI18n()
const root = useTemplateRef<HTMLElement>('root')
const showAll = useTemplateRef<HTMLButtonElement>('showAll')
const foldBack = useTemplateRef<HTMLButtonElement>('foldBack')
const { tip, arming } = useArming(root)

const ARROWS = {
  below: { icon: 'i-octicon-fold-down-16', text: 'pull.expandDown' },
  above: { icon: 'i-octicon-fold-up-16', text: 'pull.expandUp' },
} as const
const textOf = (arrow: keyof typeof ARROWS) => t(ARROWS[arrow].text, { n: formatNumber(GAP_STEP) }, GAP_STEP)
const TEXT_BUTTON =
  'inline-flex shrink-0 items-center gap-1.5 px-2 whitespace-nowrap transition-colors hover:text-highlighted'

const hidden = computed(() => props.gap.to - props.gap.from)
const shown = computed(() => props.gap.fold?.shown ?? 0)

// A button that goes with its work, as Show all once all shows, takes the keyboard's focus with it to the page: it goes
// to the button that undoes the work.
async function act(work: () => unknown, undo: Readonly<ShallowRef<HTMLElement | null>>) {
  const had = root.value?.contains(document.activeElement)
  await work()
  await nextTick()
  if (had && !root.value?.contains(document.activeElement)) undo.value?.focus()
}
const expand = (reveal: Reveal) => act(() => emit('expand', reveal), foldBack)
const fold = (folding: Fold) => act(() => keepOnScreen(root.value!, () => emit('fold', folding)), showAll)
</script>

<template>
  <!-- Over a split view's divider, so a click on the gap's buttons doesn't start a drag. -->
  <div
    ref="root"
    v-bind="arming"
    class="z-3 col-span-full flex h-8 items-center gap-1 bg-muted text-[12px] text-muted"
    :class="sticky ? 'sticky start-0 w-[100cqw]' : 'relative'"
  >
    <component :is="tip" v-for="arrow in arrowsOf(gap)" :key="arrow" :text="textOf(arrow)">
      <UButton
        :icon="ARROWS[arrow].icon"
        color="neutral"
        variant="ghost"
        size="xs"
        :aria-label="textOf(arrow)"
        @click="expand(arrow)"
      />
    </component>
    <button v-if="hidden" ref="showAll" type="button" :class="TEXT_BUTTON" @click="expand('all')">
      <UIcon name="i-octicon-unfold-16" class="size-4" />
      {{ t('pull.hiddenLines', { n: formatNumber(hidden) }, hidden) }}
    </button>
    <button v-if="gap.fold && shown" ref="foldBack" type="button" :class="TEXT_BUTTON" @click="fold(gap.fold)">
      <UIcon name="i-octicon-fold-16" class="size-4" />
      {{ t('pull.foldLines', { n: formatNumber(shown) }, shown) }}
    </button>
    <span v-if="heading" class="min-w-0 truncate border-s border-default px-3 text-toned">{{ heading }}</span>
  </div>
</template>
