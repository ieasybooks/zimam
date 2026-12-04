<script setup lang="ts">
// The files' menu: it folds or opens every folder in the tree, or every file's diff while the files show in one scroll.
// On a phone, whose diff has no room for the switch, it also reads the files by area or by folder.
import type { DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

import { kbds } from '@/components/keys'
import MoreMenu from '@/components/MoreMenu.vue'
import { canFoldDiffs, foldDiffs } from '@/components/pull/folds'
import { keepPlace } from '@/components/pull/navigation'
import { canFold, foldAll, foldViewed } from '@/components/pull/tree'
import { fileOrder } from '@/stores/pull'
import { phone } from '@/stores/ui'
import { FILE_ORDERS } from '@/types'

const { t } = useI18n()

const items = computed<DropdownMenuItem[][]>(() => {
  const folders: DropdownMenuItem[] = [
    {
      label: t('pull.folding.foldFolders'),
      icon: 'i-octicon-fold-16',
      kbds: kbds('folders'),
      disabled: !canFold.value.all,
      onSelect: () => foldAll(true),
    },
    {
      label: t('pull.folding.unfoldFolders'),
      icon: 'i-octicon-unfold-16',
      kbds: kbds('folders', 1),
      disabled: !canFold.value.none,
      onSelect: () => foldAll(false),
    },
    {
      label: t('pull.folding.foldViewed'),
      icon: 'i-octicon-check-circle-16',
      disabled: !canFold.value.viewed,
      onSelect: foldViewed,
    },
  ]
  const orders: DropdownMenuItem[][] = phone.value
    ? [
        FILE_ORDERS.map((order) => ({
          label: t(`pull.orders.${order}`),
          icon: order === 'areas' ? 'i-octicon-stack-16' : 'i-octicon-file-directory-16',
          type: 'checkbox',
          checked: fileOrder.value === order,
          onSelect: () => (fileOrder.value = order),
        })),
      ]
    : []
  const can = canFoldDiffs.value
  if (!can) return [folders, ...orders]
  const diffs: DropdownMenuItem[] = [
    {
      label: t('pull.folding.foldDiffs'),
      icon: 'i-octicon-fold-16',
      disabled: !can.all,
      onSelect: () => void keepPlace(() => foldDiffs(true)),
    },
    {
      label: t('pull.folding.unfoldDiffs'),
      icon: 'i-octicon-unfold-16',
      disabled: !can.none,
      onSelect: () => void keepPlace(() => foldDiffs(false)),
    },
  ]
  return [folders, diffs, ...orders]
})
</script>

<template>
  <MoreMenu :items="items" :label="t('pull.folding.label')" />
</template>
