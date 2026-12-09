// The unchanged lines a file's diff folds away, and those the reader shows and folds back from their bars.
import { computed, reactive, watch, type Ref } from 'vue'

import { revealed, visibleBlocks, type FileDiff, type Fold, type Gap, type Reveal } from '@/lib/diff'

/** How many unchanged lines show around each change, and around each thread's line. */
const CONTEXT = 3

export function useGaps(diff: Readonly<Ref<FileDiff | null>>, anchors: () => Iterable<number>) {
  // Shown by hand, by line index. Another diff of the file (whitespace on or off) numbers its lines anew.
  const opened = reactive(new Set<number>())
  watch(diff, () => opened.clear())
  const blocks = computed(() =>
    diff.value ? visibleBlocks(diff.value, CONTEXT, { anchors: anchors(), open: opened }) : [],
  )
  function expand(gap: Gap, which: Reveal) {
    const { from, to } = revealed(gap, which)
    for (let index = from; index < to; index++) opened.add(index)
  }
  function foldBack(fold: Fold) {
    for (let index = fold.from; index < fold.to; index++) opened.delete(index)
  }
  return { blocks, expand, foldBack }
}
