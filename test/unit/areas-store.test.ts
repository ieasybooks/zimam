import { flushPromises, mount } from '@vue/test-utils'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

import DiffSection from '@/components/pull/DiffSection.vue'
import { fileCard, tagTip } from '@/components/pull/fileCard'
import FileCard from '@/components/pull/FileCard.vue'
import FileTag from '@/components/pull/FileTag.vue'
import { currentFile, notePlace } from '@/components/pull/navigation'
import { parts } from '@/components/pull/parts'
import { scroller } from '@/components/pull/scroller'
import type { Changes, Listing } from '@/lib/changes'
import type { GitHub } from '@/lib/github'
import type { Pull } from '@/lib/pull'
import { i18n } from '@/locale'
import { leftOut, ranked } from '@/stores/areas'
import { client, items, repos } from '@/stores/data'
import {
  areasState,
  awaitingAreas,
  fileOrder,
  generatedWhy,
  listedFiles,
  onlyArea,
  refreshPull,
  revealFile,
  sectioned,
  sections,
  shownFiles,
  showOnly,
  subjects,
  viewed,
  headed,
  setViewed,
  viewedState,
  viewedWhole,
} from '@/stores/pull'
import { dropRule, linesOf, putRule } from '@/stores/rules'
import { settings } from '@/stores/settings'
import { openPull, pullScope } from '@/stores/view'
import type { Area, LongLines, Repo } from '@/types'

// jsdom has no media queries.
vi.hoisted(() => {
  globalThis.matchMedia = () => ({ matches: true, addEventListener: () => {} }) as unknown as MediaQueryList
})

// Nuxt UI's components need its Vite plugin. Plain stand-ins do here: a popover shows its content while open, and on
// closing asks its content where the focus goes, a button is a button with its label.
const { stand } = vi.hoisted(() => ({
  stand: (render: 'popover' | 'button' | 'box') => async () => {
    const vue = await import('vue')
    return {
      default: vue.defineComponent({
        props: {
          open: Boolean,
          label: { type: String, default: undefined },
          content: { type: Object, default: undefined },
        },
        setup(props, { slots }) {
          vue.watch(
            () => props.open,
            (open, was) => was && !open && props.content?.onCloseAutoFocus?.(new Event('focus', { cancelable: true })),
          )
          return () =>
            render === 'popover'
              ? vue.h('div', props.open ? slots.content?.() : [])
              : render === 'button'
                ? vue.h('button', { type: 'button' }, props.label ?? slots.default?.())
                : vue.h('span', slots.default?.())
        },
      }),
    }
  },
}))
vi.mock('@nuxt/ui/components/Popover.vue', stand('popover'))
vi.mock('@nuxt/ui/components/Button.vue', stand('button'))
vi.mock('@nuxt/ui/components/FieldGroup.vue', stand('box'))
vi.mock('@nuxt/ui/components/Icon.vue', stand('box'))
vi.mock('@nuxt/ui/components/Tooltip.vue', stand('box'))
const toasts = vi.hoisted(() => [] as { title: string; description?: string; actions?: { onClick: () => void }[] }[])
vi.mock('@nuxt/ui/composables', () => ({
  useToast: () => ({ add: (toast: (typeof toasts)[number]) => toasts.push(toast) }),
}))

// GitHub as the page reads it: the pull request, what it changed, and the folders around its files.
const github = vi.hoisted(() => ({
  heads: ['h1'] as string[],
  pullReads: 0,
  changes: new Map<string, Changes>(),
  // Folders by `commit:folder/`, manifests by `commit:path`, and every listing asked for.
  listings: new Map<string, Listing>(),
  manifests: new Map<string, string>(),
  listed: [] as string[],
  listingsFail: false,
  // Folders GitHub can't give.
  unreadable: new Set<string>(),
  // A read of listings held until let go, one of the pull request's changes, and one of a commit's.
  hold: null as Promise<void> | null,
  changesHold: null as Promise<void> | null,
  rangeHold: null as Promise<void> | null,
  textReads: 0,
  // What a commit changed.
  range: [] as ReturnType<typeof file>[],
}))
vi.mock('@/lib/pull', async (original) => ({
  ...(await original<typeof import('@/lib/pull')>()),
  readPull: async (_gh: unknown, _ref: unknown, onHeads?: (heads: Pull) => void) => {
    const next = pullAt(github.heads[Math.min(github.pullReads++, github.heads.length - 1)])
    onHeads?.(next)
    return next
  },
}))
vi.mock('@/lib/changes', async (original) => ({
  ...(await original<typeof import('@/lib/changes')>()),
  readChanges: async (_gh: unknown, heads: { headOid: string }) => {
    await github.changesHold
    return { changes: github.changes.get(heads.headOid)!, attributes: null }
  },
  readTexts: async (_gh: unknown, _repo: string, at: string[]) =>
    at.map((each) => ({ content: { text: github.manifests.get(each) ?? 'a\n' }, version: 'v' })),
  readVersions: async () => [],
  readRange: async (_gh: unknown, _repo: string, base: string) => {
    await github.rangeHold
    return { mergeBase: base, files: github.range, capped: false }
  },
  // A read that fails leaves its folders out, as GitHub's answers do.
  readListings: async (_gh: unknown, _repo: string, at: string[]) => {
    github.listed.push(...at)
    await github.hold
    if (github.listingsFail) return new Map()
    const readable = at.filter((each) => !github.unreadable.has(each))
    return new Map(readable.map((each) => [each, github.listings.get(each) ?? null]))
  },
  readAllTexts: async (_gh: unknown, _repo: string, at: string[]) => {
    github.textReads++
    return new Map(at.map((each) => [each, github.manifests.get(each) ?? null]))
  },
}))
vi.mock('@/lib/checks', async (original) => ({
  ...(await original<typeof import('@/lib/checks')>()),
  readCheckRuns: async () => ({ unread: 0, runs: [] }),
}))

