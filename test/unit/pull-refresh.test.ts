import { flushPromises } from '@vue/test-utils'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { triggerRef } from 'vue'

import type { Changes, Heads } from '@/lib/changes'
import type { GitHub } from '@/lib/github'
import type { Pull } from '@/lib/pull'
import { subjectKey } from '@/lib/refs'
import type { Layer } from '@/lib/stack'
import { client, items, repos, status } from '@/stores/data'
import {
  bytesAt,
  commitsInSight,
  commitsOnScreen,
  commitBusy,
  commitTick,
  commitTicked,
  commitTickable,
  contentOf,
  drawnOf,
  earlierCommits,
  filesState,
  freshCounts,
  generatedByText,
  generatedWhy,
  listedFiles,
  pageParts,
  picturesOf,
  pull,
  refreshPull,
  runs,
  setViewed,
  showCommits,
  shownFiles,
  ticksIn,
  viewedOfAll,
  viewedPressed,
  viewedWhole,
} from '@/stores/pull'
import { settings } from '@/stores/settings'
import { openPull, pullPart, pullScope } from '@/stores/view'
import type { Item, Repo } from '@/types'

// GitHub as the pull request page reads it: the pull request, what it changed, and its files' texts.
const github = vi.hoisted(() => ({
  pulls: [] as Pull[],
  // Each read of what a run changed and of files' versions, and the lane it went in.
  lanes: [] as string[],
  changes: new Map<string, Changes>(),
  // A read of what changed, held until let go, to look at the page meanwhile: any of them, or one head's or run's.
  hold: null as Promise<void> | null,
  holds: new Map<string, Promise<void>>(),
  // The checks of each head, held the same way.
  runHolds: new Map<string, Promise<void>>(),
  pullReads: 0,
  // What each read of the pull request was given of the read before it.
  known: [] as (Pull | undefined)[],
  // How many reads of the pull request fail, from the next one, and a read of it held until let go.
  pullFails: 0,
  pullHold: null as Promise<void> | null,
  changeReads: [] as string[],
  // The reads of what changed that fail, by head, or by the run of commits they're of.
  failing: new Set<string>(),
  // What runs of commits changed, by `base..head`, and the files' texts by `commit:path`, some held until let go.
  ranges: new Map<string, Changes['files']>(),
  texts: new Map<string, string>(),
  // The binary files' sizes, by `commit:path`: their texts aren't given.
  binaries: new Map<string, number>(),
  // Texts' versions, by `commit:path`, where a test tells them apart: any other text's is `v`.
  textVersions: new Map<string, string>(),
  textHolds: new Map<string, Promise<void>>(),
  // Whether GitHub fails every read of texts.
  textsDown: false,
  // The repository's .gitattributes at each head.
  attributes: new Map<string, string>(),
  // Files' versions, by `commit:path`, as read without their texts.
  versions: new Map<string, string>(),
  // The runs of commits GitHub lists only some files of, by `base..head`.
  capped: new Set<string>(),
  // Each read of a blob's bytes, by its id and type, or of a file's at a commit, and how many from the next fail.
  blobReads: [] as string[],
  blobFails: 0,
  // Each Markdown text GitHub was asked to draw, where, and how many from the next fail.
  drawings: [] as string[],
  drawFails: 0,
}))
vi.mock('@/lib/pull', async (original) => ({
  ...(await original<typeof import('@/lib/pull')>()),
  readPull: async (_gh: unknown, _ref: unknown, onHeads?: (heads: Pull) => void, known?: Pull) => {
    github.known.push(known)
    if (github.pullFails > 0) {
      github.pullFails--
      github.pullReads++
      throw new Error('network')
    }
    const next = github.pulls[Math.min(github.pullReads++, github.pulls.length - 1)]
    onHeads?.(next)
    await github.pullHold
    return next
  },
}))
vi.mock('@/lib/changes', async (original) => ({
  ...(await original<typeof import('@/lib/changes')>()),
  readChanges: async (_gh: unknown, heads: Heads) => {
    github.changeReads.push(heads.headOid)
    await github.hold
    await github.holds.get(heads.headOid)
    if (github.failing.has(heads.headOid)) throw new Error('network')
    return { changes: github.changes.get(heads.headOid)!, attributes: github.attributes.get(heads.headOid) ?? null }
  },
  readRange: async (gh: { lane?: string }, _repo: string, base: string, head: string) => {
    const run = `${base}..${head}`
    github.changeReads.push(run)
    github.lanes.push(`${run} ${gh.lane ?? 'rest'}`)
    await github.holds.get(run)
    if (github.failing.has(run)) throw new Error('network')
    return { mergeBase: base, files: github.ranges.get(run) ?? [file('one.ts')], capped: github.capped.has(run) }
  },
  readTexts: async (_gh: unknown, _repo: string, at: string[]) => {
    // GitHub fails a read or not as it's asked, however long its answer takes.
    const down = github.textsDown
    await Promise.all(at.map((each) => github.textHolds.get(each) ?? Promise.resolve()))
    if (down) return at.map(() => ({ content: { failed: true }, version: undefined }))
    return at.map((each) =>
      github.binaries.has(each)
        ? { content: { binary: github.binaries.get(each)! }, version: `blob-${each}` }
        : { content: { text: github.texts.get(each) ?? 'a\n' }, version: github.textVersions.get(each) ?? 'v' },
    )
  },
  readVersions: async (gh: { lane?: string }, _repo: string, at: string[]) => {
    github.lanes.push(`${at.join(' ')} ${gh.lane ?? 'rest'}`)
    return new Map(at.flatMap((each) => (github.versions.has(each) ? [[each, github.versions.get(each)!]] : [])))
  },
}))
vi.mock('@/lib/media', async (original) => ({
  ...(await original<typeof import('@/lib/media')>()),
  readBlob: async (_gh: unknown, _repo: string, oid: string, type: string) => {
    github.blobReads.push(`${oid} ${type}`)
    if (github.blobFails > 0) {
      github.blobFails--
      throw new Error('network')
    }
    return new Blob([oid], { type })
  },
  readFileAt: async (_gh: unknown, _repo: string, commit: string, path: string, type: string) => {
    github.blobReads.push(`${commit}:${path} ${type}`)
    return new Blob([path], { type })
  },
}))
vi.mock('@/lib/rendered', async (original) => ({
  ...(await original<typeof import('@/lib/rendered')>()),
  drawMarkdown: async (_gh: unknown, _repo: string, text: string) => {
    github.drawings.push(text)
    if (github.drawFails > 0) {
      github.drawFails--
      throw new Error('network')
    }
    return { html: `<p>${text}</p>`, front: null }
  },
}))
vi.mock('@/lib/checks', async (original) => ({
  ...(await original<typeof import('@/lib/checks')>()),
  readCheckRuns: async (_gh: unknown, read: Pull) => {
    await github.runHolds.get(read.headOid)
    return { unread: 0, runs: [{ name: read.headOid, detail: null, state: 'success', url: null }] }
  },
}))

const REF = { repo: 'acme/web', number: 1 }

function pullAt(head: string, extra: Partial<Pull> = {}): Pull {
  return {
    id: 'P1',
    ref: REF,
    url: 'https://github.com/acme/web/pull/1',
    title: 'Add a thing',
    state: 'open',
    post: { id: 'post', url: '', author: null, role: null, createdAt: '', edited: false, html: '', hidden: null },
    mergedBy: null,
    mergedAt: null,
    updatedAt: '2026-11-25T10:00:00Z',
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
    commits: [],
    commitCount: 1,
    files: [],
    entries: [],
    threads: [],
    cut: false,
    stack: null,
    ...extra,
  }
}

const file = (path: string) => ({
  path,
  oldPath: null,
  status: 'added' as const,
  additions: 1,
  deletions: 0,
  blob: path,
  patchId: null as string | null,
})

// A file as a commit leaves it, changed, by its blob.
const modified = (blob: string) => ({ ...file('gen.ts'), status: 'modified' as const, blob })

