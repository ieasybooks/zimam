import { flushPromises } from '@vue/test-utils'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { NO_FILE, type Changes, type FileChange, type Heads } from '@/lib/changes'
import type { GitHub } from '@/lib/github'
import type { Pull } from '@/lib/pull'
import { BASE, readTicked } from '@/lib/ticks'
import { client } from '@/stores/data'
import {
  commitTick,
  refreshPull,
  setViewed,
  showAllChanges,
  showCommits,
  shownFiles,
  ticksIn,
  viewedState,
} from '@/stores/pull'
import { openPull, pullScope } from '@/stores/view'

// GitHub as the pull request page reads it: the pull request at each read, what it changed at each head, what runs of
// commits changed, and the files' texts and versions.
const github = vi.hoisted(() => ({
  pulls: [] as Pull[],
  reads: 0,
  changes: new Map<string, Changes>(),
  ranges: new Map<string, FileChange[]>(),
  rangeReads: [] as string[],
  // A read of what a run changed, held until let go.
  holds: new Map<string, Promise<void>>(),
  failing: new Set<string>(),
  texts: new Map<string, string>(),
  versions: new Map<string, string>(),
}))
vi.mock('@/lib/pull', async (original) => ({
  ...(await original<typeof import('@/lib/pull')>()),
  readPull: async (_gh: unknown, _ref: unknown, onHeads?: (heads: Pull) => void) => {
    const next = github.pulls[Math.min(github.reads++, github.pulls.length - 1)]
    onHeads?.(next)
    return next
  },
}))
vi.mock('@/lib/changes', async (original) => ({
  ...(await original<typeof import('@/lib/changes')>()),
  readChanges: async (_gh: unknown, heads: Heads) => {
    if (github.failing.has(heads.headOid)) throw new Error('network')
    return { changes: github.changes.get(heads.headOid)!, attributes: null }
  },
  readRange: async (_gh: unknown, _repo: string, base: string, head: string) => {
    const run = `${base}..${head}`
    github.rangeReads.push(run)
    await github.holds.get(run)
    if (github.failing.has(run)) throw new Error('network')
    return { mergeBase: base, files: github.ranges.get(run) ?? [], capped: false }
  },
  readTexts: async (_gh: unknown, _repo: string, at: string[]) =>
    at.map((each) => ({ content: { text: github.texts.get(each) ?? 'a\n' }, version: github.versions.get(each) })),
  readVersions: async (_gh: unknown, _repo: string, at: string[]) =>
    new Map(at.flatMap((each) => (github.versions.has(each) ? [[each, github.versions.get(each)!]] : []))),
}))

// A pull request of its own in each test: what the reader saw of the one before stays.
let number = 0
const ref = () => ({ repo: 'acme/web', number })
const key = () => `acme/web#${number}`

