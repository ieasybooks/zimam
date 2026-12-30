<script setup lang="ts">
// A setting picked from a few choices, as a row of Settings.
import ChoiceGroup from '@/components/ChoiceGroup.vue'
import type { Choosing } from '@/components/settings/choices'
import SettingRow from '@/components/settings/SettingRow.vue'

defineProps<{ title: string; note?: string; setting: Choosing }>()
</script>

<template>
  <SettingRow :title="title" :note="note">
    <ChoiceGroup :label="title" :choices="setting.choices" :picked="setting.picked" @pick="setting.pick" />
  </SettingRow>
</template>