const commit = (oid: string, parent: string) => ({
  oid,
  short: oid,
  headline: oid,
  body: '',
  parent,
  at: '2026-11-25T09:00:00Z',
  author: { name: '', login: null, avatarUrl: '' },
  checks: null,
})

function listItem(updatedAt: string, extra: Partial<Item> = {}): Item {
  return {
    id: 'P1',
    kind: 'pr',
    repoId: 'R1',
    number: 1,
    title: 'Add a thing',
    url: REF.repo,
    state: 'open',
    notPlanned: false,
    author: null,
    assignees: [],
    labels: [],
    comments: 0,
    createdAt: '2026-11-20T10:00:00Z',
    updatedAt,
    review: 'optional',
    checks: null,
    merge: 'clean',
    diff: { additions: 1, deletions: 0 },
    ...extra,
  }
}

async function opened(...pulls: Pull[]) {
  github.pulls = pulls
  github.pullReads = 0
  github.known = []
  github.changeReads = []
  openPull.value = { ...REF }
  await flushPromises()
}

beforeEach(() => {
  // The repository the list's copy is in, by which it's found before the page says its id.
  repos.value = new Map([['R1', { id: 'R1', fullName: REF.repo } as Repo]])
  status.value.syncedAt = null
  github.ranges = new Map()
  github.texts = new Map()
  github.binaries = new Map()
  github.textVersions = new Map()
  github.textHolds = new Map()
  github.textsDown = false
  github.attributes = new Map()
  github.versions = new Map()
  github.capped = new Set()
  settings.rules = []
  github.pullFails = 0
  github.pullHold = null
  openPull.value = null
  pullScope.value = null
  commitsOnScreen.value = false
  github.failing = new Set()
  // A client whose reads say which lane they went in: ahead of the others, or in turn.
  client.value = { first: () => ({ lane: 'first' }) } as unknown as GitHub
  github.lanes = []
  items.value = new Map()
  github.hold = null
  github.holds = new Map()
  github.runHolds = new Map()
  github.changes = new Map([
    ['h1', { mergeBase: 'base', files: [file('one.ts')], capped: false }],
    ['h2', { mergeBase: 'base', files: [file('one.ts'), file('two.ts')], capped: false }],
  ])
})
afterAll(() => {
  openPull.value = null
})

// A promise and the way to settle it, for a read held until a test lets it go.
function held() {
  const gate: { open?: () => void; fail?: (error: Error) => void } = {}
  const promise = new Promise<void>((resolve, reject) => {
    gate.open = resolve
    gate.fail = reject
  })
  return { promise, open: () => gate.open?.(), fail: () => gate.fail?.(new Error('network')) }
}

const seenOf = () =>
  JSON.parse(localStorage.getItem('zimam:seen:') ?? '{}')['acme/web#1'] as
    | { head: string; ticked: Record<string, string[]> }
    | undefined

// What a sync brings: the list's copy of the pull request.
function listed(updatedAt: string, extra: Partial<Item> = {}) {
  items.value.set('P1', listItem(updatedAt, extra))
  triggerRef(items)
}

// What a sync brings of a stack of two: the list's copies of the open pull request, on top, and the layer below it.
function listedBoth(extra: Partial<Item> = {}, updatedAt = '2026-11-25T10:00:00Z') {
  items.value.set(
    'P2',
    listItem(updatedAt, { id: 'P2', number: 2, stack: { number: 9, position: 1, size: 2 }, ...extra }),
  )
  listed('2026-11-25T10:00:00Z', { stack: { number: 9, position: 2, size: 2 } })
}

function setSight(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true })
  document.dispatchEvent(new Event('visibilitychange'))
}

// Syncs a minute apart as the clock goes, and how many times the page was read by the end of each.
async function syncsOverTime(times: number) {
  let now = Date.now()
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
  const reads: number[] = []
  for (let sync = 0; sync < times; sync++) {
    now += 60_000
    status.value.syncedAt = now
    await flushPromises()
    reads.push(github.pullReads)
  }
  clock.mockRestore()
  return reads
}

/** The files the diff shown marks generated. */
const generated = () => listedFiles.value.filter((each) => each.generated).map((each) => each.path)

