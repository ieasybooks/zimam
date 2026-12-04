import { beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, nextTick, reactive, ref } from 'vue'

import type { PullFile } from '@/stores/pull'

// The diffs' folds read the files shown, which are viewed, the commits shown and how the files show from the store, and
// the open pull request from the address.
const viewed = reactive(new Set<string>())
const shown = ref<PullFile[]>([])
const scope = ref<{ key: string } | null>(null)
const mode = ref<'all' | 'one'>('all')
const pull = ref(0)
vi.mock('@/stores/pull', () => ({
  shownFiles: shown,
  scope,
  fileMode: mode,
  viewedState: (file: PullFile) => (viewed.has(file.path) ? 'viewed' : null),
}))
vi.mock('@/stores/view', () => ({ openSubjectKey: computed(() => `o/r#${pull.value}`) }))

const { canFoldDiffs, foldDiff, foldDiffs, isDiffFolded, openPicked } = await import('@/components/pull/folds')

const file = (path: string) => ({ path }) as PullFile
const [a, b, c] = ['a.ts', 'b.ts', 'c.ts'].map(file)
const folds = () => shown.value.map(isDiffFolded)

async function mark(...paths: string[]) {
  viewed.clear()
  for (const path of paths) viewed.add(path)
  await nextTick()
}

beforeEach(async () => {
  pull.value++
  shown.value = [a, b, c]
  scope.value = null
  mode.value = 'all'
  await mark()
})

describe('the diffs’ folds', () => {
  it('opens a generated file’s diff picked to read, but not one folded as viewed or by hand', async () => {
    const [lock, schema, types] = ['lock.yaml', 'schema.d.ts', 'types.d.ts'].map(
      (path) => ({ path, generated: true }) as PullFile,
    )
    shown.value = [lock, schema, types]
    await mark('schema.d.ts')
    foldDiff(types, true)
    for (const each of [lock, schema, types]) openPicked(each)
    expect(folds()).toEqual([false, true, true])
    openPicked(a)
    expect(isDiffFolded(a)).toBe(false)
  })

  it('folds a generated file’s diff from the start, until it’s opened', async () => {
    const made = { path: 'pnpm-lock.yaml', generated: true } as PullFile
    shown.value = [a, made]
    await nextTick()
    expect(folds()).toEqual([false, true])
    foldDiff(made, false)
    expect(folds()).toEqual([false, false])
  })

  it('folds a viewed file’s diff, and one folded or opened by hand stays so until its viewed mark changes', async () => {
    await mark('a.ts')
    expect(folds()).toEqual([true, false, false])
    foldDiff(a, false)
    foldDiff(b, true)
    foldDiff(c, true)
    expect(folds()).toEqual([false, true, true])
    // Unticked and ticked again, `a` folds as it's viewed; ticked and unticked, `b` opens as it isn't.
    await mark('b.ts')
    await mark('a.ts')
    expect(folds()).toEqual([true, false, true])
  })

  it('forgets the folds by hand of a file hidden, as its viewed mark could change unseen', async () => {
    await mark('c.ts')
    foldDiffs(true)
    // Generated files hidden, `c` changes in a push; once they show again, it opens as it's no longer viewed.
    shown.value = [a, b]
    await mark()
    shown.value = [a, b, c]
    await nextTick()
    expect(folds()).toEqual([true, true, false])
  })

  it('folds every file’s diff at once and opens every one, viewed ones too, and says what that can change', () => {
    foldDiff(a, true)
    expect(canFoldDiffs.value).toEqual({ all: true, none: true })
    foldDiffs(true)
    expect(folds()).toEqual([true, true, true])
    expect(canFoldDiffs.value).toEqual({ all: false, none: true })
    foldDiffs(false)
    expect(folds()).toEqual([false, false, false])
    expect(canFoldDiffs.value).toEqual({ all: true, none: false })
  })

  it('folds none one at a time, and a tick then still hands a diff back to its viewed mark', async () => {
    foldDiffs(false)
    mode.value = 'one'
    await mark('b.ts')
    expect(folds()).toEqual([false, false, false])
    expect(canFoldDiffs.value).toBeNull()
    mode.value = 'all'
    expect(folds()).toEqual([false, true, false])
  })

  it('starts afresh with other commits, and with another pull request', async () => {
    await mark('b.ts')
    foldDiffs(true)
    scope.value = { key: 'x..y' }
    await nextTick()
    expect(folds()).toEqual([false, true, false])
    foldDiffs(true)
    pull.value++
    await nextTick()
    expect(folds()).toEqual([false, true, false])
  })
})