const REF = { repo: 'acme/web', number: 1 }

function pullAt(head: string): Pull {
  return {
    id: 'P1',
    ref: REF,
    url: '',
    title: 'A thing',
    state: 'open',
    post: { id: 'post', url: '', author: null, role: null, createdAt: '', edited: false, html: '', hidden: null },
    mergedBy: null,
    mergedAt: null,
    updatedAt: '2026-11-30T10:00:00Z',
    base: 'main',
    head: 'thing',
    headOwner: 'acme',
    cross: false,
    baseOid: 'base',
    headOid: head,
    additions: 1,
    deletions: 0,
    changedFiles: 1,
    review: 'optional',
    merge: 'clean',
    behind: false,
    checks: null,
    labels: [],
    assignees: [],
    requested: [],
    verdicts: [],
    commits: [
      {
        oid: 'c1',
        short: 'c1',
        headline: 'c1',
        body: '',
        parent: 'base',
        at: '2026-11-30T09:00:00Z',
        author: { name: '', login: null, avatarUrl: '' },
        checks: null,
      },
    ],
    commitCount: 1,
    files: [],
    entries: [],
    threads: [],
    cut: false,
    stack: null,
  }
}

function file(path: string, additions = 1) {
  return {
    path,
    oldPath: null,
    status: 'added' as const,
    additions,
    deletions: 0,
    blob: path,
    patchId: null,
  }
}

// A Nuxt app: its server's files are the backend, its pages the frontend.
const FILES = [
  file('server/api/books.ts', 10),
  file('server/api/authors.ts', 5),
  file('app/pages/index.vue', 30),
  file('test/books.test.ts', 4),
  file('pnpm-lock.yaml', 900),
]

async function opened() {
  github.pullReads = 0
  github.listed = []
  openPull.value = { ...REF }
  await flushPromises()
}

// A promise and the way to settle it, for a read held until a test lets it go.
function held() {
  const gate: { open?: () => void } = {}
  const promise = new Promise<void>((resolve) => (gate.open = resolve))
  return { promise, open: () => gate.open?.() }
}

const areasOf = () => listedFiles.value.map((each) => `${each.path}:${each.place?.area ?? '-'}`)

beforeEach(() => {
  repos.value = new Map([['R1', { id: 'R1', fullName: REF.repo } as Repo]])
  items.value = new Map()
  settings.rules = []
  settings.longLines = 'scroll'
  settings.files = 'all'
  settings.fileOrder = 'areas'
  openPull.value = null
  pullScope.value = null
  client.value = {} as GitHub
  github.heads = ['h1']
  github.listingsFail = false
  github.unreadable = new Set()
  github.textReads = 0
  github.rangeHold = null
  // A commit changed one file in the server's folder.
  github.range = [file('server/api/books.ts', 3)]
  github.hold = null
  github.changesHold = null
  github.changes = new Map([['h1', { mergeBase: 'base', files: FILES, capped: false }]])
  github.listings = new Map([
    ['h1:', { files: ['nuxt.config.ts', 'package.json'], folders: ['app', 'server', 'test'] }],
    ['h1:server/', { files: [], folders: ['api'] }],
  ])
  github.manifests = new Map([['h1:package.json', JSON.stringify({ dependencies: { nuxt: '4' } })]])
})
afterAll(() => {
  openPull.value = null
})

const paths = () => shownFiles.value.map((each) => each.path)
const filesCount = () => parts.value.find((each) => each.part === 'files')?.count
const sectionsNow = () => sections.value?.map(({ section, files }) => `${section}:${files.length}`)

