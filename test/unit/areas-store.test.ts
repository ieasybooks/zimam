import { flushPromises } from '@vue/test-utils'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

import { currentFile, notePlace, scroller } from '@/components/pull/navigation'
import { parts } from '@/components/pull/parts'
import type { Changes, Listing } from '@/lib/changes'
import type { GitHub } from '@/lib/github'
import type { Pull } from '@/lib/pull'
import { countAs, dropRule, leftOut, ranked } from '@/stores/areas'
import { client, items, repos } from '@/stores/data'
import {
  areasState,
  awaitingAreas,
  fileOrder,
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
  viewedWhole,
} from '@/stores/pull'
import { settings } from '@/stores/settings'
import { openPull, pullScope } from '@/stores/view'
import type { Repo } from '@/types'

// jsdom has no media queries.
vi.hoisted(() => {
  globalThis.matchMedia = () => ({ matches: true, addEventListener: () => {} }) as unknown as MediaQueryList
})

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
  readCheckRuns: async () => ({ total: 0, runs: [] }),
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
  settings.areas = []
  settings.generated = []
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

describe('counting files as another area', () => {
  it('sets a rule for the file’s folder in its repository, which Undo takes back', async () => {
    await opened()
    const undo = countAs('server/api/**', 'frontend')
    expect(settings.areas).toEqual([{ repo: 'acme/web', pattern: 'server/api/**', area: 'frontend' }])
    await flushPromises()
    expect(areasOf().slice(0, 3)).toEqual([
      'app/pages/index.vue:frontend',
      'server/api/authors.ts:frontend',
      'server/api/books.ts:frontend',
    ])
    expect(listedFiles.value[1].place?.why).toEqual({ by: 'rule', rule: settings.areas[0] })
    undo()
    await flushPromises()
    expect(areasOf()[1]).toBe('server/api/authors.ts:backend')
  })

  it('takes back one change, whatever came after it', async () => {
    await opened()
    const undo = countAs('server/api/**', 'frontend')
    countAs('test/**', 'docs')
    undo()
    expect(settings.areas.map((rule) => [rule.pattern, rule.area])).toEqual([['test/**', 'docs']])
  })

  it('leaves a later change to the same folder to its own Undo', async () => {
    await opened()
    const undoFrontend = countAs('server/api/**', 'frontend')
    const undoCode = countAs('server/api/**', 'code')
    undoFrontend()
    expect(settings.areas.map((rule) => rule.area)).toEqual(['code'])
    undoCode()
    expect(settings.areas.map((rule) => rule.area)).toEqual(['frontend'])
    undoFrontend()
    expect(settings.areas).toEqual([])
    // A removal stands until a rule is set for its files again.
    countAs('server/api/**', 'tests')
    const undoDrop = dropRule(settings.areas[0])
    countAs('server/api/**', 'docs')
    undoDrop()
    expect(settings.areas.map((rule) => rule.area)).toEqual(['docs'])
  })

  it('leaves a later change to the same area alone, and takes its own back once the later ones are', async () => {
    await opened()
    const undoFirst = countAs('server/api/**', 'frontend')
    const undoCode = countAs('server/api/**', 'code')
    const undoAgain = countAs('server/api/**', 'frontend')
    undoFirst()
    expect(settings.areas.map((rule) => rule.area)).toEqual(['frontend'])
    undoAgain()
    expect(settings.areas.map((rule) => rule.area)).toEqual(['code'])
    // An Undo used is done: it doesn't take the change before it back too.
    undoAgain()
    expect(settings.areas.map((rule) => rule.area)).toEqual(['code'])
    undoCode()
    undoFirst()
    expect(settings.areas).toEqual([])
  })

  it('leaves a change another tab made to the same folder', async () => {
    await opened()
    const undo = countAs('server/api/**', 'frontend')
    settings.areas = [{ repo: 'acme/web', pattern: 'server/api/**', area: 'docs' }]
    undo()
    expect(settings.areas.map((rule) => rule.area)).toEqual(['docs'])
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
    expect(settings.areas.map((rule) => [rule.pattern, rule.area])).toEqual([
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
