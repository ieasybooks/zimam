import { describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

import { parseLink, type Place } from '@/lib/refs'
import { ownBranches } from '@/stores/branches'
import { repos } from '@/stores/data'
import {
  closeIssue,
  filters,
  go,
  itemsLink,
  leaveLink,
  leavePull,
  moveTo,
  neighbors,
  openCompare,
  openedFrom,
  openIssue,
  openPull,
  page,
  pasteLink,
  placeLink,
  pullPart,
  pullScope,
  resetFilters,
  result,
  showCompare,
  showIssue,
  showItems,
  showPull,
  wasClosed,
  closedLast,
} from '@/stores/view'
import type { BranchItem, Repo } from '@/types'

const back = () =>
  new Promise((resolve) => {
    addEventListener('popstate', resolve, { once: true })
    history.back()
  })
const forward = () =>
  new Promise((resolve) => {
    addEventListener('popstate', resolve, { once: true })
    history.forward()
  })

describe('pages', () => {
  it('links to the list with filters on top of the defaults', () => {
    expect(itemsLink({ repo: ['acme/web'] })).toBe('/?repo=acme%2Fweb')
  })

  it('gives the repositories their own address, and Back returns to each page', async () => {
    go('repos')
    expect(location.pathname).toBe('/repos')
    showItems({ repo: ['acme/web'], kind: ['pr'] })
    expect(page.value).toBe('items')
    expect(location.pathname).toBe('/')
    expect(new URLSearchParams(location.search).getAll('repo')).toEqual(['acme/web'])

    await back()
    expect(page.value).toBe('repos')
    await back()
    expect(page.value).toBe('items')
    expect(filters.repo).toEqual([])
  })
})

const WEB = { repo: 'acme/web', number: 12 }
const API = { repo: 'acme/api', number: 3 }
const named = () => new URLSearchParams(location.search).get('issue')
const popped = () => new Promise((resolve) => addEventListener('popstate', resolve, { once: true }))

describe('the open issue', () => {
  it('is named in the address, and Back closes it', async () => {
    showIssue(WEB)
    expect(openIssue.value).toEqual(WEB)
    expect(named()).toBe('acme/web#12')
    await back()
    expect(openIssue.value).toBeNull()
    expect(named()).toBeNull()
  })

  it('gives way to the next one in the same entry, so Back closes the panel instead of stepping through', async () => {
    showIssue(WEB)
    const entries = history.length
    showIssue(API)
    expect(history.length).toBe(entries)
    expect(named()).toBe('acme/api#3')
    await back()
    expect(openIssue.value).toBeNull()
  })

  it('closes by going back over the entry that opened it', async () => {
    showIssue(WEB)
    const closed = popped()
    closeIssue()
    await closed
    expect(openIssue.value).toBeNull()
    expect(named()).toBeNull()
  })

  it('goes back only once when closed twice before the browser gets there', async () => {
    // A browser goes back a moment later, and until then the entry's state is still the issue's.
    const goBack = history.back.bind(history)
    const later = vi.spyOn(history, 'back').mockImplementation(() => void setTimeout(() => goBack(), 20))
    try {
      showIssue(WEB)
      const closed = popped()
      closeIssue()
      closeIssue()
      await closed
      expect(later).toHaveBeenCalledTimes(1)
      expect(openIssue.value).toBeNull()
    } finally {
      later.mockRestore()
    }
  })

  it('closes in place when its entry is from before a reload', async () => {
    showIssue(WEB)
    // A reload keeps the entry, but the page that added it is gone.
    vi.resetModules()
    const reloaded = await import('@/stores/view')
    expect(reloaded.openIssue.value).toEqual(WEB)
    reloaded.closeIssue()
    expect(reloaded.openIssue.value).toBeNull()
    await nextTick()
    expect(named()).toBeNull()
    await back()
  })

  it('closes in place when the filters changed while it was open', async () => {
    showIssue(WEB)
    filters.kind = ['issue']
    await nextTick()
    expect(named()).toBe('acme/web#12')
    closeIssue()
    expect(openIssue.value).toBeNull()
    await nextTick()
    expect(named()).toBeNull()
    expect(new URLSearchParams(location.search).get('kind')).toBe('issue')
    resetFilters()
    await nextTick()
  })

  it('closes on the repositories page, and Back opens it again', async () => {
    showIssue(WEB)
    go('repos')
    expect(openIssue.value).toBeNull()
    expect(location.pathname).toBe('/repos')
    expect(named()).toBeNull()
    await back()
    expect(page.value).toBe('items')
    expect(openIssue.value).toEqual(WEB)
    await back()
    expect(openIssue.value).toBeNull()
  })

  it('opens at GitHub’s address of the issue, and names it the list’s way', async () => {
    history.replaceState(null, '', '/acme/web/issues/12')
    vi.resetModules()
    const loaded = await import('@/stores/view')
    expect([loaded.page.value, loaded.openIssue.value]).toEqual(['items', WEB])
    expect(location.pathname + location.search).toBe('/?issue=acme%2Fweb%2312')
    history.replaceState(null, '', '/')
  })

  it('opens from a pasted link to it, GitHub’s or Zimam’s, from any page', () => {
    for (const link of ['https://github.com/acme/web/issues/12', `${location.origin}/?w=ws1&issue=acme%2Fweb%2312`]) {
      go('repos')
      expect(paste(link)).toBe(true)
      expect([page.value, openIssue.value]).toEqual(['items', WEB])
    }
  })

  it('opens the issue an address names, and ignores one it names badly', () => {
    history.pushState(null, '', '/?issue=acme%2Fweb%2312')
    dispatchEvent(new PopStateEvent('popstate'))
    expect(openIssue.value).toEqual(WEB)
    history.pushState(null, '', '/?issue=acme%2Fweb')
    dispatchEvent(new PopStateEvent('popstate'))
    expect(openIssue.value).toBeNull()
  })
})

// Pastes text, and says whether that took the place of the search. jsdom has no clipboard: an event that carries the
// text is enough.
function paste(text: string) {
  const event = new Event('paste', { cancelable: true }) as ClipboardEvent
  Object.defineProperty(event, 'clipboardData', { value: { getData: () => text } })
  pasteLink(event)
  return event.defaultPrevented
}

describe('two branches compared', () => {
  const BRANCHES = { repo: 'acme/web', base: 'main', head: 'feat/x' }

  it('open from the repositories at GitHub’s address, and Back returns there', async () => {
    go('repos')
    showCompare({ repo: 'acme/web', base: null, head: null })
    expect(page.value).toBe('compare')
    expect(location.pathname).toBe('/acme/web/compare')
    expect(openedFrom.value).toBe('repos')
    // Picking the branches takes over the page's entry.
    showCompare(BRANCHES)
    await nextTick()
    expect(location.pathname).toBe('/acme/web/compare/main...feat/x')
    expect(pullPart.value).toBe('files')
    await back()
    expect(page.value).toBe('repos')
    expect(openCompare.value).toBeNull()
  })

  it('give their entry to the pull request opened from them, so Back leaves both', async () => {
    showItems({})
    showCompare(BRANCHES)
    showPull({ repo: 'acme/web', number: 7 }, 'files')
    await nextTick()
    expect(location.pathname).toBe('/acme/web/pull/7/files')
    expect(openCompare.value).toBeNull()
    await back()
    expect(page.value).toBe('items')
    expect(openPull.value).toBeNull()
  })

  it('come back with their address', async () => {
    history.pushState(null, '', '/acme/web/compare/main...feat/x')
    history.pushState(null, '', '/')
    await back()
    expect(page.value).toBe('compare')
    expect(openCompare.value).toEqual(BRANCHES)
  })

  it('name the part and the commit shown in their address, so it brings them back', async () => {
    showCompare(BRANCHES)
    pullPart.value = 'commits'
    pullScope.value = { before: null, last: 'abc1234' }
    await nextTick()
    expect(location.pathname + location.search).toBe('/acme/web/compare/main...feat/x?part=commits&commits=abc1234')
    showItems({})
    pullScope.value = null
    await back()
    expect([page.value, pullPart.value, pullScope.value]).toEqual([
      'compare',
      'commits',
      { before: null, last: 'abc1234' },
    ])
  })

  it('open on the part and the commit their address names, as on a reload or from a shared link', async () => {
    history.replaceState(null, '', '/acme/web/compare/main...feat/x?part=commits&commits=abc1234')
    vi.resetModules()
    const loaded = await import('@/stores/view')
    expect([loaded.page.value, loaded.pullPart.value, loaded.pullScope.value]).toEqual([
      'compare',
      'commits',
      { before: null, last: 'abc1234' },
    ])
    history.replaceState(null, '', '/')
  })

  it('leave the commit shown on another page behind, where their address names none', async () => {
    showPull({ repo: 'acme/web', number: 1 }, 'commits')
    pullScope.value = { before: null, last: 'abc1234' }
    await nextTick()
    showItems({})
    showCompare(BRANCHES, 'checks')
    await nextTick()
    await back()
    await back()
    expect(pullScope.value).toEqual({ before: null, last: 'abc1234' })
    await forward()
    await forward()
    expect([page.value, pullPart.value, pullScope.value]).toEqual(['compare', 'checks', null])
  })

  it('open from a pasted link of Zimam’s on the part and the commits it names', () => {
    showItems({})
    expect(paste(`${location.origin}/acme/web/compare/main...feat/x?w=ws1&commits=abc1234..def5678`)).toBe(true)
    expect([page.value, openCompare.value, pullPart.value, pullScope.value]).toEqual([
      'compare',
      BRANCHES,
      'files',
      { before: 'abc1234', last: 'def5678' },
    ])
  })

  it('leave for the page they were opened from, after history comes back to them', async () => {
    go('repos')
    showCompare(BRANCHES)
    go('items')
    showPull({ repo: 'acme/web', number: 7 }, 'files')
    expect(openedFrom.value).toBe('items')
    await back()
    await back()
    expect(page.value).toBe('compare')
    expect(openedFrom.value).toBe('repos')
  })

  it('link the way back to where leaving them goes: the page they were opened from, the list with its filters', async () => {
    for (const opener of [() => go('repos'), () => showItems({ kind: ['pr'], q: 'fix' })]) {
      opener()
      showPull({ repo: 'acme/web', number: 7 }, 'files')
      const href = leaveLink.value
      const left = popped()
      leavePull()
      await left
      expect(location.pathname + location.search).toBe(href)
    }
  })

  it('give way to a pull request a pasted link names, at the part and the commits it names', () => {
    showCompare(BRANCHES)
    expect(paste('https://github.com/acme/web/pull/7/changes/abc1234..def5678')).toBe(true)
    expect([page.value, openPull.value, pullPart.value, pullScope.value]).toEqual([
      'pull',
      { repo: 'acme/web', number: 7 },
      'files',
      { before: 'abc1234', last: 'def5678' },
    ])
    expect(location.pathname).toBe('/acme/web/pull/7/files/abc1234..def5678')
  })

  it('open from a pasted compare link, leaving any other text to the search', () => {
    showItems({})
    expect(paste('label:bug')).toBe(false)
    expect(page.value).toBe('items')
    expect(paste('https://github.com/acme/web/compare/main...feat/x')).toBe(true)
    expect(page.value).toBe('compare')
    expect(openCompare.value).toEqual(BRANCHES)
  })
})

// One of the reader's branches, as the list has it.
const branch = (name: string, at: string) =>
  ({
    id: `branch acme/web ${name}`,
    kind: 'branch',
    branch: name,
    head: 'h1',
    repoId: 'R1',
    number: null,
    title: name,
    url: '',
    state: 'open',
    notPlanned: false,
    author: { login: 'ali', avatarUrl: '' },
    assignees: [],
    labels: [],
    comments: 0,
    createdAt: at,
    updatedAt: at,
    review: null,
    checks: null,
    merge: null,
    diff: null,
  }) as BranchItem

describe('the reader’s branches in the list', () => {
  it('show in the list, step from one’s page to the next, and give the focus back to the last one’s row', async () => {
    repos.value = new Map([['R1', { id: 'R1', fullName: 'acme/web', isArchived: false } as Repo]])
    ownBranches.value = [branch('feat', '2026-11-29T10:00:00Z'), branch('fix', '2026-11-29T09:00:00Z')]
    showItems({ kind: ['branch'] })
    expect(result.value.items.map((item) => item.title)).toEqual(['feat', 'fix'])
    showCompare({ repo: 'acme/web', base: null, head: 'feat' })
    expect(neighbors.value).toMatchObject({ at: 0, of: 2, next: { repo: 'acme/web', head: 'fix' } })
    moveTo(neighbors.value.next)
    expect(openCompare.value).toMatchObject({ head: 'fix' })
    const left = popped()
    leavePull()
    await left
    const [feat, fix] = result.value.items
    expect(wasClosed(fix, closedLast.value!)).toBe(true)
    expect(wasClosed(feat, closedLast.value!)).toBe(false)
    ownBranches.value = []
  })
})

describe('a page’s address in a link', () => {
  it('reads back as the same page, whatever its kind', () => {
    const places: Place[] = [
      { page: 'pull', ref: { repo: 'acme/web', number: 7 }, part: 'commits', run: { before: null, last: 'abc1234' } },
      { page: 'issue', issue: WEB },
      { page: 'compare', compare: { repo: 'acme/web', base: 'main', head: 'feat/x' }, part: 'checks', run: null },
    ]
    for (const place of places) expect(parseLink(new URL(placeLink(place), location.origin).href)).toEqual(place)
  })
})
