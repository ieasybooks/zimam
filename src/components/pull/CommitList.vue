<script setup lang="ts">
// The pull request's commits, or the branch's, newest last, with their checks, what's new since the last visit, and
// those viewed whole. Picking one shows its changes alone in the diff, and Shift picks the run from the one picked
// before. Its tick, as a file's in the files tree, marks its files viewed without showing it. All the changes come
// first.
import UIcon from '@nuxt/ui/components/Icon.vue'
import { useToast } from '@nuxt/ui/composables'
import { onBeforeUnmount, useId, useTemplateRef, type ComponentPublicInstance } from 'vue'
import { useI18n } from 'vue-i18n'

import CopyText from '@/components/CopyText.vue'
import { roving, useKeys } from '@/components/keys'
import LineCounts from '@/components/LineCounts.vue'
import { CHECK_LOOKS } from '@/components/looks'
import PersonLink from '@/components/PersonLink.vue'
import { tickLook } from '@/components/pull/looks'
import { tickCommitInPlace, toDiff } from '@/components/pull/navigation'
import ViewedMark from '@/components/pull/ViewedMark.vue'
import SkeletonLines from '@/components/SkeletonLines.vue'
import TimeAgo from '@/components/TimeAgo.vue'
import type { Commit } from '@/lib/commits'
import { formatNumber } from '@/locale'
import {
  commitBusy,
  commitsInSight,
  commitTickable,
  commitTicked,
  earlierCommits,
  freshCommit,
  scope,
  showAllChanges,
  showCommits,
  subject,
  totals,
  usualAuthor,
  viewedWhole,
} from '@/stores/pull'

const { t } = useI18n()
const toast = useToast()
/** Each commit's button is described by the line under its message, which isn't in it. */
const said = useId()

// Where a run picked with Shift starts: the commit shown alone, or the one a run grew from.
let anchor: number | null = null
function pick(index: number, event: MouseEvent) {
  if (event.shiftKey) {
    const shown = scope.value
    anchor = shown && shown.from === shown.to ? shown.from : (anchor ?? shown?.from ?? index)
    showCommits(anchor, index)
  } else {
    anchor = index
    showCommits(index)
    toDiff()
  }
}
function all() {
  anchor = null
  showAllChanges()
  toDiff()
}
const arrows = roving('.cover')
const list = useTemplateRef<HTMLElement>('list')
async function tick(commit: Commit) {
  if (await tickCommitInPlace(commit.oid)) return
  toast.add({ title: t('pull.commitTickFailed', { name: commit.short }), color: 'error', icon: 'i-octicon-alert-16' })
}
// `v` ticks the commit focused, as it does a row of the files tree.
useKeys(
  {
    viewed: () => {
      const oid = document.activeElement?.closest<HTMLElement>('[data-commit]')?.dataset.commit
      const commit = subject.value?.commits.find((each) => each.oid === oid)
      if (commit) void tick(commit)
    },
  },
  { level: 'focus', root: list },
)
const picked = (index: number) => !!scope.value && index >= scope.value.from && index <= scope.value.to

// Its rows on screen tell the page which commits to read what they changed of, for their ticks: a long list's others
// wait till they're scrolled to. Hidden with its part, it has none on screen.
const sight = new Set<string>()
const looking =
  typeof IntersectionObserver === 'function'
    ? new IntersectionObserver((entries) => {
        for (const entry of entries) {
          const oid = (entry.target as HTMLElement).dataset.commit
          if (oid && entry.isIntersecting) sight.add(oid)
          else if (oid) sight.delete(oid)
        }
        commitsInSight.value = new Set(sight)
      })
    : null
const lookAt = (row: Element | ComponentPublicInstance | null) => {
  if (row instanceof Element) looking?.observe(row)
}
onBeforeUnmount(() => {
  looking?.disconnect()
  if (looking) commitsInSight.value = new Set()
})
</script>