describe('reading the open pull request again', () => {
  it('takes the new conversation without reading the same changes again', async () => {
    await opened(pullAt('h1'), pullAt('h1', { title: 'Add a better thing' }))
    expect(pull.value?.title).toBe('Add a thing')
    await refreshPull()
    expect(pull.value?.title).toBe('Add a better thing')
    expect(github.changeReads).toEqual(['h1'])
  })

  it('gives each read again the read before, which keeps what can’t have changed, and a first read nothing', async () => {
    const first = pullAt('h1')
    await opened(first, pullAt('h1', { title: 'Add a better thing' }))
    await refreshPull()
    expect(github.known).toEqual([undefined, first])
  })

  it('reads what a new head changed before showing it, so files never mix two heads', async () => {
    await opened(pullAt('h1'), pullAt('h2'))
    expect(shownFiles.value.map((shown) => shown.path)).toEqual(['one.ts'])
    const gate: { open?: () => void } = {}
    github.hold = new Promise((resolve) => (gate.open = resolve))
    const refreshing = refreshPull()
    await flushPromises()
    // Still the old head and its files while the new changes are read.
    expect(pull.value?.headOid).toBe('h1')
    expect(shownFiles.value.map((shown) => [shown.path, shown.at])).toEqual([['one.ts', 'h1']])
    gate.open?.()
    await refreshing
    expect(pull.value?.headOid).toBe('h2')
    expect(shownFiles.value.map((shown) => [shown.path, shown.at])).toEqual([
      ['one.ts', 'h2'],
      ['two.ts', 'h2'],
    ])
    expect(github.changeReads).toEqual(['h1', 'h2'])
  })

  it('reads it again when the list says it changed, but not for a change the page already has', async () => {
    await opened(pullAt('h1'), pullAt('h1', { title: 'Commented on', updatedAt: '2026-11-25T10:05:00Z' }))
    items.value.set('P1', listItem('2026-11-25T10:00:00Z'))
    triggerRef(items)
    await flushPromises()
    expect(github.pullReads).toBe(1)

    // A sync finds a new comment.
    items.value.set('P1', listItem('2026-11-25T10:05:00Z'))
    triggerRef(items)
    await flushPromises()
    expect(github.pullReads).toBe(2)
    expect(pull.value?.title).toBe('Commented on')

    // Its checks finished, which doesn't change its update time.
    github.pulls.push(pullAt('h1', { updatedAt: '2026-11-25T10:05:00Z', checks: 'success' }))
    items.value.set('P1', listItem('2026-11-25T10:05:00Z', { checks: 'success' }))
    triggerRef(items)
    await flushPromises()
    expect(github.pullReads).toBe(3)
    expect(pull.value?.checks).toBe('success')

    // The same again, from another sync: the page has it already.
    items.value.set('P1', listItem('2026-11-25T10:05:00Z', { checks: 'success', comments: 0 }))
    triggerRef(items)
    await flushPromises()
    expect(github.pullReads).toBe(3)
  })

  it('reads once more after a read asked for while one is on its way', async () => {
    await opened(pullAt('h1'), pullAt('h1', { title: 'Second' }), pullAt('h1', { title: 'Third' }))
    const first = refreshPull()
    void refreshPull()
    await first
    expect(github.pullReads).toBe(3)
    expect(pull.value?.title).toBe('Third')
  })

  it("doesn't let a slow first read of the changes undo a refresh after a push", async () => {
    const first = held()
    github.holds.set('h1', first.promise)
    await opened(pullAt('h1'), pullAt('h2'))
    await refreshPull()
    expect(listedFiles.value.map((shown) => [shown.path, shown.at])).toEqual([
      ['one.ts', 'h2'],
      ['two.ts', 'h2'],
    ])
    first.open()
    await flushPromises()
    expect(listedFiles.value.map((shown) => shown.path)).toEqual(['one.ts', 'two.ts'])
  })

  it("doesn't let a slow first read that fails undo a refresh after a push", async () => {
    const first = held()
    github.holds.set('h1', first.promise)
    await opened(pullAt('h1'), pullAt('h2'))
    await refreshPull()
    first.fail()
    await flushPromises()
    expect(shownFiles.value.map((shown) => shown.path)).toEqual(['one.ts', 'two.ts'])
  })

  it('reads again what a new head changed when reading it failed, though the head stays', async () => {
    await opened(pullAt('h1'), pullAt('h2'))
    github.failing.add('h2')
    await refreshPull()
    expect(pull.value?.headOid).toBe('h2')
    expect(filesState.value).toBe('failed')
    github.failing.delete('h2')
    await refreshPull()
    expect(filesState.value).toBe('ready')
    expect(shownFiles.value.map((shown) => [shown.path, shown.at])).toEqual([
      ['one.ts', 'h2'],
      ['two.ts', 'h2'],
    ])
    // Once read, the same head's changes aren't read again.
    await refreshPull()
    expect(github.changeReads).toEqual(['h1', 'h2', 'h2'])
  })

  it('reads again what the commits shown changed when reading it failed', async () => {
    const commits = [commit('c1', 'base'), commit('c2', 'c1')]
    pullScope.value = { before: null, last: 'c2' }
    github.failing.add('c1..c2')
    await opened(pullAt('c2', { commits, commitCount: 2 }))
    expect(filesState.value).toBe('failed')
    github.failing.delete('c1..c2')
    await refreshPull()
    await flushPromises()
    expect(filesState.value).toBe('ready')
    expect(listedFiles.value.map((shown) => [shown.path, shown.at])).toEqual([['one.ts', 'c2']])
  })

  it("reads again the texts GitHub couldn't give, though the head stays", async () => {
    github.textsDown = true
    await opened(pullAt('h1'), pullAt('h1'))
    expect(contentOf('h1:one.ts')).toEqual({ failed: true })
    github.textsDown = false
    await refreshPull()
    await flushPromises()
    expect(contentOf('h1:one.ts')).toEqual({ text: 'a\n' })
  })

  it('keeps a text a Refresh found, though an earlier Refresh fails to read it after', async () => {
    github.textsDown = true
    await opened(pullAt('h1'), pullAt('h1'))
    // GitHub fails the first Refresh's read again, but slowly: the reader refreshes again, and that read finds it.
    const slow = held()
    github.textHolds.set('h1:one.ts', slow.promise)
    await refreshPull()
    await flushPromises()
    github.textsDown = false
    github.textHolds.delete('h1:one.ts')
    await refreshPull()
    await flushPromises()
    expect(contentOf('h1:one.ts')).toEqual({ text: 'a\n' })
    slow.open()
    await flushPromises()
    expect(contentOf('h1:one.ts')).toEqual({ text: 'a\n' })
  })

  it("reads again what a commit changed for the commits list's ticks when reading it failed, and then no more", async () => {
    // The reader ticks files a commit at a time, as another tab saved.
    const seen = { 'acme/web#1': { at: 1, head: 'c2', ticked: { 'one.ts': ['v1>v2'] } } }
    localStorage.setItem('zimam:seen:', JSON.stringify(seen))
    dispatchEvent(new StorageEvent('storage', { key: 'zimam:seen:', newValue: JSON.stringify(seen) }))
    const commits = [commit('c1', 'base'), commit('c2', 'c1')]
    github.changes.set('c2', { mergeBase: 'base', files: [file('one.ts')], capped: false })
    github.failing.add('c1..c2')
    commitsOnScreen.value = true
    await opened(pullAt('c2', { commits, commitCount: 2 }))
    const asked = () => github.changeReads.filter((read) => read === 'c1..c2').length
    expect(asked()).toBe(1)
    github.failing.delete('c1..c2')
    await refreshPull()
    await flushPromises()
    expect(asked()).toBe(2)
    await refreshPull()
    await flushPromises()
    expect(asked()).toBe(2)
  })

  it('takes the generated mark off a file a push changes, though the old text comes after', async () => {
    github.changes.set('h2', { mergeBase: 'base', files: [{ ...file('one.ts'), blob: 'one2' }], capped: false })
    github.texts.set('h1:one.ts', '// @generated\nexport const one = 1\n')
    github.texts.set('h2:one.ts', 'export const one = 2\n')
    await opened(pullAt('h1'), pullAt('h2'), pullAt('h1'), pullAt('h2'))
    expect(generated()).toEqual(['one.ts'])
    await refreshPull()
    await flushPromises()
    expect(listedFiles.value.map((shown) => [shown.path, shown.at])).toEqual([['one.ts', 'h2']])
    expect(generated()).toEqual([])

    // Back to the first head, its text still on its way as the second head comes again.
    const old = held()
    github.texts.set('h3:one.ts', '// @generated\n')
    github.changes.set('h3', github.changes.get('h1')!)
    github.pulls.splice(2, 1, pullAt('h3'))
    github.textHolds.set('h3:one.ts', old.promise)
    await refreshPull()
    await refreshPull()
    old.open()
    await flushPromises()
    expect(listedFiles.value.map((shown) => [shown.path, shown.at])).toEqual([['one.ts', 'h2']])
    expect(generated()).toEqual([])
  })

  it('keeps the generated mark of a file its text marks so through a push that leaves it as it was', async () => {
    github.changes.set('h2', { mergeBase: 'base', files: [file('one.ts')], capped: false })
    github.texts.set('h1:one.ts', '// @generated\n')
    github.texts.set('h2:one.ts', '// @generated\n')
    await opened(pullAt('h1'), pullAt('h2'))
    expect(generated()).toEqual(['one.ts'])
    // The new head's text is slow to come.
    const slow = held()
    github.textHolds.set('h2:one.ts', slow.promise)
    await refreshPull()
    await flushPromises()
    expect(pull.value?.headOid).toBe('h2')
    expect(generated()).toEqual(['one.ts'])
    slow.open()
    await flushPromises()
    expect(generated()).toEqual(['one.ts'])
  })

  it('takes the generated mark off once the .gitattributes rule that marked the file is gone, though it stays the same', async () => {
    const rules = { ...file('.gitattributes'), status: 'modified' as const }
    github.attributes.set('h1', 'one.ts linguist-generated\n')
    github.changes.set('h1', { mergeBase: 'base', files: [rules, file('one.ts')], capped: false })
    github.changes.set('h2', {
      mergeBase: 'base',
      files: [{ ...rules, blob: 'rules2' }, file('one.ts')],
      capped: false,
    })
    github.texts.set('h1:one.ts', 'export const one = 1\n')
    github.texts.set('h2:one.ts', 'export const one = 1\n')
    await opened(pullAt('h1'), pullAt('h2'))
    expect(generated()).toEqual(['one.ts'])
    await refreshPull()
    await flushPromises()
    expect(generated()).toEqual([])
  })

  it('takes the generated mark off once the reader’s rule that marked the file is gone', async () => {
    settings.rules = [{ id: 'one', kind: 'generated', pattern: 'one.ts', repo: null, value: true }]
    github.texts.set('h1:one.ts', 'export const one = 1\n')
    await opened(pullAt('h1'))
    expect(generated()).toEqual(['one.ts'])
    settings.rules = []
    await flushPromises()
    expect(generated()).toEqual([])
  })

  it('marks a file its text marks generated once the rule saying it is not is gone', async () => {
    const rules = { ...file('.gitattributes'), status: 'modified' as const }
    github.attributes.set('h1', 'one.ts -linguist-generated\n')
    github.changes.set('h1', { mergeBase: 'base', files: [rules, file('one.ts')], capped: false })
    github.changes.set('h2', {
      mergeBase: 'base',
      files: [{ ...rules, blob: 'rules2' }, file('one.ts')],
      capped: false,
    })
    github.texts.set('h1:one.ts', '// @generated\n')
    github.texts.set('h2:one.ts', '// @generated\n')
    await opened(pullAt('h1'), pullAt('h2'))
    expect(generated()).toEqual([])
    await refreshPull()
    await flushPromises()
    expect(generated()).toEqual(['one.ts'])
    expect(generatedWhy(listedFiles.value.find((each) => each.path === 'one.ts')!)).toBe('text')
  })

  it("doesn't take a commit's generated mark for all the changes, nor miss it when its text was read already", async () => {
    const commits = [commit('c1', 'base'), commit('c2', 'c1'), commit('c3', 'c2')]
    github.changes.set('c3', { mergeBase: 'base', files: [modified('gen3')], capped: false })
    github.ranges.set('c1..c2', [modified('gen2')])
    github.ranges.set('c2..c3', [modified('gen3')])
    // The second commit marks the file generated; the third takes the mark off.
    github.texts.set('c2:gen.ts', '// @generated\n')
    github.texts.set('c3:gen.ts', 'export {}\n')
    // The third commit first, which reads the second's text as its old side.
    pullScope.value = { before: null, last: 'c3' }
    await opened(pullAt('c3', { commits, commitCount: 3 }))
    expect(generated()).toEqual([])
    pullScope.value = { before: null, last: 'c2' }
    await flushPromises()
    expect(generated()).toEqual(['gen.ts'])
    pullScope.value = null
    await flushPromises()
    expect(generated()).toEqual([])
  })

  it("shows the newer head's checks when the older head's answer comes after", async () => {
    const first = held()
    github.runHolds.set('h1', first.promise)
    await opened(pullAt('h1', { checks: 'pending' }), pullAt('h2', { checks: 'success' }))
    await refreshPull()
    await flushPromises()
    expect(runs.value?.runs[0].name).toBe('h2')
    first.open()
    await flushPromises()
    expect(runs.value?.runs[0].name).toBe('h2')
  })

  it("keeps another tab's ticks when it records a visit before hearing of them", async () => {
    await opened(pullAt('h1'), pullAt('h2'))
    // Another tab ticks a file; this one isn't told yet.
    const all = JSON.parse(localStorage.getItem('zimam:seen:') ?? '{}')
    all['acme/web#1'].ticked = { 'one.ts': ['elsewhere'] }
    localStorage.setItem('zimam:seen:', JSON.stringify(all))
    await refreshPull()
    await flushPromises()
    expect(seenOf()).toMatchObject({ head: 'h2', ticked: { 'one.ts': ['elsewhere'] } })
  })

  it('waits for a tab out of sight to be back before reading again, and counts no visit meanwhile', async () => {
    await opened(
      pullAt('h1'),
      pullAt('h2', { updatedAt: '2026-11-25T10:05:00Z' }),
      pullAt('h3', { updatedAt: '2026-11-25T10:10:00Z' }),
    )
    listed('2026-11-25T10:00:00Z')
    await flushPromises()
    setSight('hidden')
    try {
      listed('2026-11-25T10:05:00Z')
      await flushPromises()
      expect(github.pullReads).toBe(1)
      // Read again while out of sight, as a refresh can be, it isn't a visit.
      await refreshPull()
      expect(pull.value?.headOid).toBe('h2')
      expect(seenOf()?.head).toBe('h1')
      listed('2026-11-25T10:10:00Z')
      await flushPromises()
      expect(github.pullReads).toBe(2)
    } finally {
      setSight('visible')
    }
    await flushPromises()
    expect(github.pullReads).toBe(3)
    expect(seenOf()?.head).toBe('h3')
  })

  it('reads it again when the first copy the list has is newer than the page', async () => {
    await opened(pullAt('h1'), pullAt('h1', { updatedAt: '2026-11-25T10:05:00Z' }))
    // The workspace's first sync brings the pull request after the page has it.
    listed('2026-11-25T10:05:00Z')
    await flushPromises()
    expect(github.pullReads).toBe(2)
    expect(pull.value?.updatedAt).toBe('2026-11-25T10:05:00Z')
  })

  it('reads it again when the list has a newer copy by the time the page comes', async () => {
    const page = held()
    github.pullHold = page.promise
    await opened(pullAt('h1'), pullAt('h1', { updatedAt: '2026-11-25T10:05:00Z' }))
    expect(pull.value).toBeNull()
    listed('2026-11-25T10:05:00Z')
    await flushPromises()
    github.pullHold = null
    page.open()
    await flushPromises()
    expect(github.pullReads).toBe(2)
  })

  it("doesn't read it again on opening when only the list's copy is behind it", async () => {
    // The page comes with its checks done and its conflicts unknown for now; the list's copy, from a sync a few minutes
    // ago, still has the checks running, and keeps the last conflicts it knew.
    listed('2026-11-25T10:00:00Z', { checks: 'pending', merge: 'clean' })
    await opened(pullAt('h1', { checks: 'success', merge: null }))
    expect(github.pullReads).toBe(1)
    // The list catches up with the page: nothing to read.
    listed('2026-11-25T10:00:00Z', { checks: 'success', merge: 'clean' })
    await flushPromises()
    expect(github.pullReads).toBe(1)
    // The list has news the page doesn't: the checks run again.
    listed('2026-11-25T10:00:00Z', { checks: 'pending', merge: 'clean' })
    await flushPromises()
    expect(github.pullReads).toBe(2)
  })

  it('reads it again when the checks finish in the list while the page is being read', async () => {
    listed('2026-11-25T10:00:00Z', { checks: 'pending' })
    const page = held()
    github.pullHold = page.promise
    // GitHub answered "pending" when the read started; the read is slow (many pages).
    await opened(pullAt('h1', { checks: 'pending' }), pullAt('h1', { checks: 'success' }))
    // A sync lands meanwhile: the checks finished.
    listed('2026-11-25T10:00:00Z', { checks: 'success' })
    status.value.syncedAt = Date.now()
    await flushPromises()
    github.pullHold = null
    page.open()
    await flushPromises()
    // Page says pending, the list says success: it should read again.
    status.value.syncedAt = Date.now() + 60_000
    await flushPromises()
    expect(github.pullReads).toBe(2)
    expect(pull.value?.checks).toBe('success')
  })

  it('reads it again when the checks finish in the list while a refresh is being read', async () => {
    listed('2026-11-25T10:00:00Z', { checks: 'success' })
    await opened(
      pullAt('h1', { checks: 'success' }),
      pullAt('h1', { checks: 'pending' }),
      pullAt('h1', { checks: 'success' }),
    )
    expect(github.pullReads).toBe(1)
    const page = held()
    github.pullHold = page.promise
    // The checks run again: the list says so, and the page is read again (GitHub answers pending).
    listed('2026-11-25T10:00:00Z', { checks: 'pending' })
    await flushPromises()
    expect(github.pullReads).toBe(2)
    // They finish before that read comes back, and a sync says so.
    listed('2026-11-25T10:00:00Z', { checks: 'success' })
    status.value.syncedAt = Date.now() + 1000
    await flushPromises()
    github.pullHold = null
    page.open()
    await flushPromises()
    status.value.syncedAt = Date.now() + 61_000
    await flushPromises()
    expect(github.pullReads).toBe(3)
    expect(pull.value?.checks).toBe('success')
  })

  it.each([
    ['checks', { checks: 'pending' }, { checks: 'success' }],
    ['conflicts', { merge: 'clean' }, { merge: 'conflicts' }],
  ] as const)(
    'reads it again on the next syncs when the read for the first copy, coming after the page, comes back without its %s',
    async (_name, before, after) => {
      await opened(pullAt('h1', before), pullAt('h1', before), pullAt('h1', after))
      // The first sync brings what GitHub's pull request doesn't say yet.
      listed('2026-11-25T10:00:00Z', after)
      status.value.syncedAt = Date.now() + 120_000
      await flushPromises()
      const reads = [github.pullReads]
      for (let minutes = 3; minutes <= 5; minutes++) {
        status.value.syncedAt = Date.now() + minutes * 60_000
        await flushPromises()
        reads.push(github.pullReads)
      }
      expect(reads).toEqual([2, 3, 3, 3])
      expect(pull.value).toMatchObject(after)
    },
  )
  it.each([
    ['checks', { checks: 'success' }, { checks: 'pending' }],
    ['conflicts', { merge: 'clean' }, { merge: 'conflicts' }],
  ] as const)(
    'reads it a few times at most for a first copy behind the page on its %s, which it reads as news it lacks',
    async (_name, page, copy) => {
      await opened(...Array.from({ length: 8 }, () => pullAt('h1', page)))
      // The first sync brings them as they were before the page was read.
      listed('2026-11-25T10:00:00Z', copy)
      expect(await syncsOverTime(6)).toEqual([2, 3, 4, 4, 4, 4])
      expect(pull.value).toMatchObject(page)
    },
  )
  it('reads it again for checks that run again, once the list agrees with the page after its last read', async () => {
    await opened(
      ...Array.from({ length: 4 }, () => pullAt('h1', { checks: 'success' })),
      pullAt('h1', { checks: 'pending' }),
    )
    listed('2026-11-25T10:00:00Z', { checks: 'pending' })
    expect(await syncsOverTime(3)).toEqual([2, 3, 4])
    // The list catches up with the page, but no sync ends, as when one fails after its checks agree with the page.
    // Then the checks run again, which the next sync brings.
    listed('2026-11-25T10:00:00Z', { checks: 'success' })
    await flushPromises()
    listed('2026-11-25T10:00:00Z', { checks: 'pending' })
    await flushPromises()
    expect(await syncsOverTime(1)).toEqual([5])
    expect(pull.value?.checks).toBe('pending')
  })

  it('reads it a few times at most for a copy whose checks the page catches up with, but not its update', async () => {
    await opened(
      pullAt('h1', { checks: 'pending' }),
      ...Array.from({ length: 4 }, () => pullAt('h1', { checks: 'success' })),
    )
    listed('2026-11-25T10:05:00Z', { checks: 'success' })
    await flushPromises()
    expect(pull.value?.checks).toBe('success')
    expect(await syncsOverTime(4)).toEqual([3, 4, 4, 4])
  })

  it('tries again after the next sync when reading it again failed, but only then', async () => {
    await opened(pullAt('h1'), pullAt('h1', { updatedAt: '2026-11-25T10:05:00Z' }))
    listed('2026-11-25T10:00:00Z')
    await flushPromises()
    github.pullFails = 1
    listed('2026-11-25T10:05:00Z')
    await flushPromises()
    expect(github.pullReads).toBe(2)
    expect(pull.value?.updatedAt).toBe('2026-11-25T10:00:00Z')
    // The next sync brings the same copy.
    status.value.syncedAt = Date.now()
    await flushPromises()
    expect(github.pullReads).toBe(3)
    expect(pull.value?.updatedAt).toBe('2026-11-25T10:05:00Z')
    status.value.syncedAt = Date.now() + 60_000
    await flushPromises()
    expect(github.pullReads).toBe(3)
  })

  it("reads it again on the next syncs when GitHub's pull request lags behind its list, but only a few", async () => {
    await opened(pullAt('h1'))
    listed('2026-11-25T10:05:00Z')
    await flushPromises()
    expect(github.pullReads).toBe(2)
    expect(pull.value?.updatedAt).toBe('2026-11-25T10:00:00Z')
    const reads: number[] = []
    for (let minutes = 1; minutes <= 4; minutes++) {
      status.value.syncedAt = Date.now() + minutes * 60_000
      await flushPromises()
      reads.push(github.pullReads)
    }
    expect(reads).toEqual([3, 4, 4, 4])
  })

  it('reads it again on the next syncs when a read comes back with older checks than the list', async () => {
    listed('2026-11-25T10:00:00Z', { checks: 'pending' })
    await opened(
      pullAt('h1', { checks: 'pending' }),
      pullAt('h1', { checks: 'pending' }),
      pullAt('h1', { checks: 'success' }),
    )
    // A sync: the checks finished, which GitHub's pull request doesn't say yet.
    status.value.syncedAt = Date.now() + 60_000
    listed('2026-11-25T10:00:00Z', { checks: 'success' })
    await flushPromises()
    expect(github.pullReads).toBe(2)
    expect(pull.value?.checks).toBe('pending')
    status.value.syncedAt = Date.now() + 120_000
    await flushPromises()
    expect(github.pullReads).toBe(3)
    expect(pull.value?.checks).toBe('success')
    status.value.syncedAt = Date.now() + 180_000
    await flushPromises()
    expect(github.pullReads).toBe(3)
  })

  it('reads it again when the checks run again, after an earlier run ended as this one starts', async () => {
    listed('2026-11-25T10:00:00Z', { checks: 'success' })
    await opened(
      pullAt('h1', { checks: 'success' }),
      pullAt('h1', { checks: 'pending' }),
      pullAt('h1', { checks: 'success' }),
      pullAt('h1', { checks: 'pending' }),
    )
    expect(github.pullReads).toBe(1)
    // A sync: the checks run.
    status.value.syncedAt = Date.now() + 60_000
    listed('2026-11-25T10:00:00Z', { checks: 'pending' })
    await flushPromises()
    expect(github.pullReads).toBe(2)
    expect(pull.value?.checks).toBe('pending')
    // They finish, and the reader reads it again before the next sync, which catches the list up.
    await refreshPull()
    expect(pull.value?.checks).toBe('success')
    status.value.syncedAt = Date.now() + 120_000
    listed('2026-11-25T10:00:00Z', { checks: 'success' })
    await flushPromises()
    expect(github.pullReads).toBe(3)
    // They run again.
    status.value.syncedAt = Date.now() + 180_000
    listed('2026-11-25T10:00:00Z', { checks: 'pending' })
    await flushPromises()
    expect(github.pullReads).toBe(4)
    expect(pull.value?.checks).toBe('pending')
  })
})

