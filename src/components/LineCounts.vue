<script setup lang="ts">
// Lines added and removed, as `+12 −3`.
import { formatNumber } from '@/locale'

defineProps<{ additions: number; deletions: number }>()
</script>

<template>
  <!-- The figures read left to right, inside a box that takes the page's direction: the spacing a row gives it lands on
       the side it means in Arabic too. -->
  <span class="font-mono tabular-nums"
    ><span dir="ltr"
      ><span class="text-success">+{{ formatNumber(additions) }}</span>
      <span class="ms-1 text-error">−{{ formatNumber(deletions) }}</span></span
    ></span
  >
</template>
