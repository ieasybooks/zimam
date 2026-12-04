<script setup lang="ts">
// Text that copies itself when clicked, or by Enter or Space, and says so where it is, so nothing beside it moves. It
// still selects as any text does: a click that ends with some of it selected copies nothing, so part of a path copies
// the usual way. A touch screen shows no tooltip, so a tap says it in a toast.
import UTooltip from '@nuxt/ui/components/Tooltip.vue'
import { useToast } from '@nuxt/ui/composables'
import { onScopeDispose, ref, useId, useTemplateRef, watch, type Component } from 'vue'
import { useI18n } from 'vue-i18n'

import { useWholeText, WHOLE_TEXT_TIP } from '@/components/cut'

defineOptions({ inheritAttrs: false })
const props = defineProps<{ text: string; label: string; tip?: Component }>()
const { t } = useI18n()
const toast = useToast()
const said = useId()
const wholeTip = useWholeText(useTemplateRef<HTMLElement>('shown'), 'font-mono')

/** How long the text stays green. */
const SHOWN = 1500
const copied = ref(false)
let timer = 0
const done = () => {
  copied.value = false
  clearTimeout(timer)
}
onScopeDispose(done)
// What was copied is said of it alone, not of other text in its place, as the next commit's ID after `]`.
watch(() => props.text, done)

let tapped = false
const noteTap = (event: PointerEvent) => (tapped = event.pointerType === 'touch')

async function take() {
  const touch = tapped
  try {
    await navigator.clipboard.writeText(props.text)
  } catch {
    toast.add({ title: t('copy.failed'), color: 'error', icon: 'i-octicon-alert-16' })
    return
  }
  copied.value = true
  clearTimeout(timer)
  timer = window.setTimeout(() => (copied.value = false), SHOWN)
  if (touch)
    toast.add({
      title: t('copy.copied'),
      description: props.text,
      icon: 'i-octicon-check-16',
      duration: 2000,
      ui: { description: `font-mono ${WHOLE_TEXT_TIP.text}` },
    })
}
function click() {
  if (!getSelection()?.toString()) void take()
}
function press(event: KeyboardEvent) {
  event.preventDefault()
  tapped = false
  void take()
}
</script>

<template>
  <component
    :is="tip ?? UTooltip"
    v-bind="copied ? { text: t('copy.copied') } : wholeTip({ text: label }, text)"
    disable-closing-trigger
  >
    <span
      ref="shown"
      v-bind="$attrs"
      role="button"
      tabindex="0"
      class="cursor-copy rounded-sm focus-ring transition-colors hover:bg-elevated hover:text-highlighted"
      :class="copied && 'text-success! *:text-success!'"
      :aria-describedby="said"
      @pointerdown="noteTap"
      @click="click"
      @keydown.enter="press"
      @keydown.space="press"
    >
      <slot />
    </span>
  </component>
  <span :id="said" class="sr-only">{{ label }}</span>
  <span class="sr-only" aria-live="polite">{{ copied ? t('copy.copied') : '' }}</span>
</template>
