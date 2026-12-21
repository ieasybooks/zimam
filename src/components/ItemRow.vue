<script lang="ts">
// Follows the padding and line heights in the template below: change them together.
export const ROW_HEIGHT = { compact: 41, comfortable: 73 } as const
</script>

<script setup lang="ts">
import UAvatar from '@nuxt/ui/components/Avatar.vue'
import UIcon from '@nuxt/ui/components/Icon.vue'
import UPopover from '@nuxt/ui/components/Popover.vue'
import UTooltip from '@nuxt/ui/components/Tooltip.vue'
import { computed, ref, useTemplateRef } from 'vue'
import { useI18n } from 'vue-i18n'

import { useArming } from '@/components/armed'
import CheckRuns from '@/components/CheckRuns.vue'
import { plainClick, stepOf } from '@/components/keys'
import LabelTag from '@/components/LabelTag.vue'
import { BRANCH_LOOK, CHECK_LOOKS, ISSUE_LOOKS, PULL_LOOKS, REVIEW_LOOKS, toldReview } from '@/components/looks'
import PersonLink from '@/components/PersonLink.vue'
import StackChip from '@/components/StackChip.vue'
import { pullState, stateOf } from '@/lib/queries'
import { formatHash, formatList, formatNumber, fullDate, relativeTime } from '@/locale'
import { now } from '@/stores/clock'
import { FRESH_MS, stackOf, waitingOn } from '@/stores/data'
import { settings } from '@/stores/settings'
import { itemPlace, placeLink, showPlace } from '@/stores/view'
import type { ListItem } from '@/types'

const props = defineProps<{ item: ListItem; repoName: string; archived?: boolean; fresh?: boolean; opened?: boolean }>()
const emit = defineEmits<{ move: [by: 1 | -1] }>()
const { t } = useI18n()
const link = useTemplateRef<HTMLElement>('link')
const root = useTemplateRef<HTMLElement>('root')
const { armed, tip, arming } = useArming(root, { cards: true })
// The checks' popover anchors to its button, so it comes with the row's tooltips: before, a click arms the row and opens it.
const checksOpen = ref(false)
function openChecks() {
  armed.value = true
  checksOpen.value = true
}

const compact = computed(() => settings.density === 'compact')
const open = computed(() => props.item.state === 'open')

const branch = computed(() => props.item.kind === 'branch')
const state = computed(() => {
  const { item } = props
  if (item.kind === 'branch') return { look: BRANCH_LOOK, text: t('item.branch') }
  if (item.kind === 'issue') {
    const value = stateOf(item)
    return { look: ISSUE_LOOKS[value], text: t(`item.issue.${value}`) }
  }
  const value = pullState(item.state, item.review === 'draft')
  return { look: PULL_LOOKS[value], text: t(`item.pr.${value}`) }
})

const conflicts = computed(() => props.item.merge === 'conflicts')
const stateText = computed(() =>
  conflicts.value ? t('item.conflicting', { state: state.value.text }) : state.value.text,
)

const review = computed(() => (open.value ? toldReview(props.item.review) : null))
const diff = computed(() => (open.value && settings.show.size ? props.item.diff : null))
const checksLabel = computed(() => t('checks.show', { state: t(`filters.checks.${props.item.checks}`) }))
const CHECKS_BUTTON =
  'tap flex rounded-sm focus-ring transition-colors hover:text-highlighted focus-visible:outline-offset-2'
const updated = computed(() => relativeTime(Date.parse(props.item.updatedAt), now.value))

// A pull request in a stack says where. An open one waits on the open ones below it, which merge with it.
const stack = computed(() => stackOf(props.item))
const waitsOn = computed(() => (open.value ? waitingOn(props.item).map((layer) => formatHash(layer.number)) : []))

const FACES = 3
const faces = computed(() => props.item.assignees.slice(0, FACES))
const moreFaces = computed(() => props.item.assignees.slice(FACES).map((person) => person.login))

const LABELS = 3
const labels = computed(() => props.item.labels.slice(0, LABELS))
const moreLabels = computed(() => props.item.labels.slice(LABELS).map((label) => label.name))

// An issue opens in Zimam's issue panel, a pull request on its own page, at its files, and a branch compared with
// its repository's default branch on the same kind of page. Clicked with a key held or the middle button, each opens
// in a new tab. One whose repository isn't loaded yet opens on GitHub.
const place = computed(() => itemPlace(props.item))
const linkTo = computed(() =>
  place.value ? { href: placeLink(place.value) } : { href: props.item.url, target: '_blank', rel: 'noopener' },
)
function read(event: MouseEvent): boolean {
  if (!plainClick(event) || !place.value) return false
  showPlace(place.value)
  return true
}

