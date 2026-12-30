<script setup lang="ts">
// A changed image or video: the old one beside the new one, or the one a file adds or removes alone. Old on the left
// and new on the right, as in a split diff, whichever way the page reads.
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

import MediaFrame from '@/components/pull/MediaFrame.vue'
import type { Picture } from '@/lib/media'
import { formatList } from '@/locale'

const props = defineProps<{ old: Picture | null; new: Picture | null; name: string }>()
const { t } = useI18n()

interface Shown {
  key: string
  picture: Picture
  label: string | null
  tone: 'add' | 'del' | null
}
const shown = computed((): Shown[] => {
  const { old, new: next } = props
  // Renamed or copied with the same bytes, it shows once.
  if (old && next && old.id === next.id) return [{ key: 'same', picture: next, label: null, tone: null }]
  const both = !!old && !!next
  return [
    ...(old ? [{ key: 'old', picture: old, label: both ? t('pull.media.before') : null, tone: 'del' as const }] : []),
    ...(next ? [{ key: 'new', picture: next, label: both ? t('pull.media.after') : null, tone: 'add' as const }] : []),
  ]
})
</script>

<template>
  <div
    class="grid items-start justify-items-center gap-x-6 gap-y-4 p-4"
    :class="shown.length > 1 && 'sm:grid-cols-2'"
    dir="ltr"
  >
    <MediaFrame
      v-for="each in shown"
      :key="each.key"
      :picture="each.picture"
      :label="each.label"
      :tone="each.tone"
      :name="each.label ? formatList([name, each.label]) : name"
    />
  </div>
</template>
