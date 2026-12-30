<script setup lang="ts">
// Settings that go together: a card with a line between each, under a heading where they need one.
defineProps<{ title?: string; note?: string }>()
</script>

<template>
  <section class="space-y-2" :aria-label="title">
    <div v-if="title" class="px-1">
      <h4 class="text-sm font-medium text-toned">{{ title }}</h4>
      <p v-if="note" class="mt-0.5 text-xs text-muted">{{ note }}</p>
    </div>
    <div class="divide-y divide-default rounded-lg bg-default ring-1 ring-default ring-inset">
      <slot />
    </div>
  </section>
</template>
