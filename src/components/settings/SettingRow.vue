<script setup lang="ts">
// One setting in Settings: its name and what it does, and its control beside them, or under them where there isn't
// room. Where the control is one field or switch, `control` is its id, and the name is its label: a click on the name
// works it too, as on a phone the switch alone is a small mark to hit.
defineProps<{ title: string; note?: string; danger?: boolean; control?: string }>()
</script>

<template>
  <div class="@container/row px-4 py-3">
    <div
      class="flex flex-col gap-2 @min-[28rem]/row:grid @min-[28rem]/row:grid-cols-[minmax(0,1fr)_auto] @min-[28rem]/row:items-center @min-[28rem]/row:gap-6"
    >
      <div class="min-w-0">
        <component
          :is="control ? 'label' : 'p'"
          :for="control"
          class="block text-sm font-medium"
          :class="danger ? 'text-error' : 'text-highlighted'"
          >{{ title }}</component
        >
        <p v-if="note" class="mt-0.5 text-xs text-pretty text-muted">{{ note }}</p>
      </div>
      <div class="flex min-w-0 flex-wrap items-center gap-2 @min-[28rem]/row:justify-end">
        <slot />
      </div>
    </div>
  </div>
</template>
