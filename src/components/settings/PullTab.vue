<script setup lang="ts">
// Settings' tab for pull requests: how their changes and comments read.
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

import { choosing } from '@/components/settings/choices'
import SettingChoice from '@/components/settings/SettingChoice.vue'
import SettingsGroup from '@/components/settings/SettingsGroup.vue'
import { BOT_POSTS, DIFF_VIEWS, FILE_MODES, LONG_LINES } from '@/types'

const { t } = useI18n()

const rows = computed(() => [
  {
    key: 'diffView',
    title: t('settings.pull.diffView.title'),
    note: t('settings.notes.diffView'),
    setting: choosing('diffView', DIFF_VIEWS, (value) => t(`pull.views.${value}`)),
  },
  {
    key: 'files',
    title: t('settings.pull.files.title'),
    note: t('settings.notes.files'),
    setting: choosing('files', FILE_MODES, (value) => t(`pull.modes.${value}`)),
  },
  {
    key: 'longLines',
    title: t('settings.pull.longLines.title'),
    note: t('settings.notes.longLines'),
    setting: choosing('longLines', LONG_LINES, (value) => t(`settings.pull.longLines.${value}`)),
  },
  {
    key: 'bots',
    title: t('settings.pull.bots.title'),
    note: t('settings.notes.bots'),
    setting: choosing('bots', BOT_POSTS, (value) => t(`settings.pull.bots.${value}`)),
  },
])
</script>

<template>
  <SettingsGroup>
    <SettingChoice v-for="row in rows" :key="row.key" :title="row.title" :note="row.note" :setting="row.setting" />
  </SettingsGroup>
</template>