// The row holds a button, so it can't be one link. The title is the link, and a click elsewhere on the row follows it,
// unless it ends a text selection.
function follow(event: MouseEvent) {
  if (event.button > 1 || (event.target as Element).closest('a, button')) return
  if (getSelection()?.toString()) return
  if (!read(event)) window.open(linkTo.value.href, '_blank', 'noopener')
}

function clickTitle(event: MouseEvent) {
  if (read(event)) event.preventDefault()
}

/** ↓ and ↑ from the title go to the next or previous row. */
function onKey(event: KeyboardEvent) {
  const step = stepOf(event)
  if (step !== 1 && step !== -1) return
  event.preventDefault()
  emit('move', step)
}
defineExpose({ focus: () => link.value?.focus({ preventScroll: true }) })
</script>

<template>
  <div
    ref="root"
    v-bind="arming"
    class="group relative flex cursor-pointer gap-3 border-b border-default px-4 transition-colors has-[a[data-row]:focus-visible]:bg-elevated has-[a[data-row]:focus-visible]:outline-2 has-[a[data-row]:focus-visible]:-outline-offset-2 has-[a[data-row]:focus-visible]:outline-primary sm:px-6"
    :class="[compact ? 'items-center py-2' : 'py-3', fresh && 'arrived', opened ? 'picked' : 'hover:bg-elevated/60']"
    :style="fresh ? { '--fresh': `${FRESH_MS}ms` } : undefined"
    @click="follow"
    @auxclick="follow"
  >
    <span
      v-if="fresh"
      class="absolute start-1.5 size-1.5 -translate-y-1/2 rounded-full bg-primary sm:start-2.5"
      :class="compact ? 'top-1/2' : 'top-6'"
      aria-hidden="true"
    />

    <component :is="tip" :text="stateText">
      <span class="relative flex shrink-0" :class="!compact && 'mt-1 self-start'">
        <UIcon :name="state.look.icon" class="size-4" :class="state.look.color" />
        <span
          v-if="conflicts"
          class="absolute -end-0.5 -bottom-0.5 size-2 rounded-full bg-error ring-2 ring-(--ui-bg) transition-colors group-hover:ring-(--ui-bg-elevated)"
        />
      </span>
    </component>

    <div class="min-w-0 flex-1">
      <div class="flex items-center gap-x-2 gap-y-1" :class="compact ? 'flex-nowrap' : 'flex-wrap'">
        <span v-if="compact" class="shrink-0 font-mono text-xs text-muted" dir="ltr"
          >{{ repoName }}<template v-if="item.number !== null">#{{ item.number }}</template></span
        >
        <!-- A compact title takes its direction from its own words. The hidden state text has a direction of its own, so it
             doesn't count, and neither would a title in <bdi>. -->
        <a
          ref="link"
          v-bind="linkTo"
          data-row
          :aria-current="opened || undefined"
          class="leading-6 font-medium text-highlighted transition-colors group-hover:text-primary focus-visible:outline-none"
          :class="[compact && 'truncate', branch ? 'font-mono text-[14px]' : 'text-[15px]']"
          :dir="compact ? 'auto' : undefined"
          @click="clickTitle"
          @keydown="onKey"
          ><span class="sr-only" dir="auto">{{ stateText }}: </span><template v-if="compact">{{ item.title }}</template
          ><bdi v-else>{{ item.title }}</bdi></a
        >
        <StackChip v-if="stack && compact" :place="stack.place" :stack="stack.value" :tip="tip" />
        <template v-if="settings.show.labels">
          <LabelTag v-for="label in labels" :key="label.name" :label="label" class="shrink-0" />
          <component :is="tip" v-if="moreLabels.length" :text="formatList(moreLabels)">
            <span class="inline-flex h-5 shrink-0 items-center font-mono text-xs text-muted tabular-nums">
              <span aria-hidden="true">+{{ formatNumber(moreLabels.length) }}</span>
              <span class="sr-only">{{ t('item.moreLabels', { names: formatList(moreLabels) }) }}</span>
            </span>
          </component>
        </template>
      </div>

      <div v-if="!compact" class="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] leading-5 text-muted">
        <span class="font-mono text-xs text-toned" dir="ltr"
          >{{ repoName }}<span v-if="item.number !== null" class="text-muted">#{{ item.number }}</span></span
        >
        <StackChip v-if="stack" :place="stack.place" :stack="stack.value" :tip="tip" />
        <span v-if="waitsOn.length">{{ t('item.stack.waitsOn', { numbers: formatList(waitsOn) }) }}</span>
        <span v-if="archived">{{ t('item.archived') }}</span>
        <!-- Out of the Tab order, like the faces: the row's stops are its title, its stack and its checks. -->
        <!-- A branch in the list is the reader's own, which needs no name. -->
        <i18n-t v-if="settings.show.author && item.author && !branch" keypath="item.by" tag="span" scope="global">
          <template #login>
            <PersonLink :who="item.author" tabindex="-1" class="align-bottom" />
          </template>
        </i18n-t>
        <component :is="tip" v-if="branch" :text="fullDate(item.updatedAt)">
          <span>{{ t('item.pushed', { time: updated }) }}</span>
        </component>
        <component :is="tip" v-else :text="t('item.opened', { time: fullDate(item.createdAt) })">
          <span>{{ t('item.updated', { time: updated }) }}</span>
        </component>
        <span v-if="diff" class="font-mono text-xs tabular-nums" dir="ltr">
          <span aria-hidden="true"
            ><span class="text-success">+{{ formatNumber(diff.additions) }}</span>
            <span class="ms-1 text-error">−{{ formatNumber(diff.deletions) }}</span></span
          >
          <span class="sr-only">{{
            t('item.diff', { added: formatNumber(diff.additions), removed: formatNumber(diff.deletions) })
          }}</span>
        </span>
      </div>
    </div>

    <div class="flex shrink-0 items-center gap-4 text-xs text-muted" :class="!compact && 'h-6 self-start'">
      <span v-if="settings.show.review" class="flex w-4 justify-center" :class="!review && 'max-sm:hidden'">
        <component :is="tip" v-if="review" :text="t(`filters.review.${review}`)">
          <UIcon :name="REVIEW_LOOKS[review].icon" class="size-4" :class="REVIEW_LOOKS[review].color" />
        </component>
        <span v-if="review" class="sr-only">{{ t(`filters.review.${review}`) }}</span>
      </span>
      <span v-if="settings.show.checks" class="flex w-4 justify-center">
        <!-- Modal, so the click that closes it doesn't also open the row it lands on. -->
        <UPopover v-if="item.checks && armed" v-model:open="checksOpen" modal :content="{ align: 'end' }">
          <UTooltip :text="t(`filters.checks.${item.checks}`)">
            <button type="button" :class="CHECKS_BUTTON" :aria-label="checksLabel">
              <UIcon :name="CHECK_LOOKS[item.checks].icon" class="size-4" :class="CHECK_LOOKS[item.checks].color" />
            </button>
          </UTooltip>
          <template #content>
            <CheckRuns :item="item" />
          </template>
        </UPopover>
        <button
          v-else-if="item.checks"
          type="button"
          :class="CHECKS_BUTTON"
          :aria-label="checksLabel"
          aria-haspopup="dialog"
          aria-expanded="false"
          @click="openChecks"
        >
          <UIcon :name="CHECK_LOOKS[item.checks].icon" class="size-4" :class="CHECK_LOOKS[item.checks].color" />
        </button>
      </span>
      <span v-if="settings.show.assignees" class="hidden w-14 justify-end sm:flex">
        <span v-if="item.assignees.length" class="flex flex-row-reverse items-center">
          <span class="sr-only">{{
            t('item.assignees', { names: formatList(item.assignees.map((p) => p.login)) })
          }}</span>
          <component :is="tip" v-if="moreFaces.length" :text="formatList(moreFaces)">
            <span
              class="relative -ms-1.5 grid h-5 min-w-5 place-items-center rounded-full bg-elevated px-1 font-mono text-[10px] text-toned ring-2 ring-(--ui-bg) group-hover:ring-(--ui-bg-elevated)"
              aria-hidden="true"
              >+{{ formatNumber(moreFaces.length) }}</span
            >
          </component>
          <PersonLink
            v-for="person in faces.toReversed()"
            :key="person.login"
            :who="person"
            :name="false"
            tabindex="-1"
            aria-hidden="true"
            class="relative -ms-1.5 flex rounded-full last:ms-0 hover:z-1"
          >
            <UAvatar
              :src="person.avatarUrl"
              alt=""
              size="2xs"
              class="ring-2 ring-(--ui-bg) transition-colors group-hover:ring-(--ui-bg-elevated)"
            />
          </PersonLink>
        </span>
      </span>
      <span v-if="settings.show.comments" class="flex w-10 items-center justify-end gap-1 font-mono tabular-nums">
        <template v-if="item.comments">
          <UIcon name="i-octicon-comment-16" class="size-4" />
          <span aria-hidden="true">{{ formatNumber(item.comments) }}</span>
          <span class="sr-only">{{ t('item.comments', { n: formatNumber(item.comments) }, item.comments) }}</span>
        </template>
      </span>
    </div>
  </div>
</template>