function pullAt(head: string, extra: Partial<Pull> = {}): Pull {
  return {
    id: `P${number}`,
    ref: ref(),
    url: '',
    title: 'Bill the rest',
    state: 'open',
    post: { id: 'post', url: '', author: null, role: null, createdAt: '', edited: false, html: '', hidden: null },
    mergedBy: null,
    mergedAt: null,
    updatedAt: '2026-12-29T10:00:00Z',
    base: 'lower',
    head: 'upper',
    headOwner: 'acme',
    cross: false,
    baseOid: 'lower',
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

// bill.rb as a pull request changes it, at a version, with a patch.
const bill = (blob: string, patchId: string | null): FileChange => ({
  path: 'bill.rb',
  oldPath: null,
  status: 'modified',
  additions: 1,
  deletions: 0,
  blob,
  patchId,
})

/**
 * The pull request's heads, by what each changed: from h1, where it adds a line to bill.rb, to h2, after the layer
 * below it changed other lines of bill.rb and it was rebased on that, its change the same. At h3, its change differs.
 */
function pushes() {
  github.changes.set('h1', { mergeBase: 'mb1', files: [bill('bill1', 'p1')], capped: false })
  github.changes.set('h2', { mergeBase: 'mb2', files: [bill('bill2', 'p1')], capped: false })
  github.changes.set('h3', { mergeBase: 'mb2', files: [bill('bill3', 'p2')], capped: false })
}

async function opened(...pulls: Pull[]) {
  github.pulls = pulls
  github.reads = 0
  openPull.value = ref()
  await flushPromises()
}

async function rebased() {
  await refreshPull()
  await flushPromises()
}

const shown = () => shownFiles.value[0]
const reading = () => viewedState(shown())

/** What the reader saw of the pull request, as an earlier session left it. */
function stored(seen: object) {
  const all = { ...JSON.parse(localStorage.getItem('zimam:seen:') ?? '{}'), [key()]: seen }
  localStorage.setItem('zimam:seen:', JSON.stringify(all))
  dispatchEvent(new StorageEvent('storage', { key: 'zimam:seen:', newValue: JSON.stringify(all) }))
}

const commit = (oid: string, parent: string) => ({
  oid,
  short: oid,
  headline: oid,
  body: '',
  parent,
  at: '2026-12-29T09:00:00Z',
  author: { name: '', login: null, avatarUrl: '' },
  checks: null,
})

// h1 as two commits on mb1 that change bill.rb in turn, with the versions they change it from.
function twoCommits() {
  github.ranges.set('mb1..c1', [bill('bill-c1', 'q1')])
  github.ranges.set('c1..h1', [bill('bill1', 'q2')])
  github.versions.set('mb1:bill.rb', 'bill0')
  github.versions.set('c1:bill.rb', 'bill-c1')
  return [commit('c1', 'mb1'), commit('h1', 'c1')]
}

// bill.rb as GitHub's own tick has it.
const onGitHub = (viewedOnGitHub: 'VIEWED' | 'UNVIEWED') => ({ files: [{ path: 'bill.rb', viewedOnGitHub }] })

// The pull request at h2 as two commits on mb2, where what all its changes changed can't be read at first.
function failingAtH2() {
  github.ranges.set('c1..h2', [bill('bill2', 'p1')])
  github.failing.add('h2')
  return pullAt('h2', { commits: [commit('c1', 'mb2'), commit('h2', 'c1')], commitCount: 2 })
}

// Shows the last commit, then all the changes again, which can be read by now.
async function backFromCommits() {
  showCommits(1)
  await flushPromises()
  github.failing.delete('h2')
  showAllChanges()
  await flushPromises()
}

beforeEach(() => {
  number++
  github.changes = new Map()
  github.ranges = new Map()
  github.rangeReads = []
  github.holds = new Map()
  github.failing = new Set()
  github.texts = new Map()
  github.versions = new Map()
  pullScope.value = null
  pushes()
})
// One client throughout: another would open the last test's pull request again.
client.value = { first: () => ({}) } as unknown as GitHub
afterAll(() => {
  openPull.value = null
})

describe('a file viewed, after a push that rewrote the pull request', () => {
  it('stays viewed when its change is the same, ticked at its new version for the stack and other tabs', async () => {
    await opened(pullAt('h1'), pullAt('h2'))
    setViewed([shown()], true)
    expect(reading()).toBe('viewed')
    await rebased()
    expect(shown().blob).toBe('bill2')
    expect(reading()).toBe('viewed')
    // As the stack reads the other layers: by their versions alone.
    expect(readTicked(ticksIn(key(), 'bill.rb'), [], undefined, { from: BASE, to: 'bill2' }, undefined)).toBe('viewed')
  })

  it('reads changed after a push on the same base, its patch the same, as when an edit moves to lines alike', async () => {
    github.changes.set('h5', { mergeBase: 'mb1', files: [bill('bill5', 'p1')], capped: false })
    await opened(pullAt('h1'), pullAt('h5'))
    setViewed([shown()], true)
    await rebased()
    expect(reading()).toBe('changed')
  })

  it('reads changed since viewed when its change differs', async () => {
    await opened(pullAt('h1'), pullAt('h3'))
    setViewed([shown()], true)
    await rebased()
    expect(reading()).toBe('changed')
  })

  it('stays as the reader left it once unticked', async () => {
    await opened(pullAt('h1'), pullAt('h2'))
    setViewed([shown()], true)
    await flushPromises()
    setViewed([shown()], false)
    await rebased()
    expect(reading()).toBeNull()
  })

  it('reads viewed again once a later push brings back the change read', async () => {
    github.changes.set('h4', { mergeBase: 'mb3', files: [bill('bill4', 'p1')], capped: false })
    await opened(pullAt('h1'), pullAt('h3'), pullAt('h4'))
    setViewed([shown()], true)
    await rebased()
    expect(reading()).toBe('changed')
    await rebased()
    expect(reading()).toBe('viewed')
  })

  it('stays viewed when ticked before patches were kept, once the page read it at that version', async () => {
    stored({ at: 1, head: 'h0', ticked: { 'bill.rb': ['^>bill1'] }, unticked: {} })
    await opened(pullAt('h1'), pullAt('h2'))
    await rebased()
    expect(reading()).toBe('viewed')
  })

  it('stays viewed when all the changes are read again from the commits shown, after a read that failed', async () => {
    await opened(pullAt('h1'), failingAtH2())
    setViewed([shown()], true)
    await rebased()
    await backFromCommits()
    expect(shown().blob).toBe('bill2')
    expect(reading()).toBe('viewed')
  })

  it('stays viewed when it was read commit by commit before patches were kept', async () => {
    twoCommits()
    stored({ at: 1, head: 'h0', ticked: { 'bill.rb': ['bill0>bill-c1', 'bill-c1>bill1'] }, unticked: {} })
    await opened(pullAt('h1'), pullAt('h2'))
    expect(reading()).toBe('viewed')
    await rebased()
    expect(reading()).toBe('viewed')
  })

  it('stays viewed when the pull request removes it, as it was', async () => {
    const removed = { ...bill('bill0', 'p0'), status: 'removed' as const }
    github.changes.set('h1', { mergeBase: 'mb1', files: [removed], capped: false })
    github.changes.set('h2', { mergeBase: 'mb2', files: [removed], capped: false })
    await opened(pullAt('h1'), pullAt('h2'))
    setViewed([shown()], true)
    await rebased()
    expect(reading()).toBe('viewed')
    // The stack reads a file a layer removes at no version.
    expect(readTicked(ticksIn(key(), 'bill.rb'), [], undefined, { from: BASE, to: NO_FILE }, undefined)).toBe('viewed')
  })

  it("doesn't stay viewed by its patch where GitHub gives none", async () => {
    github.changes.set('h1', { mergeBase: 'mb1', files: [bill('bill1', null)], capped: false })
    github.changes.set('h2', { mergeBase: 'mb2', files: [bill('bill2', null)], capped: false })
    await opened(pullAt('h1'), pullAt('h2'))
    setViewed([shown()], true)
    await rebased()
    expect(reading()).toBe('changed')
  })

  it('stays viewed when it was read commit by commit', async () => {
    const commits = twoCommits()
    await opened(pullAt('h1', { commits, commitCount: 2 }), pullAt('h2'))
    await commitTick('c1')
    expect(reading()).toBeNull()
    await commitTick('h1')
    expect(reading()).toBe('viewed')
    await rebased()
    expect(reading()).toBe('viewed')
  })
})

describe('a file unticked, after a push that rewrote the pull request', () => {
  it("stays unticked when GitHub's tick, taken off there, read it viewed and Zimam's ticks never did", async () => {
    const commits = twoCommits()
    await opened(
      pullAt('h1', { commits, commitCount: 2, ...onGitHub('VIEWED') }),
      pullAt('h1', { commits, commitCount: 2, ...onGitHub('UNVIEWED') }),
      pullAt('h2', onGitHub('UNVIEWED')),
    )
    await commitTick('c1')
    expect(reading()).toBe('viewed')
    await rebased()
    expect(reading()).toBeNull()
    await rebased()
    expect(reading()).toBeNull()
  })
})
