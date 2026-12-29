import { flushPromises } from '@vue/test-utils'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Changes, Heads } from '@/lib/changes'
import type { Comparison } from '@/lib/compare'
import type { GitHub } from '@/lib/github'
import type { Pull } from '@/lib/pull'
import { compareKey } from '@/lib/refs'
import { client } from '@/stores/data'
import { comparison, missingBranch, openedPullForm, pull, setViewed, shownFiles, viewedState } from '@/stores/pull'
import { sharedRecord } from '@/stores/shared'
import { openCompare, openPull } from '@/stores/view'

// GitHub as the page reads two branches compared, and the pull request opened from them later.
const github = vi.hoisted(() => ({
  comparisons: [] as (Comparison | Error)[],
  comparisonReads: 0,
  pull: null as Pull | null,
  changeReads: [] as Heads[],
  // A file's blob, where it isn't its path: another version of it.
  blobs: new Map<string, string>(),
  runReads: [] as string[],
}))
vi.mock('@/lib/compare', async (original) => ({
  ...(await original<typeof import('@/lib/compare')>()),
  readComparison: async () => {
    const next = github.comparisons[Math.min(github.comparisonReads++, github.comparisons.length - 1)]
    if (next instanceof Error) throw next
    return next
  },
}))
vi.mock('@/lib/pull', async (original) => ({
  ...(await original<typeof import('@/lib/pull')>()),
  readPull: async (_gh: unknown, _ref: unknown, onHeads?: (heads: Pull) => void) => {
    onHeads?.(github.pull!)
    return github.pull!
  },
}))
vi.mock('@/lib/changes', async (original) => ({
  ...(await original<typeof import('@/lib/changes')>()),
  readChanges: async (_gh: unknown, heads: Heads) => {
    github.changeReads.push(heads)
    const files = ['one.ts', 'two.ts'].map((path) => ({ ...file(path), blob: github.blobs.get(path) ?? path }))
    const changes: Changes = { mergeBase: 'mb', files, capped: false }
    return { changes, attributes: null }
  },
  readTexts: async (_gh: unknown, _repo: string, at: string[]) =>
    at.map(() => ({ content: { text: 'a\n' }, version: 'v' })),
  readVersions: async () => [],
}))
vi.mock('@/lib/checks', async (original) => ({
  ...(await original<typeof import('@/lib/checks')>()),
  readCommitRuns: async (_gh: unknown, repo: string, oid: string) => {
    github.runReads.push(`${repo}@${oid}`)
    return { unread: 0, runs: [] }
  },
  readCheckRuns: async () => ({ unread: 0, runs: [] }),
}))

// Each test compares a branch of its own, opened as a pull request of its own: what the reader saw of one stays.
let BRANCHES = { repo: 'acme/web', base: 'main', head: 'feat' }
let NUMBER = 0

const file = (path: string) => ({
  path,
  oldPath: null,
  status: 'added' as const,
  additions: 1,
  deletions: 0,
  blob: path,
  patchId: null,
})

function compared(extra: Partial<Comparison> = {}): Comparison {
  return {
    ref: BRANCHES,
    baseOid: 'b1',
    headOid: 'h1',
    behind: 0,
    standing: 'ahead',
    commits: [],
    commitCount: 1,
    checks: 'success',
    author: null,
    pull: null,
    ...extra,
  }
}

// The pull request opened from the branches, as its own page reads it.
function opened(base = 'main'): Pull {
  return {
    id: 'P1',
    ref: { repo: 'acme/web', number: NUMBER },
    url: '',
    title: 'Add a thing',
    state: 'open',
    post: { id: 'post', url: '', author: null, role: null, createdAt: '', edited: false, html: '', hidden: null },
    mergedBy: null,
    mergedAt: null,
    updatedAt: '2026-11-29T10:00:00Z',
    base,
    head: BRANCHES.head,
    headOwner: 'acme',
    cross: false,
    baseOid: 'b1',
    headOid: 'h1',
    additions: 2,
    deletions: 0,
    changedFiles: 2,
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
  }
}

