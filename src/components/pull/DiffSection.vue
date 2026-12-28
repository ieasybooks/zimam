<script setup lang="ts">
// Where a section of the diff starts: its name, how many files and lines it has, a Viewed button for all its files, and
// for generated files, why they're folded and not counted.
import UButton from '@nuxt/ui/components/Button.vue'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

import LineCounts from '@/components/LineCounts.vue'
import AreaMark from '@/components/pull/AreaMark.vue'
import { areaOf, sectionName } from '@/components/pull/areas'
import ViewedButton from '@/components/pull/ViewedButton.vue'
import { formatNumber } from '@/locale'
import type { PullFile, Section } from '@/stores/pull'

const props = defineProps<{ section: Section; files: PullFile[] }>()
const folded = defineModel<boolean>('folded', { default: false })
const { t } = useI18n()

const size = computed(() => ({
  additions: props.files.reduce((sum, file) => sum + file.additions, 0),
  deletions: props.files.reduce((sum, file) => sum + file.deletions, 0),
}))
</script>

<template>
  <!-- Its end padding is a file header's, so its Viewed button lines up with theirs. -->
  <div class="border-b border-default bg-muted ps-4 pe-3 text-[12px] sm:ps-6 sm:pe-4">
    <div class="flex h-9 items-center gap-2">
      <UButton
        :icon="folded ? 'i-octicon-chevron-right-16' : 'i-octicon-chevron-down-16'"
        color="neutral"
        variant="ghost"
        size="xs"
        class="-ms-2"
        :aria-label="t(folded ? 'pull.unfoldArea' : 'pull.foldArea', { name: sectionName(section) })"
        :aria-expanded="!folded"
        :ui="{ leadingIcon: 'rtl:-scale-x-100' }"
        @click="folded = !folded"
      />
      <AreaMark :area="areaOf(section)" />
      <h3 class="text-[13px] font-medium text-highlighted">{{ sectionName(section) }}</h3>
      <span class="text-muted">{{ t('pull.filesCount', { n: formatNumber(files.length) }, files.length) }}</span>
      <span class="flex-1" />
      <LineCounts :additions="size.additions" :deletions="size.deletions" />
      <ViewedButton :files="files" :aria-label="t('pull.folderViewed', { name: sectionName(section) })" />
    </div>
    <p v-if="section === 'generated'" class="-mt-1.5 pb-2 text-muted">{{ t('pull.generatedNote') }}</p>
  </div>
</template>
