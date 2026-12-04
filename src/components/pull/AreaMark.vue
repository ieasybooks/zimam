<script setup lang="ts">
// An area's mark: a small square in its color, or an empty one for files left out of the areas, as generated ones.
import { areaColor } from '@/components/pull/looks'
import type { Area } from '@/types'

defineProps<{ area: Area | null }>()
</script>

<template>
  <span v-if="area" class="swatch" :style="{ '--swatch': areaColor(area) }" />
  <span v-else class="size-2 shrink-0 rounded-[2px] ring-1 ring-(--ui-border-accented) ring-inset" />
</template>
