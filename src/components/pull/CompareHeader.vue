<script setup lang="ts">
// Two branches compared: which, how far apart, their size without generated files, the head's checks, and the way to
// open their pull request, or to review the one someone opened. Folds as the pull request's header does.
import UButton from '@nuxt/ui/components/Button.vue'
import UIcon from '@nuxt/ui/components/Icon.vue'
import USkeleton from '@nuxt/ui/components/Skeleton.vue'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

import { opensHere } from '@/components/keys'
import { COMPARE_LOOK } from '@/components/looks'
import ChangeSize from '@/components/pull/ChangeSize.vue'
import ComparePickers from '@/components/pull/ComparePickers.vue'
import FoldingHeader from '@/components/pull/FoldingHeader.vue'
import StatePill from '@/components/pull/StatePill.vue'
import StatusChips from '@/components/pull/StatusChips.vue'
import { newPullUrl, type Place } from '@/lib/refs'
import { formatNumber } from '@/locale'
import { comparison, openedPullForm } from '@/stores/pull'
import { placeLink, showPlace } from '@/stores/view'

const { t } = useI18n()
const reviewed = computed<Place | null>(() => {
  const ref = comparison.value?.pull
  return ref ? { page: 'pull', ref, part: 'files', run: null } : null
})
</script>

<template>
  <FoldingHeader :state="{ look: COMPARE_LOOK, text: t('compare.title') }">
    <div class="flex flex-wrap items-center gap-x-4 gap-y-2">
      <ComparePickers class="flex-1" />
      <template v-if="comparison">
        <UButton
          v-if="comparison.pull && reviewed"
          :to="placeLink(reviewed)"
          color="neutral"
          icon="i-octicon-git-pull-request-16"
          :label="t('compare.reviewPull', { n: comparison.pull.number })"
          @click="opensHere($event) && showPlace(reviewed)"
        />
        <UButton
          v-else
          :to="newPullUrl(comparison.ref)"
          target="_blank"
          color="neutral"
          :label="t('compare.openPull')"
          trailing-icon="i-octicon-link-external-16"
          :ui="{ trailingIcon: 'opacity-70' }"
          @click="openedPullForm"
          @auxclick="openedPullForm"
        />
      </template>
    </div>
    <div v-if="comparison" class="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2 text-[13px] text-muted">
      <StatePill v-if="!comparison.pull" :look="COMPARE_LOOK" :text="t('compare.noPull')" />
      <span>
        {{
          t(
            'compare.ahead',
            { n: formatNumber(comparison.commitCount), base: comparison.ref.base },
            comparison.commitCount,
          )
        }}
        <template v-if="comparison.behind">
          · {{ t('compare.behind', { n: formatNumber(comparison.behind) }, comparison.behind) }}</template
        >
      </span>
      <ChangeSize />
      <StatusChips />
    </div>
    <USkeleton v-else class="mt-3 h-4 w-1/2 max-w-md" />

    <template #title>
      <bdi class="truncate font-mono text-[12px]">{{ comparison?.ref.base }}</bdi>
      <UIcon name="i-octicon-arrow-left-16" class="size-3.5 shrink-0 text-muted rtl:-scale-x-100" />
      <bdi class="truncate font-mono text-[12px]">{{ comparison?.ref.head }}</bdi>
    </template>
    <template #end>
      <ChangeSize thin class="max-md:hidden" />
      <StatusChips small />
    </template>
  </FoldingHeader>
</template>
