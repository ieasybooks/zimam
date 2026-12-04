<script setup lang="ts">
// The areas' shares of the diff as one thin bar, in the areas' order: each part is a button that narrows the files to
// its area. A diff of files without lines, as images alone, is shared out by its files.
import UTooltip from '@nuxt/ui/components/Tooltip.vue'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

import { areaName } from '@/components/pull/looks'
import { areaColor } from '@/components/pull/looks'
import { formatShare } from '@/locale'
import { counted, shares } from '@/stores/areas'
import { onlyArea, showOnly } from '@/stores/pull'

const { t } = useI18n()

const byLines = computed(() => counted.value.lines > 0)
const parts = computed(() =>
  shares.value
    .map((share) => ({ area: share.area, size: byLines.value ? share.lines : share.files.length }))
    .filter((part) => part.size > 0),
)
const whole = computed(() => parts.value.reduce((sum, part) => sum + part.size, 0))
const shareOf = (size: number) => formatShare(size, whole.value)
</script>

<template>
  <div
    v-if="parts.length"
    class="flex h-4 items-center gap-0.5 pointer-coarse:h-8"
    role="group"
    :aria-label="t(byLines ? 'areas.bar' : 'areas.barByFiles')"
  >
    <UTooltip
      v-for="(part, index) in parts"
      :key="part.area"
      :text="t('areas.share', { area: areaName(part.area), share: shareOf(part.size) })"
    >
      <button
        type="button"
        class="flex h-full min-w-1 basis-0 items-center rounded-xs focus-ring"
        :style="{ flexGrow: part.size }"
        :aria-label="
          t(byLines ? 'areas.shareLabel' : 'areas.shareLabelFiles', {
            area: areaName(part.area),
            share: shareOf(part.size),
          })
        "
        :aria-pressed="onlyArea === part.area"
        @click="showOnly(part.area)"
      >
        <span
          class="h-2 w-full transition-opacity"
          :class="[
            index === 0 && 'rounded-s-full',
            index === parts.length - 1 && 'rounded-e-full',
            onlyArea && onlyArea !== part.area && 'opacity-25',
          ]"
          :style="{ backgroundColor: areaColor(part.area) }"
        />
      </button>
    </UTooltip>
  </div>
</template>