<template>
  <SkeletonLines v-if="!subject" :lines="8" :label="t('pull.loading')" class="p-4" />
  <ul v-else ref="list" class="pb-6 text-[13px]" @keydown="arrows">
    <li
      class="relative flex items-center gap-3 border-b border-default px-4 py-3 transition-colors"
      :class="!scope ? 'picked' : 'hover:bg-elevated/60'"
    >
      <UIcon name="i-octicon-diff-16" class="size-5 shrink-0 text-muted" />
      <button type="button" class="cover min-w-0 flex-1 text-start" :aria-pressed="!scope" @click="all">
        <span class="block font-medium text-highlighted">{{ t('pull.scope.all') }}</span>
        <span class="text-muted">
          {{ t('pull.filesCount', { n: formatNumber(totals.files) }, totals.files) }}
          <LineCounts :additions="totals.additions" :deletions="totals.deletions" class="ms-1 text-[12px]" />
          <ViewedMark v-if="viewedWhole.all" class="ms-2" />
        </span>
      </button>
    </li>
    <!-- A very long pull request's oldest commits, left out, would come first. -->
    <li v-if="earlierCommits" class="border-b border-default px-4 py-3 text-[12px] text-muted">
      {{ t('pull.earlierCommits', { n: formatNumber(earlierCommits) }, earlierCommits) }}
    </li>
    <!-- A commit's message keeps to one line, cut short with its whole on hover. The line under it reaches under the
         commit's checks and ID, and keeps to one line too: a long name of who made the commit is cut, never the date. -->
    <li
      v-for="(commit, index) in subject.commits"
      :key="commit.oid"
      class="group relative grid grid-cols-[auto_minmax(0,1fr)_auto_auto] items-start gap-x-3 border-b border-default px-4 py-3 transition-colors"
      :ref="lookAt"
      :class="picked(index) ? 'picked' : 'hover:bg-elevated/60'"
      :data-commit="commit.oid"
    >
      <span
        v-if="freshCommit(commit)"
        class="absolute start-1.5 top-5 size-1.5 rounded-full bg-primary"
        aria-hidden="true"
      />
      <PersonLink
        :who="commit.author"
        picture="2xs"
        :name="false"
        tabindex="-1"
        class="relative z-1 row-span-2 mt-0.5 flex rounded-full"
      />
      <button
        type="button"
        class="cover min-w-0 text-start"
        :aria-pressed="picked(index)"
        :aria-describedby="`${said}-${index}`"
        @click="pick(index, $event)"
      >
        <bdi class="block truncate font-medium text-highlighted" dir="auto">{{ commit.headline }}</bdi>
      </button>
      <span class="flex items-start gap-3">
        <UIcon
          v-if="commit.checks"
          :name="CHECK_LOOKS[commit.checks].icon"
          class="relative z-1 mt-0.5 size-4 shrink-0"
          :class="CHECK_LOOKS[commit.checks].color"
        />
        <CopyText
          :text="commit.oid"
          :label="t('copy.commit')"
          class="relative z-1 shrink-0 px-1.5 py-0.5 font-mono text-[12px] text-toned ring-1 ring-default ring-inset"
          >{{ commit.short }}</CopyText
        >
      </span>
      <!-- Out of the Tab order, as a file's tick in the files tree: arrows go from commit to commit, and `v` ticks one. -->
      <button
        type="button"
        tabindex="-1"
        class="relative z-1 row-span-2 grid size-6 shrink-0 place-items-center self-center rounded-sm transition-opacity pointer-coarse:size-10"
        :class="[
          tickLook(commitTicked(commit.oid)).color,
          !commitTicked(commit.oid) && 'reveal hover:text-highlighted',
          !commitTickable(commit.oid) && 'invisible',
        ]"
        :aria-label="t('pull.commitViewed', { name: commit.short })"
        :aria-pressed="commitTicked(commit.oid)"
        :aria-busy="commitBusy(commit.oid) || undefined"
        :title="t('pull.viewed')"
        :disabled="commitBusy(commit.oid)"
        @mousedown.prevent
        @click="tick(commit)"
      >
        <UIcon :name="tickLook(commitTicked(commit.oid)).icon" class="size-4" />
      </button>
      <span :id="`${said}-${index}`" class="col-[2/4] flex min-w-0 text-muted">
        <template v-if="commit.author.login !== usualAuthor">
          <bdi class="truncate">{{ commit.author.login ?? commit.author.name }}</bdi>
          <span class="shrink-0 px-1">·</span>
        </template>
        <span class="shrink-0 whitespace-nowrap">
          <TimeAgo :at="commit.at" />
          <span v-if="freshCommit(commit)" class="ms-1 font-medium text-primary">{{ t('pull.new') }}</span>
        </span>
      </span>
    </li>
    <li v-if="subject.commits.length > 1" class="px-4 py-3 text-[12px] text-muted pointer-coarse:hidden">
      {{ t('pull.scope.shift') }}
    </li>
  </ul>
</template>
