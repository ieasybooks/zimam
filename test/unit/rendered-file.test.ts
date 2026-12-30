import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { PullFile } from '@/stores/pull'

const BASE = 'a'.repeat(40)
const HEAD = 'b'.repeat(40)

// The pull request's store: GitHub's drawings of the files' texts, by `commit:path`, and the files read at commits.
const store = vi.hoisted(() => ({
  drawings: new Map<string, { html: string; front: string | null } | Error>(),
  reads: [] as string[],
  failing: new Set<string>(),
}))
vi.mock('@/stores/pull', () => ({
  // A drawing comes with where it was read.
  drawnOf: async (at: string) => {
    const drawn = store.drawings.get(at)
    if (!drawn || drawn instanceof Error) throw drawn ?? new Error('not drawn')
    const [commit, path] = at.split(':')
    return { ...drawn, repo: 'acme/web', commit, path }
  },
  bytesAt: async (commit: string, path: string, type: string) => {
    store.reads.push(`${commit.slice(0, 1)}:${path} ${type}`)
    if (store.failing.has(path)) throw new Error('network')
    return new Blob([path], { type })
  },
}))
vi.mock('@/stores/view', () => ({ placeLink: () => '/acme/web/pull/7', showPlace: vi.fn() }))
// Nuxt UI's skeleton needs its Vite plugin: a plain block stands in.
vi.mock('@/components/SkeletonLines.vue', async () => {
  const vue = await import('vue')
  return { default: vue.defineComponent({ setup: () => () => vue.h('div', { class: 'skeleton' }) }) }
})

const { default: RenderedFile } = await import('@/components/pull/RenderedFile.vue')
const { i18n } = await import('@/locale')

// jsdom keeps no bytes behind an address: each blob gets one of its own, and what's let go is noted.
let made = 0
const released: string[] = []
URL.createObjectURL = () => `blob:${++made}`
URL.revokeObjectURL = (url: string) => void released.push(url)

/** A file of the pull request, changed from the base to the head. */
function changed(path: string, sides: 'both' | 'added' | 'removed' = 'both'): PullFile {
  return {
    path,
    oldPath: null,
    status: sides === 'both' ? 'modified' : sides,
    at: HEAD,
    base: BASE,
    oldAt: sides === 'added' ? null : `${BASE}:${path}`,
    newAt: sides === 'removed' ? null : `${HEAD}:${path}`,
  } as PullFile
}
const show = (file: PullFile) =>
  mount(RenderedFile, {
    props: { file, link: 'https://github.com/acme/web/pull/1' },
    global: { plugins: [i18n] },
  })
const marked = (wrapper: ReturnType<typeof show>) =>
  wrapper.findAll('.rendered-text > *').map((block) => `${block.classes().join(' ')}|${block.text()}`)

enableAutoUnmount(afterEach)
beforeEach(() => {
  store.drawings = new Map()
  store.reads = []
  store.failing = new Set()
  made = 0
  released.length = 0
})

describe('a Markdown file shown rendered', () => {
  it('shows its new version as GitHub draws it, with the blocks its changes add and remove marked', async () => {
    store.drawings.set(`${BASE}:README.md`, { html: '<h1>Web</h1><p>Old intro</p>', front: null })
    store.drawings.set(`${HEAD}:README.md`, { html: '<h1>Web</h1><p>New intro</p>', front: null })
    const file = show(changed('README.md'))
    await flushPromises()
    expect(marked(file)).toEqual(['|Web', 'rendered-del|Old intro', 'rendered-add|New intro'])
  })

  it('shows the one version of a file it adds or removes, unmarked', async () => {
    store.drawings.set(`${HEAD}:NEW.md`, { html: '<p>Hello</p>', front: null })
    store.drawings.set(`${BASE}:OLD.md`, { html: '<p>Bye</p>', front: null })
    const added = show(changed('NEW.md', 'added'))
    const removed = show(changed('OLD.md', 'removed'))
    await flushPromises()
    expect([marked(added), marked(removed)]).toEqual([['|Hello'], ['|Bye']])
  })

  it('reads the images it shows from the repository at each version’s commit, and lets them go once gone', async () => {
    store.drawings.set(`${BASE}:docs/guide.md`, {
      html: '<p><img src="shot.png" alt="Shot"></p><p><img src="old.png" alt="Before"></p>',
      front: null,
    })
    store.drawings.set(`${HEAD}:docs/guide.md`, {
      html: '<p><img src="shot.png" alt="Shot"></p><p><img src="new.png" alt="After"></p><p><img src="gone.png" alt="Gone"></p>',
      front: null,
    })
    store.failing.add('docs/gone.png')
    const file = show(changed('docs/guide.md'))
    await flushPromises()
    expect(store.reads).toEqual([
      'b:docs/shot.png image/png',
      'a:docs/old.png image/png',
      'b:docs/new.png image/png',
      'b:docs/gone.png image/png',
    ])
    expect(file.findAll('img').map((image) => image.attributes('src'))).toEqual(['blob:1', 'blob:2', 'blob:3'])
    // An image GitHub couldn't give leaves its words.
    expect(file.text()).toContain('Gone')
    file.unmount()
    expect(released).toEqual(['blob:1', 'blob:2', 'blob:3'])
  })

  it('reads no file that isn’t an image by its name, nor one at a commit it wasn’t read at', async () => {
    const elsewhere = 'c'.repeat(40)
    store.drawings.set(`${HEAD}:README.md`, {
      html: `<p><img src="page.html" alt="Page"></p><p><img src="https://raw.githubusercontent.com/acme/web/${elsewhere}/x.png" alt="Other"></p>`,
      front: null,
    })
    const file = show(changed('README.md', 'added'))
    await flushPromises()
    expect(store.reads).toEqual([])
    expect(file.text()).toContain('Page')
    expect(file.find('img').attributes('src')).toBe(`https://raw.githubusercontent.com/acme/web/${elsewhere}/x.png`)
  })

  it('keeps nothing of the drawing before once GitHub can’t draw the file anew', async () => {
    store.drawings.set(`${HEAD}:docs/guide.md`, { html: '<p><img src="shot.png" alt="Shot"></p>', front: null })
    store.drawings.set(`${BASE}:docs/guide.md`, { html: '<p>Old</p>', front: null })
    const file = show(changed('docs/guide.md', 'added'))
    await flushPromises()
    expect(file.findAll('img')).toHaveLength(1)
    const next = 'd'.repeat(40)
    store.drawings.set(`${next}:docs/guide.md`, new Error('network'))
    await file.setProps({ file: { ...changed('docs/guide.md'), newAt: `${next}:docs/guide.md` } })
    await flushPromises()
    expect(file.text()).toContain("GitHub couldn't render this file.")
    expect(file.find('.rendered-text').element.childNodes).toHaveLength(0)
    expect(released).toEqual(['blob:1'])
  })

  it('says so when GitHub can’t draw it', async () => {
    store.drawings.set(`${HEAD}:README.md`, new Error('network'))
    const file = show(changed('README.md', 'added'))
    await flushPromises()
    expect(file.text()).toContain("GitHub couldn't render this file.")
  })
})