describe('a diff read by area', () => {
  it('has its files in their areas’ order, by folder within each, in sections', async () => {
    await opened()
    expect(paths()).toEqual([
      'server/api/authors.ts',
      'server/api/books.ts',
      'app/pages/index.vue',
      'test/books.test.ts',
      'pnpm-lock.yaml',
    ])
    expect(sectionsNow()).toEqual(['backend:2', 'frontend:1', 'tests:1', 'generated:1'])
    expect(sectioned.value).toBe(true)
  })

  it('has them by folder, read by folder, the generated ones in a section of their own after the rest', async () => {
    settings.fileOrder = 'folders'
    await opened()
    expect(paths()).toEqual([
      'app/pages/index.vue',
      'server/api/authors.ts',
      'server/api/books.ts',
      'test/books.test.ts',
      'pnpm-lock.yaml',
    ])
    expect(sectionsNow()).toEqual(['null:4', 'generated:1'])
  })

  it('shows none of them till their areas are read', async () => {
    const gate = held()
    github.hold = gate.promise
    await opened()
    expect(awaitingAreas.value).toBe(true)
    expect(paths()).toEqual([])
    gate.open()
    await flushPromises()
    expect(awaitingAreas.value).toBe(false)
    expect(paths()[0]).toBe('server/api/authors.ts')
  })

  it('shows them by folder once their areas take too long, and so until the reader picks an order', async () => {
    vi.useFakeTimers()
    try {
      const gate = held()
      github.hold = gate.promise
      await opened()
      vi.advanceTimersByTime(10_000)
      expect(fileOrder.value).toBe('folders')
      expect(paths()[0]).toBe('app/pages/index.vue')
      gate.open()
      await flushPromises()
      expect(paths()[0]).toBe('app/pages/index.vue')
      fileOrder.value = 'areas'
      await nextTick()
      expect(paths()[0]).toBe('server/api/authors.ts')
    } finally {
      vi.useRealTimers()
    }
  })

  it('shows one at a time the file picked while the files were still on their way', async () => {
    settings.files = 'one'
    const gate = held()
    github.changesHold = gate.promise
    await opened()
    // As a thread's place picked in the conversation does.
    currentFile.value = 'test/books.test.ts'
    gate.open()
    await flushPromises()
    expect(currentFile.value).toBe('test/books.test.ts')
  })

  it('has a section of one area, which the page draws as none', async () => {
    await opened()
    showOnly('backend')
    expect(sectionsNow()).toEqual(['backend:2'])
    expect(sectioned.value).toBe(false)
  })

  it('marks a section’s files all viewed from its heading, and all not viewed once they are', async () => {
    await opened()
    const { files } = sections.value!.find((each) => each.section === 'backend')!
    expect(files.length).toBeGreaterThan(1)
    const others = listedFiles.value.filter((each) => !files.includes(each))
    const heading = mount(DiffSection, { props: { section: 'backend', files }, global: { plugins: [i18n] } })
    const button = heading.get('button[aria-label="Every file in Backend viewed"]')
    expect(heading.get('button').attributes('aria-label')).toBe('Fold Backend')
    await heading.get('button').trigger('click')
    expect(heading.emitted('update:folded')).toEqual([[true]])
    setViewed(files.slice(0, 1), true)
    await nextTick()
    expect(button.attributes('aria-pressed')).toBe('mixed')

    await button.trigger('click')
    expect(files.map(viewedState)).toEqual(files.map(() => 'viewed'))
    expect(others.map(viewedState)).toEqual(others.map(() => null))
    expect(button.attributes('aria-pressed')).toBe('true')

    await button.trigger('click')
    expect(files.map(viewedState)).toEqual(files.map(() => null))
    expect(button.attributes('aria-pressed')).toBe('false')
    heading.unmount()
  })

  it('leaves the generated files out of what counts as viewed', async () => {
    await opened()
    const made = listedFiles.value.filter((each) => each.generated)
    setViewed(made, true)
    expect(viewed.value).toEqual({ n: 0, of: 4 })
    expect(filesCount()).toBe(4)
    // The ticks are kept with the pull request, past this test.
    setViewed(made, false)
  })

  it('reads changes of generated files alone viewed once they are, with the section that says why they’re folded', async () => {
    github.changes.set('h1', { mergeBase: 'base', files: [file('pnpm-lock.yaml', 900)], capped: false })
    await opened()
    expect(sectionsNow()).toEqual(['generated:1'])
    expect(headed('generated')).toBe(true)
    expect(filesCount()).toBeNull()
    expect(viewedWhole.value.all).toBe(false)
    setViewed(listedFiles.value, true)
    expect(viewedWhole.value.all).toBe(true)
    setViewed(listedFiles.value, false)
  })

  it('knows the file each test is named for, of its code', async () => {
    // Docs named as the code is don't count: the test would name neither.
    github.changes.set('h1', { mergeBase: 'base', files: [...FILES, file('docs/books.md')], capped: false })
    await opened()
    expect(subjects.value.get('test/books.test.ts')).toBe('server/api/books.ts')
  })
})

describe('the areas of a pull request’s files', () => {
  it('come once the folders around them are read, by the project there', async () => {
    await opened()
    expect(areasState.value).toBe('ready')
    expect(areasOf()).toEqual([
      'app/pages/index.vue:frontend',
      'server/api/authors.ts:backend',
      'server/api/books.ts:backend',
      'test/books.test.ts:tests',
      'pnpm-lock.yaml:-',
    ])
    // Each folder of a file the project may place is read once, at the head: not the tests'.
    expect(github.listed.toSorted()).toEqual(['h1:', 'h1:app/', 'h1:app/pages/', 'h1:server/', 'h1:server/api/'])
    // Largest first, without the generated lockfile.
    expect(ranked.value.map((share) => [share.area, share.lines, share.files.length])).toEqual([
      ['frontend', 30, 1],
      ['backend', 15, 2],
      ['tests', 4, 1],
    ])
    expect(leftOut.value.map((each) => each.path)).toEqual(['pnpm-lock.yaml'])
  })

  it('go by the paths alone when the folders can’t be read, and a refresh reads them again', async () => {
    github.listingsFail = true
    await opened()
    expect(areasState.value).toBe('paths')
    // Without the project, a Vue file is still the frontend's, and the server's folder says it's the backend.
    expect(areasOf().slice(0, 3)).toEqual([
      'app/pages/index.vue:frontend',
      'server/api/authors.ts:backend',
      'server/api/books.ts:backend',
    ])
    github.listingsFail = false
    github.listed = []
    await refreshPull()
    await flushPromises()
    expect(areasState.value).toBe('ready')
    expect(github.listed).toContain('h1:')
  })

  it('are read again on a refresh when a read after a push failed, keeping the areas they had', async () => {
    github.heads = ['h1', 'h2', 'h2']
    github.changes.set('h2', { mergeBase: 'base', files: FILES, capped: false })
    github.listings.set('h2:', github.listings.get('h1:')!)
    github.manifests.set('h2:package.json', github.manifests.get('h1:package.json')!)
    await opened()
    github.listingsFail = true
    await refreshPull()
    await flushPromises()
    expect(areasState.value).toBe('paths')
    expect(areasOf()).toContain('server/api/books.ts:backend')
    github.listingsFail = false
    github.listed = []
    await refreshPull()
    await flushPromises()
    expect(github.listed).toContain('h2:')
  })

  it('are read again at a push’s head, keeping the areas they had till then, and not on a refresh without one', async () => {
    github.heads = ['h1', 'h1', 'h2']
    github.changes.set('h2', { mergeBase: 'base', files: [...FILES, file('docs/guide.md')], capped: false })
    github.listings.set('h2:', github.listings.get('h1:')!)
    github.manifests.set('h2:package.json', github.manifests.get('h1:package.json')!)
    await opened()
    github.listed = []
    await refreshPull()
    await flushPromises()
    expect(github.listed).toEqual([])
    const gate = held()
    github.hold = gate.promise
    await refreshPull()
    await flushPromises()
    expect(areasOf()).toContain('server/api/books.ts:backend')
    // A file the push brings goes by the folders read till then.
    expect(areasOf()).toContain('docs/guide.md:docs')
    gate.open()
    await flushPromises()
    expect(github.listed.toSorted()).toEqual(['h2:', 'h2:app/', 'h2:app/pages/', 'h2:server/', 'h2:server/api/'])
    expect(areasOf()).toContain('docs/guide.md:docs')
  })
})