// A stack's layers, as many as `size`, as far as the page's keeping up with the list reads them.
const layers = (size: number) => Array.from({ length: size }, (_, at) => ({ position: at + 1 }) as Layer)

describe('a pull request in a stack', () => {
  const stack = { number: 9, size: 2, base: 'main', layers: [] }

  it("has the stack part only in a stack, and while its page is read, when the list's copy or the address says", async () => {
    const again = async (read: Pull, ref = REF) => {
      openPull.value = null
      await flushPromises()
      github.pulls = [read]
      github.pullReads = 0
      github.known = []
      github.changeReads = []
      openPull.value = { ...ref }
      await flushPromises()
    }
    await opened(pullAt('h1'))
    expect(pageParts.value).not.toContain('stack')
    await again(pullAt('h1', { stack }))
    expect(pageParts.value).toContain('stack')

    // Opening an unread pull request while its page is still in flight relies on the address or list copy.
    const unread = { ...REF, number: 2 }
    const slow = held()
    github.pullHold = slow.promise
    await again(pullAt('h1', { id: 'P2', ref: unread, stack }), unread)
    expect(pull.value).toBeNull()
    expect(pageParts.value).not.toContain('stack')
    pullPart.value = 'stack'
    expect(pageParts.value).toContain('stack')
    pullPart.value = 'files'
    items.value.set(
      'P2',
      listItem('2026-11-25T10:00:00Z', { id: 'P2', number: 2, stack: { number: 9, position: 1, size: 2 } }),
    )
    triggerRef(items)
    expect(pageParts.value).toContain('stack')
    slow.open()
    await flushPromises()
    expect(pageParts.value).toContain('stack')
  })

  it('reads it again when the list hears of a layer put on its stack', async () => {
    listed('2026-11-25T10:00:00Z', { stack: { number: 9, position: 1, size: 2 } })
    // GitHub lists a layer fewer than it counts, as one the token can't read: the size is what's compared.
    await opened(
      pullAt('h1', { stack: { ...stack, size: 2, layers: layers(1) } }),
      pullAt('h1', { stack: { ...stack, size: 3, layers: layers(2) } }),
    )
    expect(github.pullReads).toBe(1)
    // A sync: the stack grew, though the pull request didn't change.
    status.value.syncedAt = Date.now() + 60_000
    listed('2026-11-25T10:00:00Z', { stack: { number: 9, position: 1, size: 3 } })
    await flushPromises()
    expect(github.pullReads).toBe(2)
    expect(pull.value?.stack?.size).toBe(3)
  })

  // The open pull request, on top of a stack of two, and the layer below it, as the page and the list have them.
  const below = (extra: Partial<Layer> = {}): Layer => ({
    ref: { repo: REF.repo, number: 2 },
    id: 'P2',
    position: 1,
    title: '',
    url: '',
    state: 'open',
    review: 'optional',
    checks: 'success',
    merge: 'clean',
    additions: 1,
    deletions: 0,
    updatedAt: '2026-11-25T10:00:00Z',
    base: 'main',
    head: 'below',
    baseOid: 'b0',
    headOid: 'b1',
    ...extra,
  })
  const top: Layer = { ...below(), ref: REF, id: 'P1', position: 2, base: 'below', head: 'thing' }
  const onTop = (extra: Partial<Layer> = {}) => pullAt('h1', { stack: { ...stack, layers: [below(extra), top] } })

  it("reads it again when the list hears a layer's checks failed since, which merging it takes along", async () => {
    listedBoth({ checks: 'success' })
    await opened(onTop(), onTop({ checks: 'failure' }))
    // A sync: the checks failed on the layer below, though nothing changed on this one.
    status.value.syncedAt = Date.now() + 60_000
    listedBoth({ checks: 'failure' })
    await flushPromises()
    expect(github.pullReads).toBe(2)
    expect(pull.value?.stack?.layers[0].checks).toBe('failure')
  })

  it('reads it again when a layer changed since the page read it, as one merged', async () => {
    listedBoth()
    await opened(onTop(), onTop({ state: 'merged', checks: null, merge: null, updatedAt: '2026-11-25T10:05:00Z' }))
    listedBoth({ state: 'merged', checks: null, merge: null }, '2026-11-25T10:05:00Z')
    await flushPromises()
    expect(github.pullReads).toBe(2)
    expect(pull.value?.stack?.layers[0].state).toBe('merged')
  })

  it("doesn't read it again when only a layer's copy is behind the page, until the list has news of it", async () => {
    // The list last heard the checks fail; they passed since, as the page reads.
    listedBoth({ checks: 'failure' })
    await opened(onTop(), onTop({ checks: 'failure' }))
    status.value.syncedAt = Date.now() + 60_000
    await flushPromises()
    expect(github.pullReads).toBe(1)
    // The list catches up with the page: nothing to read. Then the checks run again and fail.
    listedBoth({ checks: 'success' })
    await flushPromises()
    listedBoth({ checks: 'failure' })
    await flushPromises()
    expect(github.pullReads).toBe(2)
  })

  it("doesn't read it again for a layer's copy behind the page, after reading itself for other news", async () => {
    listedBoth({ checks: 'pending' })
    await opened(onTop(), { ...onTop(), updatedAt: '2026-11-25T10:05:00Z' })
    // News of this one: it changed since.
    listed('2026-11-25T10:05:00Z', { stack: { number: 9, position: 2, size: 2 } })
    await flushPromises()
    expect(await syncsOverTime(3)).toEqual([2, 2, 2])
  })

  it("reads it again when a layer's checks fail in the list while the page is being read", async () => {
    listedBoth({ checks: 'success' })
    const page = held()
    github.pullHold = page.promise
    await opened(onTop(), onTop({ checks: 'failure' }))
    listedBoth({ checks: 'failure' })
    status.value.syncedAt = Date.now()
    await flushPromises()
    github.pullHold = null
    page.open()
    await flushPromises()
    expect(github.pullReads).toBe(2)
    expect(pull.value?.stack?.layers[0].checks).toBe('failure')
  })

  it('reads it a few times at most while GitHub lags behind the list, with a layer the list had no copy of then', async () => {
    listed('2026-11-25T10:00:00Z', { checks: 'success', stack: { number: 9, position: 2, size: 2 } })
    await opened(...Array.from({ length: 9 }, () => ({ ...onTop(), checks: 'success' as const })))
    // The list hears the checks here failed, which GitHub's pull request doesn't say yet, and has the layer below now,
    // as it last heard of it.
    items.value.set(
      'P2',
      listItem('2026-11-25T10:00:00Z', {
        id: 'P2',
        number: 2,
        checks: 'pending',
        stack: { number: 9, position: 1, size: 2 },
      }),
    )
    listed('2026-11-25T10:00:00Z', { checks: 'failure', stack: { number: 9, position: 2, size: 2 } })
    await flushPromises()
    expect(await syncsOverTime(6)).toEqual([3, 4, 4, 4, 4, 4])
  })

  it('reads it again for checks that run again, though a layer merged long ago keeps an old copy in the list', async () => {
    // The layer below merged before this one was put on: its copy, not read since, has the stack smaller.
    const merged = { state: 'merged', checks: null, merge: null } as const
    listedBoth({ ...merged, stack: { number: 9, position: 1, size: 1 } })
    const page = (checks: 'success' | 'pending') => ({ ...onTop(merged), checks })
    await opened(...Array.from({ length: 4 }, () => page('success')), page('pending'))
    listed('2026-11-25T10:00:00Z', { checks: 'pending', stack: { number: 9, position: 2, size: 2 } })
    expect(await syncsOverTime(3)).toEqual([2, 3, 4])
    // The list catches up with the page, then the checks run again.
    listed('2026-11-25T10:00:00Z', { checks: 'success', stack: { number: 9, position: 2, size: 2 } })
    await flushPromises()
    listed('2026-11-25T10:00:00Z', { checks: 'pending', stack: { number: 9, position: 2, size: 2 } })
    await flushPromises()
    expect(await syncsOverTime(1)).toEqual([5])
  })

  it("says it couldn't count all its changes when they couldn't be read", async () => {
    github.failing.add('h1')
    await opened(pullAt('h1', { stack }))
    expect(viewedOfAll.value).toBeNull()
  })

  it("says it couldn't count all its changes when GitHub listed only some", async () => {
    github.changes.set('h1', { mergeBase: 'base', files: [file('one.ts')], capped: true })
    await opened(pullAt('h1', { stack, files: [{ path: 'one.ts', viewedOnGitHub: 'VIEWED', renamed: false }] }))
    expect(viewedOfAll.value).toBeNull()
  })

  it('counts all its changes as its stack does, without generated files, and tells those only their texts mark', async () => {
    github.changes.set('h1', { mergeBase: 'base', files: ['gen.ts', 'one.ts', 'two.ts'].map(file), capped: false })
    github.texts.set('h1:gen.ts', '// @generated\n')
    await opened(pullAt('h1', { stack, files: [{ path: 'two.ts', viewedOnGitHub: 'VIEWED', renamed: false }] }))
    expect(viewedOfAll.value).toEqual({ n: 1, of: 2 })
    expect(generatedByText.value).toEqual({ head: 'h1', paths: new Set(['gen.ts']) })
  })
})

