<script setup lang="ts">
// Says the tree and the diff show only one area's files, and shows them all again.
import UIcon from '@nuxt/ui/components/Icon.vue'
import UTooltip from '@nuxt/ui/components/Tooltip.vue'
import { useTemplateRef } from 'vue'
import { useI18n } from 'vue-i18n'

import { useWholeText } from '@/components/cut'
import { kbds } from '@/components/keys'
import { areaName } from '@/components/pull/looks'
import { areaColor } from '@/components/pull/looks'
import { onlyArea } from '@/stores/pull'

const { t } = useI18n()
const tip = useWholeText(useTemplateRef<HTMLElement>('name'))
</script>

<template>
  <UTooltip v-if="onlyArea" v-bind="tip({ text: t('areas.all'), kbds: kbds('widen') }, areaName(onlyArea))">
    <button
      type="button"
      class="tap inline-flex h-6 max-w-44 min-w-0 shrink items-center gap-1.5 rounded-md bg-elevated ps-2 pe-1 text-[12px] text-highlighted ring-1 ring-accented focus-ring transition-colors ring-inset hover:bg-accented"
      :aria-label="`${areaName(onlyArea)}. ${t('areas.all')}`"
      @click="onlyArea = null"
    >
      <span class="swatch" :style="{ '--swatch': areaColor(onlyArea) }" />
      <span ref="name" class="truncate">{{ areaName(onlyArea) }}</span>
      <UIcon name="i-octicon-x-16" class="size-3.5 shrink-0 text-muted" />
    </button>
  </UTooltip>
</template>