describe('the areas of a commit’s files', () => {
  it('read the folders around them too, which the whole diff can lack', async () => {
    // A file of an Expo app that a later commit took back: the whole diff changes only the README.
    github.changes.set('h1', { mergeBase: 'base', files: [file('README.md')], capped: false })
    github.range = [file('apps/handheld/src/session.ts')]
    github.listings.set('c1:apps/handheld/', { files: ['package.json'], folders: ['src'] })
    github.manifests.set('c1:apps/handheld/package.json', JSON.stringify({ dependencies: { expo: '54' } }))
    await opened()
    expect(github.listed).toEqual([])
    pullScope.value = { before: null, last: 'c1' }
    await flushPromises()
    expect(areasOf()).toEqual(['apps/handheld/src/session.ts:mobile'])
    expect(areasState.value).toBe('ready')
    expect(github.listed.toSorted()).toEqual(['c1:', 'c1:apps/', 'c1:apps/handheld/', 'c1:apps/handheld/src/'])
    // Back to all the changes and to the commit again, nothing is read twice.
    pullScope.value = null
    await flushPromises()
    pullScope.value = { before: null, last: 'c1' }
    await flushPromises()
    expect(github.listed).toHaveLength(4)
    expect(areasOf()).toEqual(['apps/handheld/src/session.ts:mobile'])
  })

  it('go by the head’s folders where the pull request’s files are in them too', async () => {
    github.range = [file('server/api/books.ts', 3), file('server/api/stats.ts')]
    await opened()
    github.listed = []
    pullScope.value = { before: null, last: 'c1' }
    await flushPromises()
    expect(github.listed).toEqual([])
    expect(areasOf()).toEqual(['server/api/books.ts:backend', 'server/api/stats.ts:backend'])
  })
})

describe('the areas, read in part', () => {
  it('keep what the folders that could be read say, and say some couldn’t', async () => {
    github.unreadable = new Set(['h1:server/'])
    await opened()
    expect(areasState.value).toBe('paths')
    expect(areasOf()[0]).toBe('app/pages/index.vue:frontend')
    expect(listedFiles.value[0].place?.why).toEqual({ by: 'project', framework: 'nuxt', root: '' })
  })

  it('are read once while texts mark files generated, and not at all for a page closed meanwhile', async () => {
    github.changes.set('h1', { mergeBase: 'base', files: [...FILES, file('gen/client.ts')], capped: false })
    github.manifests.set('h1:gen/client.ts', '// @generated\n')
    const gate = held()
    github.hold = gate.promise
    await opened()
    gate.open()
    await flushPromises()
    expect(github.listed.length).toBe(new Set(github.listed).size)
    expect(areasOf()).toContain('gen/client.ts:-')
    // Closed while its folders are read, a page reads no manifests for them.
    github.listed = []
    github.textReads = 0
    const again = held()
    github.hold = again.promise
    github.heads = ['h2']
    github.changes.set('h2', { mergeBase: 'base', files: FILES, capped: false })
    openPull.value = null
    await flushPromises()
    openPull.value = { ...REF }
    await flushPromises()
    openPull.value = null
    again.open()
    await flushPromises()
    expect(github.textReads).toBe(0)
  })

  it('need no folders where the paths say it all', async () => {
    github.changes.set('h1', { mergeBase: 'base', files: [file('README.md'), file('test/a.test.ts')], capped: false })
    await opened()
    expect(github.listed).toEqual([])
    expect(areasState.value).toBe('ready')
    expect(areasOf()).toEqual(['test/a.test.ts:tests', 'README.md:docs'])
  })
})