// The reads of what a run of commits changed.
const commitReads = () => github.changeReads.filter((read) => read.includes('..'))

/** A click on a commit's tick in the commits list. */
const tick = (oid: string) => commitTick(oid)

describe('ticking commits in the commits list', () => {
  // Two commits, each adding a file unless `changed` says what each changed and all the changes leave, in a pull request
  // of their own each time: the ticks of the tests before stay.
  const commits = [commit('c1', 'base'), commit('c2', 'c1')]
  let number = 10
  const added = { c1: [file('one.ts')], c2: [file('two.ts')], all: [file('one.ts'), file('two.ts')] }
  async function twoCommits(extra: Partial<Pull> = {}, changed: Record<keyof typeof added, Changes['files']> = added) {
    github.ranges.set('base..c1', changed.c1)
    github.ranges.set('c1..c2', changed.c2)
    github.changes.set('c2', { mergeBase: 'base', files: changed.all, capped: false })
    const ref = { ...REF, number: number++ }
    github.pulls = [pullAt('c2', { id: `P${ref.number}`, ref, commits, commitCount: 2, ...extra })]
    github.pullReads = 0
    github.changeReads = []
    openPull.value = ref
    await flushPromises()
    return ref
  }

  it("ticks a commit's files viewed without showing it, and unticks them", async () => {
    await twoCommits()
    await tick('c1')
    expect([...viewedWhole.value.commits]).toEqual(['c1'])
    // A commit's tick counts for all the changes, where only that commit changed the file.
    expect(viewedOfAll.value).toEqual({ n: 1, of: 2 })
    await tick('c1')
    expect([...viewedWhole.value.commits]).toEqual([])
    expect(viewedOfAll.value).toEqual({ n: 0, of: 2 })
  })

  it('counts a file renamed by a later commit viewed in all the changes, ticked commit by commit under both names', async () => {
    // The first commit changes old.rb, the second renames it to new.rb and changes it again.
    const edited = { ...file('old.rb'), status: 'modified' as const, blob: 'o1' }
    const moved = { ...file('new.rb'), oldPath: 'old.rb', status: 'renamed' as const, blob: 'n2' }
    github.versions.set('base:old.rb', 'o0')
    github.versions.set('c1:old.rb', 'o1')
    // Its versions read alone: this GitHub gives every text it reads the same one.
    github.textsDown = true
    const ref = await twoCommits({}, { c1: [edited], c2: [moved], all: [moved] })
    await tick('c1')
    await tick('c2')
    expect(ticksIn(subjectKey(ref), 'old.rb').ticked).toEqual(['o0>o1'])
    expect(viewedOfAll.value).toEqual({ n: 1, of: 1 })
  })

  it('reads a file by its own name where another came from there, as a copy comes from its source', async () => {
    // The first commit changes a.rb, the second copies it to b.rb: GitHub's tick is on a.rb alone.
    const source = { ...file('a.rb'), status: 'modified' as const }
    const copy = { ...file('b.rb'), oldPath: 'a.rb', status: 'copied' as const }
    const files = [
      { path: 'a.rb', viewedOnGitHub: 'VIEWED' as const, renamed: false },
      { path: 'b.rb', viewedOnGitHub: 'UNVIEWED' as const, renamed: true },
    ]
    await twoCommits({ files }, { c1: [source], c2: [copy], all: [source, copy] })
    expect(viewedOfAll.value).toEqual({ n: 1, of: 2 })
  })

  it('shows all the commits picked as all the changes, but where the oldest are left out: those listed are a run', async () => {
    await twoCommits()
    expect(earlierCommits.value).toBe(0)
    showCommits(0)
    expect(pullScope.value).not.toBeNull()
    showCommits(0, 1)
    expect(pullScope.value).toBeNull()
    await twoCommits({ commitCount: 1002 })
    expect(earlierCommits.value).toBe(1000)
    showCommits(0, 1)
    expect(pullScope.value).toEqual({ before: 'base', last: 'c2' })
  })

  it('counts all the commits listed new when the last visit’s head is among the oldest, left out', async () => {
    // A visit after the two were made, at a head a thousand commits before them, as a tab left it.
    const all = JSON.parse(localStorage.getItem('zimam:seen:') ?? '{}')
    all[`acme/web#${number}`] = { at: Date.now(), head: 'c0', ticked: {}, unticked: {} }
    localStorage.setItem('zimam:seen:', JSON.stringify(all))
    dispatchEvent(new StorageEvent('storage', { key: 'zimam:seen:', newValue: JSON.stringify(all) }))
    await twoCommits({ commitCount: 1002 })
    expect(freshCounts.value?.commits).toBe(2)
  })

  it('reads the versions a commit changes its files from, to tick them', async () => {
    await twoCommits()
    github.ranges.set('c1..c2', [{ ...file('one.ts'), status: 'modified', blob: 'one.ts 2' }])
    github.versions.set('c1:one.ts', 'one.ts')
    await tick('c2')
    expect([...viewedWhole.value.commits]).toEqual(['c2'])
  })

  it('does what its tick showed as it was clicked, though the commit read viewed once its changes came', async () => {
    const run = held()
    github.holds.set('base..c1', run.promise)
    const ref = await twoCommits()
    // All the changes ticked, the first commit is viewed with them, but the list can't tell until it reads the commit.
    setViewed(listedFiles.value, true)
    commitsOnScreen.value = true
    await flushPromises()
    expect([...viewedWhole.value.commits]).toEqual([])
    const clicked = tick('c1')
    run.open()
    await clicked
    await flushPromises()
    expect([...viewedWhole.value.commits]).toEqual(['c1', 'c2'])
    expect(ticksIn(subjectKey(ref), 'one.ts').unticked).toEqual([])
  })

  it("ticks none of a commit's files when GitHub can't give the version one changed from", async () => {
    await twoCommits()
    github.ranges.set('c1..c2', [{ ...file('one.ts'), status: 'modified', blob: 'one.ts 2' }, file('two.ts')])
    expect(await tick('c2')).toBe(false)
    expect(viewedOfAll.value).toEqual({ n: 0, of: 2 })
    // Once GitHub gives it, the tick reads it again and ticks them all.
    github.versions.set('c1:one.ts', 'one.ts')
    await tick('c2')
    expect([...viewedWhole.value.commits]).toEqual(['c2'])
  })

  it('shows the tick as asked at once, reading what it needs ahead of the page’s other reads', async () => {
    await twoCommits()
    const read = held()
    github.holds.set('base..c1', read.promise)
    github.lanes = []
    const ticking = tick('c1')
    expect([commitTicked('c1'), commitBusy('c1'), viewedWhole.value.commits.has('c1')]).toEqual([true, true, false])
    read.open()
    expect(await ticking).toBe(true)
    expect([commitTicked('c1'), commitBusy('c1'), [...viewedWhole.value.commits]]).toEqual([true, false, ['c1']])
    expect(github.lanes).toEqual(['base..c1 first'])
  })

  it('reads the versions its files changed from ahead too, and unmarks at once', async () => {
    await twoCommits()
    github.ranges.set('c1..c2', [{ ...file('one.ts'), status: 'modified', blob: 'one.ts 2' }, file('two.ts')])
    github.versions.set('c1:one.ts', 'one.ts')
    github.lanes = []
    expect(await tick('c2')).toBe(true)
    expect(github.lanes).toEqual(['c1..c2 first', 'c1:one.ts first'])
    const read = held()
    github.holds.set('c1..c2', read.promise)
    const unticking = tick('c2')
    expect([commitTicked('c2'), viewedWhole.value.commits.has('c2')]).toEqual([false, true])
    read.open()
    await unticking
    expect([commitTicked('c2'), viewedWhole.value.commits.has('c2')]).toEqual([false, false])
  })

  it('leaves the page alone, and says nothing failed, once another pull request opens meanwhile', async () => {
    await twoCommits()
    const read = held()
    github.holds.set('base..c1', read.promise)
    const ticking = tick('c1')
    await twoCommits()
    read.open()
    expect(await ticking).toBe(true)
    expect(viewedWhole.value.commits.size).toBe(0)
  })

  it('shows the tick as it was again when GitHub can’t give what it needs', async () => {
    await twoCommits()
    github.failing.add('base..c1')
    expect(await tick('c1')).toBe(false)
    expect([commitTicked('c1'), commitBusy('c1')]).toEqual([false, false])
  })

  it('takes no tick from a commit GitHub listed only some files of', async () => {
    await twoCommits()
    github.capped.add('base..c1')
    expect(commitTickable('c1')).toBe(true)
    expect(await commitTick('c1')).toBe(false)
    expect(commitTickable('c1')).toBe(false)
    expect(viewedOfAll.value).toEqual({ n: 0, of: 2 })
  })

  it("reads what each commit changed only while the list is on screen, once anything's viewed", async () => {
    await twoCommits()
    commitsOnScreen.value = true
    await flushPromises()
    // Nothing viewed, no commit is: nothing to read.
    expect(commitReads()).toEqual([])
    commitsOnScreen.value = false
    setViewed(listedFiles.value, true)
    await flushPromises()
    expect(commitReads()).toEqual([])
    commitsOnScreen.value = true
    await flushPromises()
    expect(commitReads()).toEqual(['base..c1', 'c1..c2'])
    expect([...viewedWhole.value.commits]).toEqual(['c1', 'c2'])
  })

  it('reads what the commits on screen changed, and the others once they come on screen', async () => {
    commitsInSight.value = new Set(['c2'])
    try {
      commitsOnScreen.value = true
      await twoCommits({ files: [{ path: 'one.ts', viewedOnGitHub: 'VIEWED', renamed: false }] })
      expect(commitReads()).toEqual(['c1..c2'])
      commitsInSight.value = new Set(['c1', 'c2'])
      await flushPromises()
      expect(commitReads()).toEqual(['c1..c2', 'base..c1'])
    } finally {
      commitsInSight.value = null
    }
  })

  it("reads them after the page's own list of changes", async () => {
    const whole = held()
    github.holds.set('c2', whole.promise)
    commitsOnScreen.value = true
    await twoCommits({ files: [{ path: 'one.ts', viewedOnGitHub: 'VIEWED', renamed: false }] })
    expect(commitReads()).toEqual([])
    whole.open()
    await flushPromises()
    expect(commitReads()).toEqual(['base..c1', 'c1..c2'])
  })

  it('counts a file viewed on GitHub as something viewed', async () => {
    commitsOnScreen.value = true
    await twoCommits({ files: [{ path: 'one.ts', viewedOnGitHub: 'VIEWED', renamed: false }] })
    expect(commitReads()).toEqual(['base..c1', 'c1..c2'])
    expect([...viewedWhole.value.commits]).toEqual(['c1'])
  })

  it('reads the commits a push brings, though the list was out of sight as it came', async () => {
    const ref = await twoCommits()
    setViewed(listedFiles.value, true)
    commitsOnScreen.value = true
    await flushPromises()
    commitsOnScreen.value = false
    github.ranges.set('c2..c3', [file('three.ts')])
    github.changes.set('c3', {
      mergeBase: 'base',
      files: [file('one.ts'), file('two.ts'), file('three.ts')],
      capped: false,
    })
    const pushed = [...commits, commit('c3', 'c2')]
    github.pulls.push(pullAt('c3', { id: `P${ref.number}`, ref, commits: pushed, commitCount: 3 }))
    await refreshPull()
    await flushPromises()
    commitsOnScreen.value = true
    await flushPromises()
    expect(commitReads()).toContain('c2..c3')
  })

  it('leaves generated files out of whether the files shown read viewed, as the count does', async () => {
    settings.rules = [{ id: 'gen', kind: 'generated', pattern: 'two.ts', repo: null, value: true }]
    await twoCommits()
    setViewed([listedFiles.value.find((each) => each.path === 'one.ts')!], true)
    expect(viewedOfAll.value).toEqual({ n: 1, of: 1 })
    expect(viewedPressed(listedFiles.value)).toBe(true)
  })
})

