<script setup lang="ts">
// The commits the diff shows, above it: one commit's message, who made it and when, or a run of commits by
// their first lines. A way back to all the changes stays in sight beside it.
import UButton from '@nuxt/ui/components/Button.vue'
import UIcon from '@nuxt/ui/components/Icon.vue'
import UTooltip from '@nuxt/ui/components/Tooltip.vue'
import { computed, nextTick, onBeforeUnmount, ref, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'

import CopyText from '@/components/CopyText.vue'
import { SHOWS_WHOLE } from '@/components/cut'
import LineCounts from '@/components/LineCounts.vue'
import PersonLink from '@/components/PersonLink.vue'
import TimeAgo from '@/components/TimeAgo.vue'
import { formatNumber } from '@/locale'
import {
  commitLink,
  earlierCommits,
  filesCapped,
  filesState,
  scope,
  showAllChanges,
  shownTotals,
  subject,
} from '@/stores/pull'

const { t } = useI18n()

const shown = computed(() => scope.value?.commits ?? [])
const single = computed(() => (shown.value.length === 1 ? shown.value[0] : null))
// Where the commits are among all of them: a very long pull request's first listed comes after those left out.
const place = computed(() => {
  const at = scope.value
  if (!at) return ''
  const before = earlierCommits.value
  const of = formatNumber(before + (subject.value?.commits.length ?? 0))
  return at.from === at.to
    ? t('pull.scope.position', { n: formatNumber(before + at.from + 1), of })
    : t('pull.scope.range', { from: formatNumber(before + at.from + 1), to: formatNumber(before + at.to + 1), of })
})

// A long message shows its first lines until asked for the rest: long once it takes more lines than those as it's laid
// out, at the width it has. A paragraph fits a wide screen in a few lines, and a phone's in many more. It's measured
// again as the width changes, for another commit, and once a font loads: cut, the message keeps the height of its first
// lines, though the font it comes in wraps it anew.
const LINES = 4
const whole = ref(false)
watch(single, () => (whole.value = false))
const message = useTemplateRef<HTMLElement>('message')
const long = ref(false)
function measure() {
  const text = message.value
  long.value = !!text && text.scrollHeight > LINES * parseFloat(getComputedStyle(text).lineHeight) + 1
}
let sizes: ResizeObserver | null = null
watch(message, (text) => {
  sizes?.disconnect()
  sizes = null
  if (!text) return
  sizes = new ResizeObserver(measure)
  sizes.observe(text)
})
watch(
  () => single.value?.body,
  () => nextTick(measure),
)
document.fonts?.addEventListener('loadingdone', measure)
onBeforeUnmount(() => {
  sizes?.disconnect()
  document.fonts?.removeEventListener('loadingdone', measure)
})
</script>

<template>
  <div v-if="scope && subject" class="border-b border-default bg-muted px-4 py-3 text-[13px] sm:px-6">
    <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-muted">
      <span class="inline-flex items-center gap-1.5 font-medium text-toned">
        <UIcon name="i-octicon-git-commit-16" class="size-4" />{{ place }}
      </span>
      <LineCounts v-if="filesState === 'ready'" :additions="shownTotals.additions" :deletions="shownTotals.deletions" />
      <span class="flex-1" />
      <UButton
        size="xs"
        color="neutral"
        variant="outline"
        icon="i-octicon-diff-16"
        :label="t('pull.scope.showAll')"
        @click="showAllChanges"
      />
    </div>

    <template v-if="single">
      <p class="mt-2 font-medium break-words text-highlighted" dir="auto">{{ single.headline }}</p>
      <p
        v-if="single.body"
        ref="message"
        class="mt-1 font-mono text-[12px] leading-5 break-words whitespace-pre-wrap text-toned"
        :class="!whole && 'line-clamp-(--lines)'"
        :style="{ '--lines': LINES }"
        v-bind="{ [SHOWS_WHOLE]: long || undefined }"
        dir="auto"
      >
        {{ single.body }}
      </p>
      <button
        v-if="long"
        type="button"
        class="mt-1 rounded-sm text-[12px] font-medium text-toned focus-ring transition-colors hover:text-highlighted hover:underline"
        :aria-expanded="whole"
        @click="whole = !whole"
      >
        {{ whole ? t('pull.scope.less') : t('pull.scope.more') }}
      </button>
      <p class="mt-2 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[12px] text-muted">
        <PersonLink :who="single.author" class="font-medium text-toned" />
        <TimeAgo v-slot="{ ago }" :at="single.at">{{ t('pull.scope.committed', { when: ago }) }}</TimeAgo>
        <span aria-hidden="true">·</span>
        <CopyText :text="single.oid" :label="t('copy.commit')" class="-mx-1 px-1 font-mono">{{
          single.short
        }}</CopyText>
        <UTooltip :text="t('pull.onGitHub')">
          <UButton
            :to="commitLink(single.oid)"
            target="_blank"
            icon="i-octicon-link-external-16"
            color="neutral"
            variant="ghost"
            size="xs"
            :aria-label="t('pull.scope.onGitHub', { sha: single.short })"
            class="-my-1"
          />
        </UTooltip>
      </p>
    </template>
    <ul v-else class="mt-2 space-y-1">
      <li v-for="commit in shown" :key="commit.oid" class="flex items-baseline gap-2">
        <CopyText
          :text="commit.oid"
          :label="t('copy.commit')"
          class="-mx-1 shrink-0 px-1 font-mono text-[11px] text-muted"
          >{{ commit.short }}</CopyText
        >
        <bdi class="min-w-0 flex-1 truncate text-toned" dir="auto">{{ commit.headline }}</bdi>
      </li>
    </ul>

    <p v-if="filesCapped" class="mt-2 text-[12px] text-muted">{{ t('pull.scope.capped') }}</p>
  </div>
</template>