describe('narrowing the files to an area', () => {
  it('lasts while another commit’s files load, as that commit has some of its files', async () => {
    await opened()
    showOnly('backend')
    const gate = held()
    github.rangeHold = gate.promise
    pullScope.value = { before: null, last: 'c1' }
    await flushPromises()
    expect(onlyArea.value).toBe('backend')
    gate.open()
    await flushPromises()
    expect(onlyArea.value).toBe('backend')
    expect(shownFiles.value.map((each) => each.path)).toEqual(['server/api/books.ts'])
  })

  it('lasts while another commit’s folders are read, as its files can be in the area once they are', async () => {
    // The pull request changes one Expo app; a commit changed another, and a test, which a later commit took back.
    github.changes.set('h1', { mergeBase: 'base', files: [file('apps/handheld/src/app.tsx')], capped: false })
    github.listings = new Map([['h1:apps/handheld/', { files: ['package.json'], folders: ['src'] }]])
    github.manifests = new Map([['h1:apps/handheld/package.json', JSON.stringify({ dependencies: { expo: '54' } })]])
    github.range = [file('apps/watch/src/face.tsx'), file('test/face.test.ts')]
    github.listings.set('c1:apps/watch/', { files: ['package.json'], folders: ['src'] })
    github.manifests.set('c1:apps/watch/package.json', JSON.stringify({ dependencies: { expo: '54' } }))
    await opened()
    showOnly('mobile')
    const gate = held()
    github.hold = gate.promise
    pullScope.value = { before: null, last: 'c1' }
    await flushPromises()
    expect(onlyArea.value).toBe('mobile')
    gate.open()
    await flushPromises()
    expect(onlyArea.value).toBe('mobile')
    expect(shownFiles.value.map((each) => each.path)).toEqual(['apps/watch/src/face.tsx'])
  })

  it('shows only its files, and all of them again when it’s picked again', async () => {
    await opened()
    showOnly('backend')
    expect(shownFiles.value.map((each) => each.path)).toEqual(['server/api/authors.ts', 'server/api/books.ts'])
    showOnly('backend')
    expect(onlyArea.value).toBeNull()
    expect(shownFiles.value).toHaveLength(5)
  })

  it('shows every area again for a file asked for outside it', async () => {
    await opened()
    showOnly('backend')
    revealFile('server/api/books.ts')
    expect(onlyArea.value).toBe('backend')
    revealFile('app/pages/index.vue')
    expect(onlyArea.value).toBeNull()
  })

  it('starts a file shown alone in its stead at its top, and keeps the reader’s place in one that stays', async () => {
    vi.stubGlobal('CSS', { escape: (value: string) => value })
    settings.files = 'one'
    await opened()
    // The diff shows the Vue page, read halfway down.
    const box = document.createElement('div')
    const section = document.createElement('section')
    section.dataset.path = 'app/pages/index.vue'
    box.append(section)
    let top = 500
    Object.defineProperty(box, 'scrollTop', {
      get: () => top,
      set: (value: number) => {
        top = value
      },
    })
    box.getBoundingClientRect = () => ({ top: 0 }) as DOMRect
    section.getBoundingClientRect = () => ({ top: -top, height: 2000 }) as DOMRect
    scroller.value = box
    currentFile.value = 'app/pages/index.vue'
    // Narrowed to the frontend, the page stays where it was read.
    showOnly('frontend')
    await nextTick()
    const stays = notePlace()
    await stays()
    expect(top).toBe(500)
    // Narrowed to the backend, the list picks the server's first file before the diff draws it.
    showOnly('backend')
    await nextTick()
    expect(currentFile.value).toBe('server/api/authors.ts')
    const back = notePlace()
    section.dataset.path = 'server/api/authors.ts'
    await back()
    expect(top).toBe(0)
    scroller.value = null
    vi.unstubAllGlobals()
  })

  it('starts afresh with each pull request', async () => {
    await opened()
    showOnly('tests')
    openPull.value = null
    await flushPromises()
    await opened()
    expect(onlyArea.value).toBeNull()
  })
})

// The reader's rule that files of acme/web count as an area.
const countAs = (pattern: string, area: Area) => putRule({ kind: 'area', pattern, repo: 'acme/web', value: area })
const areaRules = () => settings.rules.map((rule) => rule.value)

