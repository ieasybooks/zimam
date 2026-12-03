import { describe, expect, it, vi } from 'vitest'
import { computed, nextTick, reactive, ref } from 'vue'

import type { PullFile } from '@/stores/pull'

// The tree reads the files shown, which are viewed and the diff's sections, read by area, from the store, and the open
// pull request from the address.
const viewed = reactive(new Set<string>())
const shown = ref<PullFile[]>([])
const sections = ref<{ section: string | null; files: PullFile[] }[] | null>(null)
const sectioned = computed(() => (sections.value?.length ?? 0) > 1)
// The store's rule for which sections have rows of their own.
const headed = (section: string | null) => section === 'generated' || (!!section && sectioned.value)
const open = ref({ repo: 'o/r', number: 1 })
vi.mock('@/stores/pull', () => ({
  shownFiles: shown,
  sections,
  headed,
  allViewed: (files: PullFile[]) => files.length > 0 && files.every((file) => viewed.has(file.path)),
}))
vi.mock('@/stores/view', () => ({ openSubjectKey: computed(() => `${open.value.repo}#${open.value.number}`) }))

const { canFold, filter, foldAll, foldViewed, groups, isFolded, toggleFold } = await import('@/components/pull/tree')

const file = (path: string) => ({ path }) as PullFile
shown.value = ['src/a.ts', 'src/b.ts', 'docs/c.md'].map(file)

async function view(...paths: string[]) {
  for (const path of paths) viewed.add(path)
  await nextTick()
}
async function unview(path: string) {
  viewed.delete(path)
  await nextTick()
}

