<script setup lang="ts">
// Settings' first tab: Zimam's language and theme, the settings as a file, and installing Zimam.
import UButton from '@nuxt/ui/components/Button.vue'
import { useToast } from '@nuxt/ui/composables'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

import { choosing } from '@/components/settings/choices'
import SettingChoice from '@/components/settings/SettingChoice.vue'
import SettingRow from '@/components/settings/SettingRow.vue'
import SettingsGroup from '@/components/settings/SettingsGroup.vue'
import { languageName } from '@/locale'
import { install, installed, installPrompt, manualInstall } from '@/pwa'
import { exportSettings, importSettings } from '@/stores/settings'
import { LOCALES, THEMES } from '@/types'

const { t } = useI18n()
const toast = useToast()

const language = computed(() => choosing('locale', LOCALES, languageName))
const theme = computed(() => choosing('theme', THEMES, (value) => t(`settings.themes.${value}`)))

function download() {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([exportSettings()], { type: 'application/json' }))
  link.download = 'zimam-settings.json'
  link.click()
  URL.revokeObjectURL(link.href)
}

async function upload(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  try {
    importSettings(await file.text())
    toast.add({ title: t('settings.imported'), icon: 'i-octicon-check-16' })
  } catch {
    toast.add({ title: t('settings.importFailed'), color: 'error', icon: 'i-octicon-alert-16' })
  }
}
</script>

<template>
  <div class="space-y-6">
    <SettingsGroup>
      <SettingChoice :title="t('settings.language')" :note="t('settings.notes.language')" :setting="language" />
      <SettingChoice :title="t('settings.theme')" :note="t('settings.notes.theme')" :setting="theme" />
    </SettingsGroup>
    <SettingsGroup :title="t('settings.data')">
      <SettingRow :title="t('settings.backup')" :note="t('settings.exportHelp')">
        <UButton
          color="neutral"
          variant="outline"
          icon="i-octicon-download-16"
          :label="t('settings.export')"
          @click="download"
        />
        <UButton
          as="label"
          color="neutral"
          variant="outline"
          icon="i-octicon-upload-16"
          class="focus-within:outline-2 focus-within:outline-primary"
        >
          {{ t('settings.import') }}
          <input type="file" accept="application/json" class="sr-only" @change="upload" />
        </UButton>
      </SettingRow>
    </SettingsGroup>
    <SettingsGroup v-if="!installed && (installPrompt || manualInstall)" :title="t('settings.app')">
      <SettingRow :title="t('settings.install')" :note="t('settings.installHelp')">
        <UButton
          v-if="installPrompt"
          color="neutral"
          variant="outline"
          icon="i-octicon-download-16"
          :label="t('settings.install')"
          @click="install"
        />
        <p v-else class="text-sm">{{ t(`settings.installVia.${manualInstall}`) }}</p>
      </SettingRow>
    </SettingsGroup>
  </div>
</template>