describe('counting files as another area', () => {
  it('sets a rule for the file’s folder in its repository, which Undo takes back', async () => {
    await opened()
    const undo = countAs('server/api/**', 'frontend')
    expect(settings.rules).toEqual([
      { id: expect.any(String), kind: 'area', repo: 'acme/web', pattern: 'server/api/**', value: 'frontend' },
    ])
    await flushPromises()
    expect(areasOf().slice(0, 3)).toEqual([
      'app/pages/index.vue:frontend',
      'server/api/authors.ts:frontend',
      'server/api/books.ts:frontend',
    ])
    expect(listedFiles.value[1].place?.why).toEqual({ by: 'rule', rule: settings.rules[0] })
    undo()
    await flushPromises()
    expect(areasOf()[1]).toBe('server/api/authors.ts:backend')
  })

  it('takes back one change, whatever came after it', async () => {
    await opened()
    const undo = countAs('server/api/**', 'frontend')
    countAs('test/**', 'docs')
    undo()
    expect(settings.rules.map((rule) => [rule.pattern, rule.value])).toEqual([['test/**', 'docs']])
  })

  it('leaves a later change to the same folder to its own Undo', async () => {
    await opened()
    const undoFrontend = countAs('server/api/**', 'frontend')
    const undoCode = countAs('server/api/**', 'code')
    undoFrontend()
    expect(areaRules()).toEqual(['code'])
    undoCode()
    expect(areaRules()).toEqual(['frontend'])
    undoFrontend()
    expect(settings.rules).toEqual([])
    // A removal stands until a rule is set for its files again.
    countAs('server/api/**', 'tests')
    const undoDrop = dropRule(settings.rules[0])
    countAs('server/api/**', 'docs')
    undoDrop()
    expect(areaRules()).toEqual(['docs'])
  })

  it('leaves a later change to the same area alone, and takes its own back once the later ones are', async () => {
    await opened()
    const undoFirst = countAs('server/api/**', 'frontend')
    const undoCode = countAs('server/api/**', 'code')
    const undoAgain = countAs('server/api/**', 'frontend')
    undoFirst()
    expect(areaRules()).toEqual(['frontend'])
    undoAgain()
    expect(areaRules()).toEqual(['code'])
    // An Undo used is done: it doesn't take the change before it back too.
    undoAgain()
    expect(areaRules()).toEqual(['code'])
    undoCode()
    undoFirst()
    expect(settings.rules).toEqual([])
  })

  it('leaves a change another tab made to the same folder', async () => {
    await opened()
    const undo = countAs('server/api/**', 'frontend')
    settings.rules = [{ id: 'other', kind: 'area', repo: 'acme/web', pattern: 'server/api/**', value: 'docs' }]
    undo()
    expect(areaRules()).toEqual(['docs'])
  })

  it('lets a folder counted decide its files, whatever is counted for the folders around it, before or after', async () => {
    await opened()
    countAs('server/**', 'backend')
    countAs('server/api/**', 'frontend')
    countAs('server/**', 'code')
    await flushPromises()
    expect(areasOf()).toContain('server/api/books.ts:frontend')
    countAs('server/api/**', 'tests')
    await flushPromises()
    expect(areasOf()).toContain('server/api/books.ts:tests')
  })

  it('replaces a rule for the same files', async () => {
    await opened()
    countAs('server/api/**', 'frontend')
    countAs('server/api/**', 'code')
    countAs('/README.md', 'config')
    expect(settings.rules.map((rule) => [rule.pattern, rule.value])).toEqual([
      ['server/api/**', 'code'],
      ['/README.md', 'config'],
    ])
  })

  it('shows every area again once the area narrowed to has no files left', async () => {
    await opened()
    showOnly('tests')
    countAs('test/**', 'backend')
    await flushPromises()
    expect(onlyArea.value).toBeNull()
  })
})

const generatedFiles = () => listedFiles.value.filter((each) => each.generated).map((each) => each.path)

describe('the reader’s other rules', () => {
  it('say a file is generated, or a file GitHub calls generated isn’t, and Undo takes it back', async () => {
    await opened()
    expect(generatedFiles()).toEqual(['pnpm-lock.yaml'])
    const undo = putRule({ kind: 'generated', pattern: '/pnpm-lock.yaml', repo: 'acme/web', value: false })
    putRule({ kind: 'generated', pattern: 'test/**', repo: null, value: true })
    await flushPromises()
    expect(generatedFiles()).toEqual(['test/books.test.ts'])
    expect(generatedWhy(listedFiles.value.find((each) => each.path === 'pnpm-lock.yaml')!)).toBe('rule')
    // Not generated, the lockfile has an area of its own and counts.
    expect(areasOf()).toContain('pnpm-lock.yaml:deps')
    undo()
    await flushPromises()
    expect(generatedFiles()).toEqual(['test/books.test.ts', 'pnpm-lock.yaml'])
  })

  it('hold in their repository, or every one, the one for the repository first', async () => {
    await opened()
    putRule({ kind: 'area', pattern: 'server/**', repo: 'acme/api', value: 'docs' })
    await flushPromises()
    expect(areasOf()).toContain('server/api/books.ts:backend')
    putRule({ kind: 'area', pattern: 'server/**', repo: null, value: 'code' })
    await flushPromises()
    expect(areasOf()).toContain('server/api/books.ts:code')
    putRule({ kind: 'area', pattern: 'server/**', repo: 'Acme/Web', value: 'tests' })
    await flushPromises()
    expect(areasOf()).toContain('server/api/books.ts:tests')
  })
})

// A file's card, opened on its own.
async function openCard(path: string) {
  await opened()
  toasts.length = 0
  i18n.global.locale.value = 'en'
  const wrapper = mount(FileCard, { global: { plugins: [i18n] }, attachTo: document.body })
  fileCard.value = { path, anchor: document.body }
  await flushPromises()
  return wrapper
}
type Card = Awaited<ReturnType<typeof openCard>>
const words = (found: { text: () => string }[]) => found.map((part) => part.text()).join('')
// Each row as its kind, what the file is, and why.
const rows = (wrapper: Card) =>
  wrapper
    .findAll('dl > div')
    .map((row) => [row.find('dt').text(), row.find('dd .truncate').text(), words(row.findAll('dd p > span'))])
