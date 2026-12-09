<script setup lang="ts">
// The stack part: the stack's base, then its layers up to the top, read down the page as the commits are, oldest first,
// the open one picked, each with how much of it the reader viewed; then what merging the open layer merges with it, and
// what keeps them from merging. Zimam only shows the stack: GitHub merges and restacks it.
import UIcon from '@nuxt/ui/components/Icon.vue'
import USkeleton from '@nuxt/ui/components/Skeleton.vue'
import UTooltip from '@nuxt/ui/components/Tooltip.vue'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

import { opensHere } from '@/components/keys'
import LineCounts from '@/components/LineCounts.vue'
import { CHECK_LOOKS, PULL_LOOKS, REVIEW_LOOKS, toldReview } from '@/components/looks'
import { MERGE_LOOKS } from '@/components/pull/looks'
import ViewedMark from '@/components/pull/ViewedMark.vue'
import { mergeOf, type Blocker, type Layer } from '@/lib/stack'
import { formatHash, formatList, formatNumber } from '@/locale'
import { layerLink, openLayer, openStack, progress, showLayer, viewedIn } from '@/stores/stack'

const { t } = useI18n()

/** A mark on a layer's second line: an icon, with its word beside it, or for screen readers alone. */
interface Mark {
  icon: string
  color: string
  size: string
  text: string
  shown: boolean
}

// What a layer's second line says before its conflicts and its line counts: its state, but for an open one, its checks
// and its review, where it says something.
function marksOf(layer: Layer): Mark[] {
  const review = toldReview(layer.review)
  return [
    layer.state !== 'open' && {
      ...PULL_LOOKS[layer.state],
      size: 'size-3.5',
      text: t(`pull.states.${layer.state}`),
      shown: true,
    },
    layer.checks && {
      ...CHECK_LOOKS[layer.checks],
      size: 'size-4',
      text: t(`filters.checks.${layer.checks}`),
      shown: false,
    },
    review && { ...REVIEW_LOOKS[review], size: 'size-3.5', text: t(`filters.review.${review}`), shown: true },
  ].filter((mark): mark is Mark => !!mark)
}

// The layers from the base up, each with its marks, and how much of it the reader viewed: still being read, or none to
// show for one merged or closed, or one GitHub didn't list whole.
const rows = computed(() =>
  (openStack.value?.layers ?? []).map((layer) => {
    const viewed = progress.value.get(layer.position) ?? null
    const counted = viewed === 'reading' ? null : viewed
    return { layer, marks: marksOf(layer), viewed, whole: !!counted?.of && counted.n === counted.of }
  }),
)
const number = (layer: Layer) => formatHash(layer.ref.number)
const numbers = (layers: Layer[]) => formatList(layers.map(number))

/**
 * What merging the open layer merges, and what stands in its way, for the box under the layers, with how much of the
 * open ones among them the reader viewed.
 */
const merging = computed(() => {
  const merge = openStack.value && openLayer.value ? mergeOf(openStack.value, openLayer.value) : null
  return merge && { ...merge, viewed: viewedIn(merge.open) }
})

const BLOCKER_ICONS: Record<Blocker, string> = {
  closed: PULL_LOOKS.closed.icon,
  draft: PULL_LOOKS.draft.icon,
  conflicts: MERGE_LOOKS.conflicts.icon,
  failing: CHECK_LOOKS.failure.icon,
  changes: REVIEW_LOOKS.changes.icon,
  required: REVIEW_LOOKS.required.icon,
}
</script>

