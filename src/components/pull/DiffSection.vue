<script setup lang="ts">
// Where a section of a diff read by area starts: its name, and how many files and lines it has.
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

import LineCounts from '@/components/LineCounts.vue'
import AreaMark from '@/components/pull/AreaMark.vue'
import { areaOf, sectionName } from '@/components/pull/areas'
import { formatNumber } from '@/locale'
import type { PullFile, Section } from '@/stores/pull'

const props = defineProps<{ section: Section; files: PullFile[] }>()
const { t } = useI18n()

const size = computed(() => ({
  additions: props.files.reduce((sum, file) => sum + file.additions, 0),
  deletions: props.files.reduce((sum, file) => sum + file.deletions, 0),
}))
</script>

<template>
  <div class="flex h-9 items-center gap-2 border-b border-default bg-muted px-4 text-[12px] sm:px-6">
    <AreaMark :area="areaOf(section)" />
    <h3 class="font-medium text-highlighted">{{ sectionName(section) }}</h3>
    <span class="text-muted">{{ t('pull.filesCount', { n: formatNumber(files.length) }, files.length) }}</span>
    <span class="flex-1" />
    <LineCounts :additions="size.additions" :deletions="size.deletions" />
  </div>
</template>
