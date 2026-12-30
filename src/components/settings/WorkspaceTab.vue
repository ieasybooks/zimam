<script setup lang="ts">
// Settings' tab for the workspace open: its name, what it lists, fetching it again and deleting it.
import UButton from '@nuxt/ui/components/Button.vue'
import UInput from '@nuxt/ui/components/Input.vue'
import { useId } from 'vue'
import { useI18n } from 'vue-i18n'

import SettingRow from '@/components/settings/SettingRow.vue'
import SettingsGroup from '@/components/settings/SettingsGroup.vue'
import { deleteWorkspace, reloadWorkspace } from '@/stores/data'
import { activeWorkspace, updateWorkspace } from '@/stores/settings'
import { openSetup, ui } from '@/stores/ui'

const { t } = useI18n()
const nameId = useId()

// An empty name is kept as the first source's name, and spaces around one are dropped. The field then shows the name
// kept, which Vue wouldn't redraw where that's the name the workspace already had.
function rename(id: string, event: Event) {
  const field = event.target as HTMLInputElement
  updateWorkspace(id, { name: field.value })
  field.value = activeWorkspace.value?.name ?? ''
}

async function reload() {
  ui.settingsOpen = false
  await reloadWorkspace()
}

async function remove(name: string) {
  if (!confirm(t('settings.deleteConfirm', { name }))) return
  ui.settingsOpen = false
  await deleteWorkspace()
}
</script>

<template>
  <div v-if="activeWorkspace" class="space-y-6">
    <SettingsGroup>
      <SettingRow :title="t('setup.nameLabel')" :control="nameId">
        <UInput
          :id="nameId"
          :model-value="activeWorkspace.name"
          class="w-56"
          @change="rename(activeWorkspace.id, $event)"
        />
      </SettingRow>
      <SettingRow :title="t('settings.sources')" :note="t('settings.notes.sources')">
        <UButton color="neutral" variant="outline" :label="t('settings.edit')" @click="openSetup('edit')" />
      </SettingRow>
      <SettingRow :title="t('contrib.title')" :note="t('contrib.help')">
        <UButton color="neutral" variant="outline" :label="t('contrib.open')" @click="openSetup('edit', true)" />
      </SettingRow>
    </SettingsGroup>
    <SettingsGroup>
      <SettingRow :title="t('settings.reload')" :note="t('settings.reloadHelp')">
        <UButton
          color="neutral"
          variant="outline"
          icon="i-octicon-sync-16"
          :label="t('settings.reloadButton')"
          @click="reload"
        />
      </SettingRow>
      <SettingRow :title="t('settings.delete')" :note="t('settings.notes.delete')" danger>
        <UButton
          color="error"
          variant="soft"
          icon="i-octicon-trash-16"
          :label="t('settings.deleteButton')"
          @click="remove(activeWorkspace.name)"
        />
      </SettingRow>
    </SettingsGroup>
  </div>
</template>
