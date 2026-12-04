<script setup lang="ts">
// A file's tag over its diff, which opens the card for how Zimam reads it. It marks long lines the reader's rule makes
// read otherwise than Settings' Long lines.
import UIcon from '@nuxt/ui/components/Icon.vue'

import { placeName } from '@/components/pull/areas'
import { tagOf } from '@/components/pull/fileCard'
import { areaColor } from '@/components/pull/looks'
import { iconOf } from '@/components/rules'
import type { Placed } from '@/lib/areas'
import type { LongLines } from '@/types'

defineProps<{ path: string; place: Placed; lines: LongLines | null }>()
</script>

<template>
  <button
    v-bind="tagOf(path, place, lines)"
    class="tap tag gap-1.5 focus-ring transition-colors hover:text-highlighted"
  >
    <span v-if="place.area" class="swatch" :style="{ '--swatch': areaColor(place.area) }" />
    <span class="max-sm:sr-only">{{ placeName(place) }}</span>
    <UIcon v-if="lines" :name="iconOf({ kind: 'lines', value: lines })" class="-me-0.5 size-3.5 text-muted" />
  </button>
</template>
