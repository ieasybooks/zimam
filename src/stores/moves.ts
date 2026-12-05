// The lines the diff's files moved, once every one of them is diffed: a move may cross files, and is only sure when
// every text has been read, so every file is diffed for it, folded ones too. Generated files and diffs too big to work
// out line by line are left out.
import { computed } from 'vue'

import type { FileDiff } from '@/lib/diff'
import { findMoves, type FileMoves, type MoveInput } from '@/lib/moves'
import { diffOf, listedFiles } from '@/stores/pull'

const moves = computed<Map<string, FileMoves> | null>(() => {
  const input: MoveInput[] = []
  for (const file of listedFiles.value) {
    if (file.generated) continue
    const diff = diffOf(file)
    if (diff === null) return null
    if (typeof diff !== 'object' || diff.rewritten) continue
    input.push({ path: file.path, diff })
  }
  return findMoves(input)
})

/** The moves a file's diff takes part in, once known. */
export function movesOf(path: string, diff: FileDiff | null): FileMoves | null {
  const found = moves.value?.get(path)
  return found?.diff === diff ? found : null
}