// How the files read on the branches compared, opened again after another page.
async function viewedOnComparison() {
  openCompare.value = { ...BRANCHES, head: 'elsewhere' }
  await flushPromises()
  await compare(compared())
  return shownFiles.value.map(viewedState)
}

async function compare(...answers: (Comparison | Error)[]) {
  github.comparisons = answers
  github.comparisonReads = 0
  openPull.value = null
  openCompare.value = { ...BRANCHES }
  await flushPromises()
}

// The tab going out of sight and coming back, `after` so long from now.
async function backInSight(after: number) {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + after)
  Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
  document.dispatchEvent(new Event('visibilitychange'))
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
  document.dispatchEvent(new Event('visibilitychange'))
  await flushPromises()
  clock.mockRestore()
  Reflect.deleteProperty(document, 'visibilityState')
}

// What the browser tells the tabs once one of them writes what the reader saw.
const told = () =>
  dispatchEvent(new StorageEvent('storage', { key: 'zimam:seen:', newValue: localStorage.getItem('zimam:seen:') }))

async function openThePull(base?: string) {
  github.pull = opened(base)
  openCompare.value = null
  openPull.value = { repo: 'acme/web', number: NUMBER }
  await flushPromises()
}

beforeEach(() => {
  NUMBER++
  BRANCHES = { repo: 'acme/web', base: 'main', head: `feat-${NUMBER}` }
  github.changeReads = []
  github.runReads = []
  github.blobs = new Map()
})
// One client throughout: another would open the last test's branches again.
client.value = {} as GitHub
afterAll(() => {
  openCompare.value = null
  openPull.value = null
})

describe('two branches compared on their own page', () => {
  it('read their files as a pull request’s, all but GitHub’s count of them, and the head’s checks', async () => {
    await compare(compared())
    expect(comparison.value?.headOid).toBe('h1')
    expect(pull.value).toBeNull()
    expect(shownFiles.value.map((each) => each.path)).toEqual(['one.ts', 'two.ts'])
    expect(github.changeReads).toEqual([{ repo: 'acme/web', baseOid: 'b1', headOid: 'h1' }])
    expect(github.runReads).toEqual(['acme/web@h1'])
  })

  it('read no diff when the head has nothing the base hasn’t', async () => {
    await compare(compared({ commitCount: 0, behind: 3, standing: 'behind' }))
    expect(github.changeReads).toEqual([])
    expect(github.runReads).toEqual([])
  })

  it('say which branch isn’t there', async () => {
    const { MissingBranch } = await import('@/lib/compare')
    await compare(new MissingBranch(BRANCHES.head))
    expect(missingBranch.value).toBe(BRANCHES.head)
  })

  it('keep what the reader viewed under the two branches', async () => {
    await compare(compared())
    setViewed(shownFiles.value.slice(0, 1), true)
    await flushPromises()
    expect(await viewedOnComparison()).toEqual(['viewed', null])
  })

  it('wait for Retry when they couldn’t be read, rather than start over each time their tab is back', async () => {
    await compare(new Error('network'), compared())
    await backInSight(61_000)
    expect(github.comparisonReads).toBe(1)
    expect(comparison.value).toBeNull()
  })

  it('read again once their tab is back in sight a minute later, and read the diff once the head moves ahead', async () => {
    await compare(compared({ commitCount: 0, standing: 'identical' }), compared({ headOid: 'h2' }))
    expect(github.changeReads).toEqual([])
    await backInSight(61_000)
    expect(comparison.value?.headOid).toBe('h2')
    expect(github.changeReads.map((heads) => heads.headOid)).toEqual(['h2'])
    expect(shownFiles.value).toHaveLength(2)
  })

  it('keep no start of their last diff for a head they drew even at', async () => {
    await compare(compared(), compared({ headOid: 'h2', baseOid: 'h2', commitCount: 0, standing: 'identical' }))
    await backInSight(61_000)
    const seen = JSON.parse(localStorage.getItem('zimam:seen:') ?? '{}')[compareKey(BRANCHES)]
    expect(seen.head).toBe('h2')
    expect(seen.base?.[0]).not.toBe('h2')
  })

  describe('back in sight sooner than a minute', () => {
    beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }))
    afterEach(() => void vi.useRealTimers())

    it('read again when the minute is up', async () => {
      await compare(compared(), compared({ headOid: 'h2' }))
      await backInSight(30_000)
      expect(github.comparisonReads).toBe(1)
      vi.advanceTimersByTime(30_000)
      await flushPromises()
      expect(comparison.value?.headOid).toBe('h2')
    })

    it('don’t, once the tab is out of sight again', async () => {
      await compare(compared(), compared({ headOid: 'h2' }))
      await backInSight(30_000)
      Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
      document.dispatchEvent(new Event('visibilitychange'))
      Reflect.deleteProperty(document, 'visibilityState')
      vi.advanceTimersByTime(30_000)
      await flushPromises()
      expect(github.comparisonReads).toBe(1)
    })
  })

  it('read again at once, back from GitHub’s form for their pull request, until they have one', async () => {
    const itsPull = { repo: 'acme/web', number: 12 }
    await compare(compared(), compared(), compared({ pull: itsPull }), compared({ pull: itsPull }))
    openedPullForm()
    await backInSight(10_000)
    expect(github.comparisonReads).toBe(2)
    await backInSight(20_000)
    expect(comparison.value?.pull).toEqual(itsPull)
    await backInSight(30_000)
    expect(github.comparisonReads).toBe(3)
  })
})