// A file renamed, and changed or not.
const renamed = (from: string, to: string) => ({ ...file(to), status: 'renamed' as const, oldPath: from })

describe('a changed file’s images and videos', () => {
  it('are its sides, read by their blobs once a page, and asked for again after GitHub couldn’t give them', async () => {
    const changed = { ...file('logo.png'), status: 'modified' as const }
    github.changes.set('h1', { mergeBase: 'base', files: [changed], capped: false })
    github.binaries = new Map([
      ['base:logo.png', 3282],
      ['h1:logo.png', 4096],
    ])
    await opened(pullAt('h1'))
    github.blobReads = []
    github.blobFails = 1
    const { old, new: next } = picturesOf(listedFiles.value[0])!
    expect([old?.kind, old?.bytes, next?.kind, next?.bytes]).toEqual(['image', 3282, 'image', 4096])
    await expect(next!.read()).rejects.toThrow('network')
    const [one, again] = await Promise.all([next!.read(), picturesOf(listedFiles.value[0])!.new!.read()])
    expect(one).toBe(again)
    expect(one.type).toBe('image/png')
    expect(github.blobReads).toEqual(['blob-h1:logo.png image/png', 'blob-h1:logo.png image/png'])
  })

  it('read a video’s bytes each time, and keep none', async () => {
    github.changes.set('h1', { mergeBase: 'base', files: [file('demo.mp4')], capped: false })
    github.binaries = new Map([['h1:demo.mp4', 5_000_000]])
    await opened(pullAt('h1'))
    github.blobReads = []
    const { old, new: video } = picturesOf(listedFiles.value[0])!
    expect([old, video?.kind]).toEqual([null, 'video'])
    expect(await video!.read()).not.toBe(await video!.read())
    expect(github.blobReads).toEqual(['blob-h1:demo.mp4 video/mp4', 'blob-h1:demo.mp4 video/mp4'])
  })

  it('link each side to its own page on GitHub, and are what the file’s name says where a side’s name says nothing', async () => {
    github.changes.set('h1', {
      mergeBase: 'base',
      files: [renamed('icon.xml', 'icon.svg'), renamed('photo.bak', 'photo.png')],
      capped: false,
    })
    github.binaries = new Map([
      ['base:photo.bak', 10],
      ['h1:photo.png', 20],
    ])
    await opened(pullAt('h1'))
    const [svg, photo] = listedFiles.value.map((each) => picturesOf(each)!)
    expect([svg.old?.kind, svg.new?.kind, photo.old?.kind, photo.new?.kind]).toEqual([
      'image',
      'image',
      'image',
      'image',
    ])
    expect((await svg.old!.read()).type).toBe('image/svg+xml')
    expect([photo.old?.link, photo.new?.link]).toEqual([
      'https://github.com/acme/web/blob/base/photo.bak',
      'https://github.com/acme/web/blob/h1/photo.png',
    ])
  })

  it('take an SVG’s text as its image, and are none for a file that’s neither', async () => {
    github.changes.set('h1', { mergeBase: 'base', files: [file('logo.svg'), file('one.ts')], capped: false })
    github.texts.set('h1:logo.svg', '<svg/>')
    await opened(pullAt('h1'))
    github.blobReads = []
    const [svg, code] = listedFiles.value
    const blob = await picturesOf(svg)!.new!.read()
    expect([blob.type, await blob.text(), github.blobReads]).toEqual(['image/svg+xml', '<svg/>', []])
    expect(picturesOf(code)).toBeNull()
  })

  it('read a file’s bytes at a commit once a page too, apart from its blob’s', async () => {
    await opened(pullAt('h1'))
    github.blobReads = []
    await Promise.all([bytesAt('h1', 'docs/shot.png', 'image/png'), bytesAt('h1', 'docs/shot.png', 'image/png')])
    await bytesAt('base', 'docs/shot.png', 'image/png')
    expect(github.blobReads).toEqual(['h1:docs/shot.png image/png', 'base:docs/shot.png image/png'])
  })
})

