<script setup lang="ts">
// What a rule's value shows as beside its name: an area's swatch, or else its icon.
import UIcon from '@nuxt/ui/components/Icon.vue'

import { areaColor } from '@/components/pull/looks'
import { iconOf } from '@/components/rules'
import type { Does } from '@/types'

defineProps<{ does: Does }>()
</script>

<template>
  <span v-if="does.kind === 'area'" class="swatch" :style="{ '--swatch': areaColor(does.value) }" />
  <UIcon v-else :name="iconOf(does)" class="size-3.5 shrink-0 text-muted" />
</template>