describe('the files tree’s folds', () => {
  it('folds a folder once its files are all viewed, and opens it again once one isn’t', async () => {
    await view('src/a.ts')
    expect(isFolded('src')).toBe(false)
    await view('src/b.ts')
    expect(isFolded('src')).toBe(true)
    await unview('src/b.ts')
    expect(isFolded('src')).toBe(false)
  })

  it('keeps a viewed folder opened by hand open, and one folded by hand folded', async () => {
    await view('src/b.ts')
    toggleFold('src')
    expect(isFolded('src')).toBe(false)
    await unview('src/a.ts')
    await view('src/a.ts')
    expect(isFolded('src')).toBe(false)
    toggleFold('docs')
    await view('docs/c.md')
    await unview('docs/c.md')
    expect(isFolded('docs')).toBe(true)
  })

  it('shows the folders that folded themselves open while the filter looks, and folds one by hand then', async () => {
    open.value = { repo: 'o/r', number: 2 }
    await nextTick()
    viewed.clear()
    await view('src/a.ts', 'src/b.ts', 'docs/c.md')
    filter.value = 'a.ts'
    expect(isFolded('src')).toBe(false)
    toggleFold('src')
    expect(isFolded('src')).toBe(true)
    filter.value = ''
    expect(isFolded('src')).toBe(true)
    expect(isFolded('docs')).toBe(true)
  })

  it('folds every folder at once, however deep, as by hand, and opens every one, viewed ones too', async () => {
    open.value = { repo: 'o/r', number: 4 }
    shown.value = ['src/lib/a.ts', 'src/b.ts', 'docs/c.md'].map(file)
    await nextTick()
    viewed.clear()
    await view('docs/c.md')
    expect(canFold.value).toEqual({ all: true, none: true, viewed: false })
    foldAll(true)
    expect(['src', 'src/lib', 'docs'].map(isFolded)).toEqual([true, true, true])
    expect(canFold.value).toEqual({ all: false, none: true, viewed: false })
    // Folded by hand, a folder stays folded once its files are all viewed and one isn't again.
    await view('src/lib/a.ts', 'src/b.ts')
    await unview('src/b.ts')
    expect(isFolded('src')).toBe(true)
    foldAll(false)
    expect(['src', 'src/lib', 'docs'].map(isFolded)).toEqual([false, false, false])
    // Opened at once, a viewed folder stays open once its files are viewed again, as one opened by hand does.
    await unview('docs/c.md')
    await view('docs/c.md')
    expect(isFolded('docs')).toBe(false)
    expect(canFold.value).toEqual({ all: true, none: false, viewed: true })
  })

  it('folds the viewed folders left open, as they fold themselves, and leaves the rest', async () => {
    open.value = { repo: 'o/r', number: 6 }
    shown.value = ['src/lib/a.ts', 'src/b.ts', 'docs/c.md'].map(file)
    await nextTick()
    viewed.clear()
    await view('src/lib/a.ts', 'docs/c.md')
    toggleFold('src/lib')
    toggleFold('docs')
    expect(canFold.value.viewed).toBe(true)
    // While the filter looks, they'd show open anyway.
    filter.value = 'c.md'
    expect(canFold.value.viewed).toBe(false)
    filter.value = ''
    foldViewed()
    expect(['src', 'src/lib', 'docs'].map(isFolded)).toEqual([false, true, true])
    expect(canFold.value.viewed).toBe(false)
    await unview('docs/c.md')
    expect(isFolded('docs')).toBe(false)
    await unview('src/lib/a.ts')
    expect(isFolded('src/lib')).toBe(false)
  })

  it('folds and opens only the folders the filter shows, and counts a folder holding one folder by its row', async () => {
    open.value = { repo: 'o/r', number: 5 }
    shown.value = ['packages/nuxt/src/a.ts', 'packages/nuxt/src/b.ts', 'docs/c.md'].map(file)
    await nextTick()
    viewed.clear()
    filter.value = 'a.ts'
    foldAll(true)
    filter.value = ''
    expect(isFolded('packages/nuxt/src')).toBe(true)
    expect(isFolded('packages')).toBe(false)
    expect(isFolded('docs')).toBe(false)
    foldAll(false)
    toggleFold('packages/nuxt/src')
    toggleFold('docs')
    // `packages` and `packages/nuxt` are open, but they show on `packages/nuxt/src`'s row, which is folded.
    expect(canFold.value).toEqual({ all: false, none: true, viewed: false })
  })

  it('groups a diff read by area: a group folds as a folder does, and so does a folder in it, apart from another group’s', async () => {
    open.value = { repo: 'o/r', number: 7 }
    const [a, b, test] = ['src/a.ts', 'src/b.ts', 'src/a.test.ts'].map(file)
    shown.value = [a, b, test]
    sections.value = [
      { section: 'code', files: [a, b] },
      { section: 'tests', files: [test] },
    ]
    await nextTick()
    viewed.clear()
    toggleFold('code:src')
    expect(isFolded('code:src')).toBe(true)
    expect(isFolded('tests:src')).toBe(false)
    await view('src/a.test.ts')
    expect(isFolded('tests:')).toBe(true)
    expect(isFolded('code:')).toBe(false)
    foldAll(true)
    expect(['code:', 'code:src', 'tests:', 'tests:src'].map(isFolded)).toEqual([true, true, true, true])
    foldAll(false)
    expect(['code:', 'code:src', 'tests:', 'tests:src'].map(isFolded)).toEqual([false, false, false, false])
    // The filter finding one group's files alone keeps the groups and their folds.
    toggleFold('tests:src')
    filter.value = 'test'
    expect(groups.value.map((group) => group.section)).toEqual(['tests'])
    expect(groups.value[0].tree.id).toBe('tests:')
    expect(isFolded('tests:src')).toBe(true)
    filter.value = ''
    sections.value = null
  })

  it('opens the generated files’ group while the filter finds a file in it, and folds it again after', async () => {
    open.value = { repo: 'o/r', number: 10 }
    const [a, made] = ['src/a.ts', 'pnpm-lock.yaml'].map(file)
    shown.value = [a, made]
    sections.value = [
      { section: 'code', files: [a] },
      { section: 'generated', files: [made] },
    ]
    await nextTick()
    filter.value = 'lock'
    expect(isFolded('generated:')).toBe(false)
    filter.value = ''
    expect(isFolded('generated:')).toBe(true)
    sections.value = null
  })

  it('gives files by folder no group row, and the generated files their own after them', async () => {
    open.value = { repo: 'o/r', number: 11 }
    const [a, made] = ['a.ts', 'pnpm-lock.yaml'].map(file)
    shown.value = [a, made]
    sections.value = [
      { section: null, files: [a] },
      { section: 'generated', files: [made] },
    ]
    await nextTick()
    // Nothing to fold but the generated group, which folds itself.
    expect(canFold.value.all).toBe(false)
    expect(canFold.value.none).toBe(true)
    sections.value = null
  })

  it('starts the generated files’ group folded, until it’s opened', async () => {
    open.value = { repo: 'o/r', number: 9 }
    const [a, made] = ['src/a.ts', 'pnpm-lock.yaml'].map(file)
    shown.value = [a, made]
    sections.value = [
      { section: 'code', files: [a] },
      { section: 'generated', files: [made] },
    ]
    await nextTick()
    expect(isFolded('generated:')).toBe(true)
    expect(isFolded('code:')).toBe(false)
    toggleFold('generated:')
    expect(isFolded('generated:')).toBe(false)
    foldAll(true)
    foldAll(false)
    expect(isFolded('generated:')).toBe(false)
    sections.value = null
  })

  it('folds a diff of one area as its own folders, with no group rows', async () => {
    open.value = { repo: 'o/r', number: 8 }
    shown.value = ['src/a.ts', 'src/b.ts'].map(file)
    sections.value = [{ section: 'code', files: shown.value }]
    await nextTick()
    foldAll(true)
    expect(isFolded('code:src')).toBe(true)
    expect(isFolded('code:')).toBe(false)
    sections.value = null
  })

  it('starts another pull request with none folded and no filter', async () => {
    filter.value = 'x'
    open.value = { repo: 'o/r', number: 3 }
    await nextTick()
    expect(filter.value).toBe('')
    expect(isFolded('docs')).toBe(false)
  })
})