describe('the pull request opened from two branches compared', () => {
  it('takes what the reader viewed of them, once', async () => {
    await compare(compared())
    setViewed(shownFiles.value.slice(0, 1), true)
    await flushPromises()
    await openThePull()
    expect(shownFiles.value.map(viewedState)).toEqual(['viewed', null])
    expect(await viewedOnComparison()).toEqual([null, null])
    await openThePull()
    // Unticked there, the file stays unticked: the comparison gave its ticks once.
    setViewed(shownFiles.value.slice(0, 1), false)
    await openThePull()
    expect(shownFiles.value.map(viewedState)).toEqual([null, null])
  })

  it('takes them once, though another tab hears of it only after the reader came back to the branches', async () => {
    await compare(compared())
    setViewed(shownFiles.value.slice(0, 1), true)
    await flushPromises()
    // Another tab on the same branches, which the browser tells nothing more until the end, as one it paused.
    const other = sharedRecord<{ at: number; ticked: Record<string, string[]> }>(() => 'zimam:seen:')
    await openThePull()
    setViewed(shownFiles.value.slice(0, 1), false)
    await flushPromises()
    await compare(compared())
    // The other tab reads the branches again, a visit, then hears of all this tab did, and this tab of what it wrote.
    other[compareKey(BRANCHES)].at = Date.now() + 60_000
    await flushPromises()
    told()
    await flushPromises()
    told()
    await openThePull()
    expect(shownFiles.value.map(viewedState)).toEqual([null, null])
  })

  it('keeps its own ticks over the comparison’s', async () => {
    await openThePull()
    setViewed(shownFiles.value.slice(1), true)
    // The branches compared at an older version of two.ts, viewed there too.
    github.blobs.set('two.ts', 'older')
    await compare(compared())
    setViewed(shownFiles.value, true)
    await flushPromises()
    github.blobs.clear()
    await openThePull()
    expect(shownFiles.value.map(viewedState)).toEqual(['viewed', 'viewed'])
  })

  it('leaves the ticks of branches compared with another base: theirs start elsewhere', async () => {
    await compare(compared())
    setViewed(shownFiles.value, true)
    await flushPromises()
    await openThePull('release')
    expect(shownFiles.value.map(viewedState)).toEqual([null, null])
    expect(await viewedOnComparison()).toEqual(['viewed', 'viewed'])
  })
})
