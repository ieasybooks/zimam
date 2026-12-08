// The parts of the page beside its diff, a pull request's or two branches': each one's icon, and what the strip, the
// phone's bar and its heading say of it. And on a narrow screen, the sheet that takes the column's place, so anything
// on the page can show a part.
import { computed, ref, shallowRef, watch, watchEffect } from 'vue'

import { CHECK_LOOKS } from '@/components/looks'
import { columnOpen } from '@/components/pull/column'
import { isPost } from '@/lib/pull'
import type { PullPart } from '@/lib/refs'
import { shares } from '@/stores/areas'
import {
  commitsOnScreen,
  countedOf,
  freshCounts,
  pageParts,
  pull,
  runs,
  shownEntries,
  shownFiles,
  subject,
  viewed,
} from '@/stores/pull'
import { openStack, stackOnScreen, viewedIn } from '@/stores/stack'
import { large } from '@/stores/ui'
import { pullPart } from '@/stores/view'

/** The sheet, on a narrow screen, where the column would be. */
export const sheetOpen = ref(false)
/** The files' filter, while the tree is on screen, for `/` to focus. */
export const fileFilter = shallowRef<HTMLInputElement | null>(null)

/** Whether the column is open: on a narrow screen, the sheet in its place. */
const columnShown = computed({
  get: () => (large.value ? columnOpen.value : sheetOpen.value),
  set: (open: boolean) => {
    if (large.value) columnOpen.value = open
    else sheetOpen.value = open
  },
})

export function showPart(part: PullPart) {
  pullPart.value = part
  columnShown.value = true
}

/** The part on screen: the open one, while its column, or on a phone its sheet, is open. */
export const shownPart = computed(() => (columnShown.value ? pullPart.value : null))
// The stack reads its other layers while it's on screen, and the commits list what each commit changed.
watch(
  shownPart,
  (part) => {
    stackOnScreen.value = part === 'stack'
    commitsOnScreen.value = part === 'commits'
  },
  { immediate: true },
)

/** Opens the column at its part, or folds it. */
export function toggleColumn() {
  columnShown.value = !columnShown.value
}

/** Picks a part from the strip or the bar. On a wide screen, picking the open one again folds the column. */
export function pickPart(part: PullPart) {
  if (large.value && columnShown.value && pullPart.value === part) columnShown.value = false
  else showPart(part)
}

const ICONS: Record<PullPart, string> = {
  files: 'i-octicon-file-diff-16',
  conversation: 'i-octicon-comment-discussion-16',
  commits: 'i-octicon-git-commit-16',
  checks: 'i-octicon-checklist-16',
  areas: 'i-octicon-apps-16',
  stack: 'i-octicon-stack-16',
}

/**
 * The parts, in their order, with what's known of each. `count`: how many there are, or null while unknown. `fresh`:
 * how many are new since the last visit. `alert`: a look that asks for a look, as failing checks do. `viewed`: how
 * many files are viewed, once there are some: the stack's, in all its open layers.
 */
interface Facts {
  count: number | null
  fresh: number
  alert: { icon: string; color: string } | null
  viewed: { n: number; of: number } | null
}

export const parts = computed(() => {
  const current = subject.value
  const fresh = freshCounts.value
  const checks = current?.checks
  const none = { alert: null, viewed: null }
  const facts: Record<PullPart, Facts> = {
    files: {
      ...none,
      count: countedOf(shownFiles.value).length || null,
      fresh: fresh?.files ?? 0,
      viewed: viewed.value,
    },
    conversation: {
      ...none,
      count: pull.value ? shownEntries.value.filter(isPost).length : null,
      fresh: fresh?.comments ?? 0,
    },
    commits: { ...none, count: current?.commitCount ?? null, fresh: fresh?.commits ?? 0 },
    checks: {
      ...none,
      count: runs.value?.runs.length ?? null,
      fresh: 0,
      alert: checks && checks !== 'success' ? CHECK_LOOKS[checks] : null,
    },
    areas: { ...none, count: shares.value.length || null, fresh: 0 },
    stack: {
      ...none,
      count: openStack.value?.layers.length ?? null,
      fresh: 0,
      viewed: viewedIn(openStack.value?.layers ?? []),
    },
  }
  return pageParts.value.map((part) => ({ part, icon: ICONS[part], ...facts[part] }))
})
export type Part = (typeof parts.value)[number]

// A part the page hasn't, as two branches compared haven't the conversation, shows the files instead.
watchEffect(() => {
  if (!parts.value.some((each) => each.part === pullPart.value)) pullPart.value = 'files'
})