const change = async (wrapper: Card, row: number) => {
  await wrapper.findAll('dl > div')[row].find('button').trigger('click')
  await flushPromises()
}
// The files picked, how many of the diff's it changes, and where.
const picked = (wrapper: Card) => {
  const [files, where] = wrapper.findAll('[role="group"]').map((group) => group.find('[aria-pressed="true"]'))
  return [files.find('.truncate').text(), files.find('.tabular-nums').text(), where.text()]
}
// What the card says still decides for the file, if the choice doesn't.
const still = (wrapper: Card) => (wrapper.find('[data-still]').exists() ? wrapper.find('[data-still]').text() : null)
const everywhere = async (wrapper: Card) => {
  await wrapper.findAll('[role="group"]')[1].findAll('button')[1].trigger('click')
  await flushPromises()
}
const pick = async (wrapper: Card, value: string) => {
  await wrapper
    .findAll('.grid button')
    .find((button) => button.text() === value)!
    .trigger('click')
  await flushPromises()
}
// The file's place, and what its tag over the diff is named, for the file whose tag the card tests read.
const place = () => listedFiles.value.find((each) => each.path === 'server/api/books.ts')!.place!
const named = (lines: LongLines | null) => {
  const tag = mount(FileTag, { props: { path: 'server/api/books.ts', place: place(), lines } })
  const name = tag.attributes('aria-label')
  tag.unmount()
  return name
}

