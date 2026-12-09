<script setup lang="ts">
// The open part, in the side column or its sheet: its heading, with its name and count, and its pane. Each pane keeps
// its own scroll, so going back to one finds it where it was left. For the files, the heading says how many are
// viewed, with a line along its bottom edge that fills as they are, and has the menu that folds them. In a sheet, which
// covers the diff's toolbar, the files' and the areas' heading also says when they show only one area.
import { computed, type Component } from 'vue'
import { useI18n } from 'vue-i18n'

import AreaChip from '@/components/pull/AreaChip.vue'
import AreaLedger from '@/components/pull/AreaLedger.vue'
import ChecksList from '@/components/pull/ChecksList.vue'
import CommitList from '@/components/pull/CommitList.vue'
import FileTree from '@/components/pull/FileTree.vue'
import FoldMenu from '@/components/pull/FoldMenu.vue'
import { parts } from '@/components/pull/parts'
import PullConversation from '@/components/pull/PullConversation.vue'
import StackList from '@/components/pull/StackList.vue'
import type { PullPart } from '@/lib/refs'
import { formatNumber } from '@/locale'
import { large } from '@/stores/ui'
import { openSubjectKey, pullPart } from '@/stores/view'

const { t } = useI18n()
/**
 * Each part's pane, and the menu in its heading if it has one. One that `scrolls` scrolls as a whole; the files' tree
 * keeps its filter in sight.
 */
const PANES: Record<PullPart, { pane: Component; scrolls: boolean; menu?: Component }> = {
  files: { pane: FileTree, scrolls: false, menu: FoldMenu },
  conversation: { pane: PullConversation, scrolls: true },
  commits: { pane: CommitList, scrolls: true },
  checks: { pane: ChecksList, scrolls: true },
  areas: { pane: AreaLedger, scrolls: true },
  stack: { pane: StackList, scrolls: true },
}
const open = computed(() => parts.value.find((each) => each.part === pullPart.value)!)
// Each part's pane starts afresh for each pull request, but the stack's, which every layer of the stack shares: it stays
// as it is, scrolled where it was, while another layer opens.
const paneKey = (part: PullPart) => (part === 'stack' ? part : `${part} ${openSubjectKey.value}`)
</script>

<template>
  <div class="relative flex h-11 shrink-0 items-center gap-2 border-b border-default ps-4 pe-2 text-[13px]">
    <h2 class="font-medium text-highlighted">{{ t(`pull.tabs.${open.part}`) }}</h2>
    <span v-if="open.viewed" class="font-mono text-[12px] text-muted tabular-nums">
      {{ t('pull.viewedOf', { n: formatNumber(open.viewed.n), of: formatNumber(open.viewed.of) }) }}
    </span>
    <span v-else-if="open.count !== null" class="font-mono text-[12px] text-muted tabular-nums">{{
      formatNumber(open.count)
    }}</span>
    <AreaChip v-if="!large && (open.part === 'files' || open.part === 'areas')" />
    <span class="flex-1" />
    <component :is="PANES[open.part].menu" v-if="PANES[open.part].menu" />
    <slot />
    <span
      v-if="open.viewed"
      class="absolute inset-x-0 -bottom-px h-0.5 origin-left bg-primary transition-transform duration-300 rtl:origin-right"
      :style="{ transform: `scaleX(${open.viewed.n / Math.max(open.viewed.of, 1)})` }"
      role="progressbar"
      :aria-valuenow="open.viewed.n"
      :aria-valuemax="open.viewed.of"
      :aria-label="t('pull.viewed')"
    />
  </div>
  <div class="relative min-h-0 flex-1">
    <div
      v-for="each in parts"
      v-show="each.part === pullPart"
      :key="paneKey(each.part)"
      class="enter absolute inset-0"
      :class="PANES[each.part].scrolls && 'overflow-y-auto'"
    >
      <component :is="PANES[each.part].pane" />
    </div>
  </div>
</template>
