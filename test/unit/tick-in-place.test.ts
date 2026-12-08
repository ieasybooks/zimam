import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, nextTick, reactive, ref } from 'vue'

import type { PullFile } from '@/stores/pull'

// Nuxt UI's icon needs its Vite plugin: a span stands in.
vi.mock('@nuxt/ui/components/Icon.vue', async () => {
  const vue = await import('vue')
  return { default: vue.defineComponent({ setup: () => () => vue.h('span') }) }
})

// The files shown, in one scroll, and which are viewed, as the pull request's store holds them.
const viewed = reactive(new Set<string>())
const shown = ref<PullFile[]>([])
vi.mock('@/stores/pull', () => ({
  shownFiles: shown,
  scope: ref(null),
  fileMode: ref('all'),
  revealFile: () => {},
  showThreadsFile: () => {},
  canTick: () => true,
  viewedPressed: (files: PullFile[]) => files.every((file) => viewed.has(file.path)),
  viewedState: (file: PullFile) => (viewed.has(file.path) ? 'viewed' : null),
  toggleViewed: (files: PullFile[]) => {
    const all = files.every((file) => viewed.has(file.path))
    for (const file of files)
      if (all) viewed.delete(file.path)
      else viewed.add(file.path)
  },
}))
// Each test opens a pull request afresh: the folds by hand of the one before are forgotten.
const pull = ref(0)
vi.mock('@/stores/view', () => ({ openSubjectKey: computed(() => `o/r#${pull.value}`) }))
vi.mock('@/components/pull/parts', () => ({ sheetOpen: ref(false) }))

const { isDiffFolded } = await import('@/components/pull/folds')
const { foldInPlace, inView, onBring, tickInPlace } = await import('@/components/pull/navigation')
const { scroller } = await import('@/components/pull/scroller')
const { default: ViewedButton } = await import('@/components/pull/ViewedButton.vue')
const { i18n } = await import('@/locale')

// jsdom lays nothing out. The diff here is a scroller 900px tall over three files, each as tall as its diff, or as its
// header once folded, as FileDiff draws them.
const HEADER = 45
const files = (['long.ts', 'next.ts', 'last.ts'] as const).map((path) => ({ path }) as PullFile)
const [long, next, last] = files
const OPEN: Record<string, number> = { 'long.ts': 4000, 'next.ts': 1200, 'last.ts': 800 }
const height = (file: PullFile) => (isDiffFolded(file) ? HEADER : OPEN[file.path])
let box: HTMLElement

/** Where a file's top is from the top of the scroller. */
function topOf(file: PullFile) {
  let top = 0 - box.scrollTop
  for (const each of files) {
    if (each === file) return top
    top += height(each)
  }
  return top
}
const rect = (top: number, tall: number) => ({ top, height: tall, bottom: top + tall }) as DOMRect

beforeEach(async () => {
  pull.value++
  viewed.clear()
  shown.value = files
  box = document.createElement('div')
  box.innerHTML = files.map((file) => `<section data-path="${file.path}"></section>`).join('')
  box.getBoundingClientRect = () => rect(0, 900)
  for (const section of box.querySelectorAll('section')) {
    const file = files.find((each) => each.path === section.dataset.path)!
    section.getBoundingClientRect = () => rect(topOf(file), height(file))
  }
  document.body.append(box)
  scroller.value = box
  // FilesView brings a file asked for to the top of the scroll.
  onBring((path) => (box.scrollTop += topOf(files.find((file) => file.path === path)!)))
  await nextTick()
})
afterEach(() => {
  box.remove()
  scroller.value = null
  onBring(null)
})

/** Partway through the long file: its header is stuck at the top, the next file far below. */
function readLong() {
  box.scrollTop = 1600
  inView.value = long.path
}

describe('ticking a file, or folding it, partway through it', () => {
  it('shows the file at the top, folded, with the next file right under it, from the Viewed button', async () => {
    readLong()
    await mount(ViewedButton, { props: { files: [long] }, global: { plugins: [i18n] } }).trigger('click')
    await vi.waitFor(() => expect(topOf(long)).toBe(0))
    expect(topOf(next)).toBe(HEADER)
  })

  it('does the same from the keys or the files tree', async () => {
    readLong()
    await tickInPlace([long])
    expect([topOf(long), topOf(next)]).toEqual([0, HEADER])
  })

  it('does the same when the file is folded by hand from its header', async () => {
    readLong()
    await foldInPlace(long, true)
    expect([topOf(long), topOf(next)]).toEqual([0, HEADER])
  })

  it('keeps the file being read in place when one above it folds or opens', async () => {
    box.scrollTop = 4600
    inView.value = next.path
    const reading = topOf(next)
    await tickInPlace([long])
    expect(topOf(next)).toBe(reading)
    await tickInPlace([long])
    expect(topOf(next)).toBe(reading)
  })

  it('leaves the place alone when a file below the one being read folds', async () => {
    readLong()
    await tickInPlace([last])
    expect([box.scrollTop, topOf(long)]).toEqual([1600, -1600])
  })
})