<template>
  <div v-if="openStack" class="text-[13px]">
    <ol class="relative py-1" :aria-label="t('pull.stack.layers', { n: formatHash(openStack.number) })">
      <li class="relative flex items-center gap-3 px-4 py-3 text-muted">
        <span class="relative grid w-5 shrink-0 place-items-center self-stretch" aria-hidden="true">
          <span class="absolute start-[9.5px] top-1/2 -bottom-3 w-px bg-accented" />
          <UIcon name="i-octicon-git-branch-16" class="relative size-3.5 bg-default" />
        </span>
        <code class="rounded-sm bg-elevated px-1.5 py-0.5 font-mono text-[12px] text-toned" dir="ltr">{{
          openStack.base
        }}</code>
        <span>{{ t('pull.stack.base') }}</span>
      </li>
      <li
        v-for="({ layer, marks, viewed, whole }, index) in rows"
        :key="layer.id"
        class="relative flex gap-3 ps-4 pe-4 transition-colors"
        :class="layer === openLayer ? 'picked' : 'hover:bg-elevated/60'"
      >
        <!-- The rail joins the layers, from the base down to the top one's node. -->
        <span class="relative w-5 shrink-0" aria-hidden="true">
          <span
            class="absolute start-[9.5px] top-0 w-px bg-accented"
            :class="index < rows.length - 1 ? 'bottom-0' : 'h-[22px]'"
          />
          <span
            class="absolute top-3 grid size-5 place-items-center rounded-full font-mono text-[11px] tabular-nums"
            :class="
              layer === openLayer ? 'bg-primary text-inverted' : 'bg-default text-toned ring-1 ring-accented ring-inset'
            "
            >{{ formatNumber(layer.position) }}</span
          >
        </span>
        <a
          :href="layerLink(layer)"
          class="@container cover min-w-0 flex-1 py-3 text-start"
          :aria-current="layer === openLayer ? 'page' : undefined"
          @click="opensHere($event) && showLayer(layer)"
        >
          <span class="flex min-w-0 items-baseline gap-1.5">
            <span class="shrink-0 font-mono text-[12px] text-muted">{{ number(layer) }}</span>
            <bdi class="truncate font-medium text-highlighted" dir="auto">{{ layer.title }}</bdi>
          </span>
          <!-- Each layer keeps to its lines. The line counts are never cut, and the words before them give way first: cut
               short, or left to their icons in a narrow column, whose tooltips say them. -->
          <span class="mt-1 flex items-center gap-x-2.5 text-[12px] text-muted">
            <UTooltip v-for="mark in marks" :key="mark.icon" :text="mark.text">
              <span class="inline-flex min-w-0 items-center gap-1">
                <UIcon :name="mark.icon" class="shrink-0" :class="[mark.size, mark.color]" />
                <span class="truncate" :class="mark.shown ? '@max-[14rem]:sr-only' : 'sr-only'">{{ mark.text }}</span>
              </span>
            </UTooltip>
            <template v-if="layer.merge === 'conflicts'">
              <span class="tag text-error @max-[14rem]:hidden">{{ t('pull.stack.conflicts') }}</span>
              <UTooltip :text="t('pull.stack.conflicts')">
                <span class="hidden shrink-0 text-error @max-[14rem]:flex">
                  <UIcon :name="MERGE_LOOKS.conflicts.icon" class="size-3.5" />
                  <span class="sr-only">{{ t('pull.stack.conflicts') }}</span>
                </span>
              </UTooltip>
            </template>
            <LineCounts :additions="layer.additions" :deletions="layer.deletions" class="ms-auto ps-1" />
          </span>
          <!-- A layer viewed whole says so, as a commit does. One still being counted keeps its line. -->
          <ViewedMark v-if="whole" class="mt-2 block text-[12px]" />
          <span v-else-if="viewed" class="mt-2 flex items-center gap-2 text-[12px] text-muted">
            <span class="h-0.5 w-24 min-w-4 overflow-hidden rounded-full bg-accented">
              <span
                v-if="viewed !== 'reading'"
                class="block h-full origin-left rounded-full bg-primary transition-transform duration-300 rtl:origin-right"
                :style="{ transform: `scaleX(${viewed.n / Math.max(viewed.of, 1)})` }"
              />
            </span>
            <template v-if="viewed === 'reading'">
              <USkeleton class="h-3 w-20" />
              <span class="sr-only">{{ t('pull.stack.reading') }}</span>
            </template>
            <span v-else class="font-mono whitespace-nowrap tabular-nums">{{
              t('pull.viewedOf', { n: formatNumber(viewed.n), of: formatNumber(viewed.of) })
            }}</span>
          </span>
        </a>
      </li>
    </ol>

    <section v-if="merging" class="mx-4 mb-4 space-y-2 rounded-md bg-muted p-3 ring-1 ring-default ring-inset">
      <p class="flex gap-2 text-highlighted">
        <UIcon name="i-octicon-git-merge-16" class="mt-0.5 size-4 shrink-0 text-merged" />
        <i18n-t
          :keypath="merging.below.length ? 'pull.stack.mergesWith' : 'pull.stack.mergesAlone'"
          tag="span"
          scope="global"
        >
          <template #n>{{ number(merging.layer) }}</template>
          <template #layers>{{ numbers(merging.below) }}</template>
          <template #base
            ><code class="rounded-sm bg-elevated px-1 font-mono text-[12px]" dir="ltr">{{
              openStack.base
            }}</code></template
          >
        </i18n-t>
      </p>
      <ul class="space-y-1.5 ps-6 text-[12px]">
        <li
          v-for="{ layer, blocker } in merging.blockers"
          :key="`${layer.id} ${blocker}`"
          class="flex gap-1.5 text-error"
        >
          <UIcon :name="BLOCKER_ICONS[blocker]" class="mt-px size-3.5 shrink-0" />
          <i18n-t :keypath="`pull.stack.blockers.${blocker}`" tag="span" scope="global">
            <template #n>{{ number(layer) }}</template>
            <template #base
              ><code class="font-mono" dir="ltr">{{ layer.base }}</code></template
            >
          </i18n-t>
        </li>
        <li v-if="merging.checks === 'passing'" class="flex gap-1.5 text-toned">
          <UIcon :name="CHECK_LOOKS.success.icon" class="mt-px size-3.5 shrink-0" />
          {{ t('pull.stack.checksPass', { layers: numbers(merging.checked) }) }}
        </li>
        <li v-else-if="merging.checks === 'running'" class="flex gap-1.5 text-toned">
          <UIcon :name="CHECK_LOOKS.pending.icon" class="mt-px size-3.5 shrink-0 text-warning" />
          {{ t('pull.stack.checksRunning', { layers: numbers(merging.running) }) }}
        </li>
        <li v-if="merging.reviews" class="flex gap-1.5 text-toned">
          <UIcon :name="REVIEW_LOOKS[merging.reviews].icon" class="mt-px size-3.5 shrink-0" />
          {{
            merging.reviews === 'approved'
              ? t('pull.stack.approved', { layers: numbers(merging.layers) })
              : t('pull.stack.noReview')
          }}
        </li>
        <li v-if="merging.viewed" class="flex gap-1.5 text-toned">
          <UIcon name="i-octicon-eye-16" class="mt-px size-3.5 shrink-0" />
          {{
            t('pull.stack.viewedIn', {
              n: formatNumber(merging.viewed.n),
              of: formatNumber(merging.viewed.of),
              layers: numbers(merging.open),
            })
          }}
        </li>
      </ul>
      <p class="border-t border-default pt-2 text-[12px] text-muted">
        {{ t('pull.stack.onGitHub') }}
        <a
          :href="merging.layer.url"
          target="_blank"
          rel="noopener"
          class="rounded-sm text-primary focus-ring hover:underline"
          >{{ t('pull.stack.openOnGitHub', { n: number(merging.layer) }) }}</a
        >
      </p>
    </section>
  </div>
</template>