describe('a Markdown file drawn', () => {
  it('is drawn once a page from its text, and asked for again after GitHub couldn’t draw it', async () => {
    github.texts.set('h1:one.ts', '# Guide')
    await opened(pullAt('h1'))
    github.drawings = []
    github.drawFails = 1
    await expect(drawnOf('h1:one.ts')).rejects.toThrow('network')
    const [one, again] = await Promise.all([drawnOf('h1:one.ts'), drawnOf('h1:one.ts')])
    expect(again).toEqual(one)
    // Drawn with where it was read, which its relative links lead from.
    expect(one).toEqual({ repo: 'acme/web', commit: 'h1', path: 'one.ts', html: '<p># Guide</p>', front: null })
    expect(github.drawings).toEqual(['# Guide', '# Guide'])
  })

  it('is drawn once for the same text under another name, each with where it was read', async () => {
    github.changes.set('h1', {
      mergeBase: 'base',
      files: [renamed('docs/old.md', 'docs/new.md')],
      capped: false,
    })
    for (const at of ['base:docs/old.md', 'h1:docs/new.md']) {
      github.texts.set(at, '# Same')
      github.textVersions.set(at, 'blob-same')
    }
    await opened(pullAt('h1'))
    github.drawings = []
    const [old, next] = await Promise.all([drawnOf('base:docs/old.md'), drawnOf('h1:docs/new.md')])
    expect([old.commit, old.path, next.commit, next.path]).toEqual(['base', 'docs/old.md', 'h1', 'docs/new.md'])
    expect(github.drawings).toEqual(['# Same'])
  })

  it('isn’t drawn from a text not read', async () => {
    await opened(pullAt('h1'))
    await expect(drawnOf('h1:missing.md')).rejects.toThrow()
  })
})
