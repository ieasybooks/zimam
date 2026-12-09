<script setup lang="ts">
// The Viewed button of a file, or of many all at once: a diff area's, or all the diff shows.
import UIcon from '@nuxt/ui/components/Icon.vue'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

import { tickLook } from '@/components/pull/looks'
import { tickInPlace } from '@/components/pull/navigation'
import { canTick, viewedPressed, type PullFile } from '@/stores/pull'

const props = defineProps<{ files: PullFile[] }>()
const { t } = useI18n()

// Computed, so a tick on another file, which reads every file again, redraws only the buttons it changes.
const pressed = computed(() => viewedPressed(props.files))
const viewed = computed(() => pressed.value === true)
const tickable = computed(() => canTick(props.files))
</script>

<template>
  <button
    type="button"
    class="tap inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-[12px] ring-1 transition-colors ring-inset disabled:opacity-50"
    :class="
      viewed
        ? 'bg-elevated text-highlighted ring-accented'
        : 'bg-default text-toned ring-default enabled:hover:bg-elevated enabled:hover:text-highlighted'
    "
    :aria-pressed="pressed"
    :disabled="!tickable"
    @click="tickInPlace(files)"
  >
    <UIcon :name="tickLook(viewed).icon" class="size-4" :class="tickLook(viewed).color" />
    <span class="max-sm:sr-only">{{ t('pull.viewed') }}</span>
  </button>
</template>
