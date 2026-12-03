// Which files' diffs are folded. A generated file's starts folded, and another folds once its file is viewed, and
// opens again once it isn't. Folded or opened by hand, or with all the others at once, it stays so until its file's
// viewed mark changes, or the file is hidden, as when the diff narrows to another area: its mark could change unseen.
// Other commits show other diffs, with viewed marks of their own, so they start afresh, as does another pull request.
// Kept here rather than in each file's diff, so it holds for the diffs not mounted too.
import { computed, reactive, watch } from 'vue'

import { fileMode, scope, shownFiles, viewedState, type PullFile } from '@/stores/pull'
import { openSubjectKey } from '@/stores/view'

/** Whether the diffs fold: while the files show in one scroll. One at a time, the file shows whole. */
export const diffsFold = computed(() => fileMode.value === 'all')

const byHand = reactive(new Map<string, boolean>())
watch([openSubjectKey, () => scope.value?.key], () => byHand.clear())
watch(
  () => new Map(shownFiles.value.map((file) => [file.path, viewedState(file)])),
  (now, before) => {
    for (const path of byHand.keys()) if (now.get(path) !== before.get(path)) byHand.delete(path)
  },
)

export const isDiffFolded = (file: PullFile) =>
  diffsFold.value && (byHand.get(file.path) ?? (file.generated || viewedState(file) === 'viewed'))

/** Folds a file's diff by hand, or opens it. */
export function foldDiff(file: PullFile, folded: boolean) {
  byHand.set(file.path, folded)
}

/** Opens a file's diff picked to read, folded only for being generated: one folded as viewed, or by hand, stays so. */
export function openPicked(file: PullFile) {
  if (file.generated && !byHand.has(file.path) && viewedState(file) !== 'viewed') byHand.set(file.path, false)
}

export function foldDiffs(folded: boolean) {
  for (const file of shownFiles.value) byHand.set(file.path, folded)
}

/** What folding them all can change, while the diffs fold: `all` folds a diff, `none` opens one. */
export const canFoldDiffs = computed(() =>
  diffsFold.value
    ? { all: shownFiles.value.some((file) => !isDiffFolded(file)), none: shownFiles.value.some(isDiffFolded) }
    : null,
)