describe('a file’s card', () => {
  it('says what Zimam makes of a file, and why', async () => {
    const wrapper = await openCard('server/api/books.ts')
    expect(rows(wrapper)).toEqual([
      ['Area', 'Backend', expect.any(String)],
      ['Generated', 'No', 'Nothing marks it as generated'],
      ['Long lines', 'Scroll', 'Your Long lines setting'],
    ])
    wrapper.unmount()
  })

  it('makes a rule for long lines for the file’s type in every repository, which Undo takes back', async () => {
    const wrapper = await openCard('server/api/books.ts')
    await change(wrapper, 2)
    expect(picked(wrapper)).toEqual(['All ⁦.ts⁩ files', '3 files here', 'Every repository'])
    await pick(wrapper, 'Wrap')
    expect(settings.rules).toEqual([
      { id: expect.any(String), kind: 'lines', pattern: '*.ts', repo: null, value: 'wrap' },
    ])
    expect(fileCard.value).toBeNull()
    expect(toasts[0]).toMatchObject({
      title: 'Wrap long lines in all ⁦.ts⁩ files',
      description: 'Saved in Settings. It applies in every repository.',
    })
    toasts[0].actions![0].onClick()
    expect(settings.rules).toEqual([])
    wrapper.unmount()
  })

  it('counts a folder as an area in its repository, leaving the files a narrower rule keeps out of the count', async () => {
    putRule({ kind: 'area', pattern: 'server/api/books.ts', repo: 'acme/web', value: 'docs' })
    const wrapper = await openCard('server/api/authors.ts')
    await change(wrapper, 0)
    expect(picked(wrapper)).toEqual(['Files in ⁦server/api/⁩', '1 file here', 'acme/web'])
    await pick(wrapper, 'Frontend')
    expect(settings.rules.at(-1)).toMatchObject({
      kind: 'area',
      pattern: 'server/api/**',
      repo: 'acme/web',
      value: 'frontend',
    })
    expect(areasOf()).toEqual(expect.arrayContaining(['server/api/authors.ts:frontend', 'server/api/books.ts:docs']))
    wrapper.unmount()
  })

  it('says a generated file is in no area, and makes a rule that it isn’t generated for it alone', async () => {
    const wrapper = await openCard('pnpm-lock.yaml')
    expect(rows(wrapper)).toEqual([
      ['Area', 'None', "Generated files aren't in an area"],
      ['Generated', 'Yes', "On GitHub's list of generated files"],
      ['Long lines', 'Scroll', 'Your Long lines setting'],
    ])
    // Whatever a rule says, a generated file is in no area.
    expect(wrapper.findAll('dl > div')[0].find('button').exists()).toBe(false)
    await change(wrapper, 1)
    expect(picked(wrapper)).toEqual(['Just ⁦pnpm-lock.yaml⁩', '1 file here', 'acme/web'])
    await pick(wrapper, 'Not generated')
    expect(settings.rules).toEqual([
      { id: expect.any(String), kind: 'generated', pattern: '/pnpm-lock.yaml', repo: 'acme/web', value: false },
    ])
    fileCard.value = { path: 'pnpm-lock.yaml', anchor: document.body }
    await flushPromises()
    expect(rows(wrapper)[1]).toEqual(['Generated', 'No', 'Your rule for ⁦pnpm-lock.yaml⁩, in ⁦acme/web⁩'])
    wrapper.unmount()
  })

  it('starts a change from the reader’s own rule, which can go from the card too', async () => {
    putRule({ kind: 'lines', pattern: 'server/api/**', repo: 'acme/web', value: 'wrap' })
    const wrapper = await openCard('server/api/books.ts')
    expect(rows(wrapper)[2]).toEqual(['Long lines', 'Wrap', 'Your rule for the files in ⁦server/api/⁩, in ⁦acme/web⁩'])
    await change(wrapper, 2)
    expect(picked(wrapper)).toEqual(['Files in ⁦server/api/⁩', '2 files here', 'acme/web'])
    await wrapper.find('button[aria-label="Back"]').trigger('click')
    await flushPromises()
    const remove = wrapper
      .findAll('dl > div')[2]
      .findAll('button')
      .find((button) => button.text() === 'Remove')!
    await remove.trigger('click')
    expect(settings.rules).toEqual([])
    expect(toasts.at(-1)).toMatchObject({ title: 'Removed your rule for the files in ⁦server/api/⁩' })
    wrapper.unmount()
  })

  it('says when another of the reader’s rules would still decide for the file, and counts only what a choice decides', async () => {
    putRule({ kind: 'lines', pattern: '*.ts', repo: 'acme/web', value: 'scroll' })
    const wrapper = await openCard('server/api/books.ts')
    await change(wrapper, 2)
    expect(picked(wrapper)).toEqual(['All ⁦.ts⁩ files', '3 files here', 'acme/web'])
    expect(still(wrapper)).toBeNull()
    await everywhere(wrapper)
    expect(picked(wrapper)).toEqual(['All ⁦.ts⁩ files', 'no files here', 'Every repository'])
    expect(still(wrapper)).toBe('Your rule for all ⁦.ts⁩ files, in ⁦acme/web⁩, still decides for this file')
  })

  it('starts on a choice that decides for the file when the usual one wouldn’t', async () => {
    putRule({ kind: 'lines', pattern: 'server/**', repo: null, value: 'wrap' })
    const wrapper = await openCard('server/api/books.ts')
    await change(wrapper, 2)
    expect(picked(wrapper)).toEqual(['Files in ⁦server/api/⁩', '2 files here', 'Every repository'])
    await pick(wrapper, 'Scroll')
    expect(linesOf('acme/web', 'server/api/books.ts').value).toBe('scroll')
  })

  it('makes a rule for a file’s area alone at the root, where it has no folder', async () => {
    putRule({ kind: 'generated', pattern: '/pnpm-lock.yaml', repo: 'acme/web', value: false })
    const wrapper = await openCard('pnpm-lock.yaml')
    await change(wrapper, 0)
    expect(picked(wrapper)).toEqual(['Just ⁦pnpm-lock.yaml⁩', '1 file here', 'acme/web'])
  })

  it('makes a rule that a file is generated for it alone, in its repository', async () => {
    const wrapper = await openCard('server/api/books.ts')
    await change(wrapper, 1)
    expect(picked(wrapper)).toEqual(['Just ⁦books.ts⁩', '1 file here', 'acme/web'])
  })

  it('gives the keyboard back to the row it changed, and closes for another page', async () => {
    const wrapper = await openCard('server/api/books.ts')
    await change(wrapper, 1)
    await wrapper.find('button[aria-label="Back"]').trigger('click')
    await flushPromises()
    expect(document.activeElement?.closest('[data-kind]')?.getAttribute('data-kind')).toBe('generated')
    // Another pull request read before, with a file at the same path: the card was for the page it left.
    openPull.value = { ...REF, number: 2 }
    await flushPromises()
    openPull.value = { ...REF }
    await flushPromises()
    fileCard.value = { path: 'server/api/books.ts', anchor: document.body }
    openPull.value = { ...REF, number: 2 }
    await flushPromises()
    expect(fileCard.value).toBeNull()
  })

  it('gives the keyboard back to the tag it opened from once it closes', async () => {
    const wrapper = await openCard('server/api/books.ts')
    const tag = document.body.appendChild(document.createElement('button'))
    fileCard.value = { path: 'server/api/books.ts', anchor: tag }
    await flushPromises()
    fileCard.value = null
    await flushPromises()
    expect(document.activeElement).toBe(tag)
    tag.remove()
    wrapper.unmount()
  })

  it('takes the keyboard to what a rule can do once its files are picked', async () => {
    const wrapper = await openCard('server/api/books.ts')
    await change(wrapper, 2)
    expect(document.activeElement).toBe(wrapper.find('[data-values] button').element)
  })

  it('counts no generated file for an area, as no rule gives one an area', async () => {
    putRule({ kind: 'generated', pattern: 'server/api/authors.ts', repo: null, value: true })
    const wrapper = await openCard('server/api/books.ts')
    await change(wrapper, 0)
    expect(picked(wrapper)).toEqual(['Files in ⁦server/api/⁩', '1 file here', 'acme/web'])
  })

  it('puts a rule removed from it back with the toast’s Undo', async () => {
    putRule({ kind: 'lines', pattern: '*.ts', repo: null, value: 'wrap' })
    const before = settings.rules.map((rule) => ({ ...rule }))
    const wrapper = await openCard('server/api/books.ts')
    const remove = wrapper
      .findAll('dl > div')[2]
      .findAll('button')
      .find((button) => button.text() === 'Remove')!
    await remove.trigger('click')
    expect(settings.rules).toEqual([])
    toasts.at(-1)!.actions![0].onClick()
    expect(settings.rules).toEqual(before)
  })

  it('closes once its file is gone from the diff, as after a push', async () => {
    github.heads = ['h1', 'h2']
    github.changes.set('h2', {
      mergeBase: 'base',
      files: FILES.filter((each) => each.path !== 'test/books.test.ts'),
      capped: false,
    })
    await openCard('test/books.test.ts')
    expect(fileCard.value?.path).toBe('test/books.test.ts')
    await refreshPull()
    await flushPromises()
    expect(fileCard.value).toBeNull()
  })

  it('names how a rule makes the file’s long lines read on its tag, for screen readers and in its tooltip', async () => {
    await opened()
    expect(named(null)).toBe('Backend. Show how Zimam reads this file')
    expect(named('wrap')).toBe('Backend; long lines wrap, by your rule. Show how Zimam reads this file')
    expect(tagTip(place(), null)).not.toContain('long lines')
    // The tooltip says the reader's rule as the card does.
    countAs('server/api/**', 'backend')
    await flushPromises()
    expect(tagTip(place(), 'scroll')).toBe(
      'Your rule for the files in ⁦server/api/⁩, in ⁦acme/web⁩; long lines scroll, by your rule',
    )
  })
})
