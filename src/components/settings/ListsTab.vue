<script setup lang="ts">
// Settings' tab for lists: how close their rows sit, and what each row shows.
import USwitch from '@nuxt/ui/components/Switch.vue'
import { computed, useId } from 'vue'
import { useI18n } from 'vue-i18n'

import { choosing } from '@/components/settings/choices'
import SettingChoice from '@/components/settings/SettingChoice.vue'
import SettingRow from '@/components/settings/SettingRow.vue'
import SettingsGroup from '@/components/settings/SettingsGroup.vue'
import { settings } from '@/stores/settings'
import { DENSITIES, ROW_PARTS } from '@/types'

const { t } = useI18n()

const id = useId()
const density = computed(() => choosing('density', DENSITIES, (value) => t(`settings.densities.${value}`)))
</script>

<template>
  <div class="space-y-6">
    <SettingsGroup>
      <SettingChoice :title="t('settings.density')" :note="t('settings.notes.density')" :setting="density" />
    </SettingsGroup>
    <SettingsGroup :title="t('settings.rows')" :note="t('settings.notes.rows')">
      <SettingRow v-for="part in ROW_PARTS" :key="part" :title="t(`settings.parts.${part}`)" :control="`${id}-${part}`">
        <USwitch :id="`${id}-${part}`" v-model="settings.show[part]" :ui="{ base: 'tap' }" />
      </SettingRow>
    </SettingsGroup>
  </div>
</template>
