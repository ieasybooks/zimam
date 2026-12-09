import { describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

import { exportSettings, importSettings, settings } from '@/stores/settings'

describe('importSettings', () => {
  it('keeps what it knows and drops what would break the app', () => {
    importSettings(
      JSON.stringify({
        locale: 'fr',
        theme: 'dark',
        codeTheme: 'github',
        show: { labels: false },
        workspaces: [
          { id: 'a', name: 'Acme', token: '', sources: [{ kind: 'org', name: 'acme' }], views: [] },
          { id: 'broken', name: 'No sources' },
        ],
      }),
    )
    expect(settings.locale).not.toBe('fr')
    expect(settings.theme).toBe('dark')
    expect(settings.codeTheme).toBe('github')
    expect(settings.show).toMatchObject({ labels: false, author: true })
    expect(settings.workspaces.map((ws) => ws.id)).toEqual(['a'])
  })

  it('keeps the repositories picked and pinned, and drops sources and lists that would break the app', () => {
    importSettings(
      JSON.stringify({
        workspaces: [
          {
            id: 'a',
            name: 'Acme',
            token: '',
            sources: [
              { kind: 'org', name: 'acme', only: ['R1', 'R2'] },
              { kind: 'user', name: 'ali', only: 'R3' },
              { kind: 'team', name: 'x' },
              null,
            ],
            views: [],
            pinned: ['R2', 'R1'],
          },
          { id: 'b', name: 'Old', token: '', sources: [], views: [], pinned: [7] },
        ],
      }),
    )
    expect(settings.workspaces[0].sources).toEqual([
      { kind: 'org', name: 'acme', only: ['R1', 'R2'] },
      { kind: 'user', name: 'ali' },
    ])
    expect(settings.workspaces[0].pinned).toEqual(['R2', 'R1'])
    expect(settings.workspaces[1].pinned).toEqual([])
  })

  it('keeps the reader’s rules whole, and drops those that would break the app', () => {
    const rules = [
      { id: 'a', pattern: 'server/api/**', repo: 'acme/web', kind: 'area', value: 'backend' },
      { id: 'b', pattern: 'bun.lock', repo: null, kind: 'generated', value: false },
      { id: 'c', pattern: '*.md', repo: null, kind: 'lines', value: 'wrap' },
    ]
    importSettings(
      JSON.stringify({
        workspaces: [{ id: 'a', name: 'Acme', token: '', sources: [], views: [] }],
        rules: [
          ...rules,
          { id: 'd', pattern: '*.md', repo: null, kind: 'lines', value: 'backend' },
          { id: 'e', pattern: '*.md', repo: null, kind: 'colour', value: 'wrap' },
          { id: 'f', pattern: 'bun.lock', repo: null, kind: 'generated', value: 'yes' },
          { id: 'g', pattern: 'src/**', repo: 7, kind: 'area', value: 'code' },
          { id: 'h', pattern: 7, repo: null, kind: 'area', value: 'code' },
          { pattern: 'src/**', repo: null, kind: 'area', value: 'code' },
          null,
        ],
      }),
    )
    expect(settings.rules).toEqual(rules)
  })

  it('keeps one rule for the same files and where, the last, which decided between them', () => {
    importSettings(
      JSON.stringify({
        workspaces: [{ id: 'a', name: 'Acme', token: '', sources: [], views: [] }],
        rules: [
          { id: 'a', pattern: '*.md', repo: 'acme/web', kind: 'lines', value: 'scroll' },
          { id: 'b', pattern: '*.md', repo: null, kind: 'lines', value: 'scroll' },
          { id: 'c', pattern: '*.md', repo: 'Acme/Web', kind: 'lines', value: 'wrap' },
        ],
      }),
    )
    expect(settings.rules.map((rule) => rule.id)).toEqual(['b', 'c'])
  })

  it('refuses a file without workspaces', () => {
    expect(() => importSettings('{"theme":"light"}')).toThrow()
  })

  it('leaves tokens out of exports', () => {
    settings.workspaces[0].token = 'secret'
    expect(exportSettings()).not.toContain('secret')
  })
})

describe('settings from before version 2', () => {
  const old = {
    workspaces: [
      {
        id: 'ws',
        name: 'Acme',
        token: '',
        sources: [{ kind: 'org', name: 'acme' }],
        views: [
          { id: 'open', preset: 'open', query: '' },
          { id: 'prs', preset: 'prs', query: 'kind=pr' },
          { id: 'awaiting', preset: 'awaiting', query: 'kind=pr&review=pending' },
          { id: 'quiet', preset: 'quiet', query: 'updated=stale&sort=quiet' },
          { id: 'mine', name: 'Bugs to review', query: 'label=bug&review=pending' },
        ],
      },
    ],
  }

  it('split awaiting review, sort pull requests by readiness and add a view of what involves me', () => {
    importSettings(JSON.stringify(old))
    const views = settings.workspaces[0].views
    expect(settings.version).toBe(2)
    expect(views.map((view) => view.preset ?? view.name)).toEqual([
      'open',
      'prs',
      'awaiting',
      'mine',
      'quiet',
      'Bugs to review',
    ])
    expect(views.find((view) => view.id === 'prs')?.query).toBe('kind=pr&sort=ready')
    expect(views.find((view) => view.id === 'awaiting')?.query).toBe('kind=pr&review=required')
    expect(views.find((view) => view.preset === 'mine')?.query).toBe('me=assigned&me=authored&me=review')
    expect(views.find((view) => view.id === 'mine')?.query).toBe('label=bug&review=required')
  })

  it('leave settings that are already up to date alone', () => {
    const current = { ...old, version: 2 }
    importSettings(JSON.stringify(current))
    expect(settings.workspaces[0].views.map((view) => view.query)).toEqual(old.workspaces[0].views.map((v) => v.query))
  })

  it('are saved once upgraded, so the upgrade happens once', async () => {
    localStorage.setItem('zimam:settings', JSON.stringify(old))
    vi.resetModules()
    const first = await import('@/stores/settings')
    const added = first.settings.workspaces[0].views.find((view) => view.preset === 'mine')
    expect(JSON.parse(localStorage.getItem('zimam:settings')!).version).toBe(2)
    vi.resetModules()
    const second = await import('@/stores/settings')
    expect(second.settings.workspaces[0].views.filter((view) => view.preset === 'mine')).toEqual([added])
  })
})

describe('settings at load', () => {
  it("leave stored settings alone when they can't be read", async () => {
    localStorage.setItem('zimam:settings', '{not json')
    vi.resetModules()
    await import('@/stores/settings')
    expect(localStorage.getItem('zimam:settings')).toBe('{not json')
  })

  it("drop views that would break the app, and don't store a workspace picked by the address", async () => {
    const stored = {
      version: 2,
      activeWorkspaceId: 'a',
      workspaces: ['a', 'b'].map((id) => ({
        id,
        name: id,
        token: '',
        sources: [],
        views: [null, { id: 'v', query: '' }, { id: 7 }],
      })),
    }
    localStorage.setItem('zimam:settings', JSON.stringify(stored))
    history.replaceState(null, '', '/?w=b')
    vi.resetModules()
    const { settings: loaded } = await import('@/stores/settings')
    history.replaceState(null, '', '/')
    expect(loaded.activeWorkspaceId).toBe('b')
    expect(loaded.workspaces[0].views).toEqual([{ id: 'v', query: '' }])
    expect(JSON.parse(localStorage.getItem('zimam:settings')!).activeWorkspaceId).toBe('a')
  })
})

// Three workspaces: one of another account, and two that bring acme/web.
const withThree = (active: string) => ({
  version: 2,
  activeWorkspaceId: active,
  workspaces: [
    { ...workspace('nuxt'), sources: [{ kind: 'org', name: 'nuxt' }] },
    { ...workspace('acme'), sources: [{ kind: 'org', name: 'acme' }] },
    { ...workspace('web'), sources: [{ kind: 'repo', name: 'acme/web' }] },
  ],
})

// The workspace a load at an address picks, with another open.
async function pickedAt(address: string, active: string) {
  localStorage.setItem('zimam:settings', JSON.stringify(withThree(active)))
  history.replaceState(null, '', address)
  vi.resetModules()
  const { settings: loaded } = await import('@/stores/settings')
  history.replaceState(null, '', '/')
  return loaded.activeWorkspaceId
}

describe('the workspace an address picks', () => {
  it('brings the repository of a pull request, an issue or two branches compared GitHub’s address names', async () => {
    for (const path of ['/acme/web/pull/7/files', '/acme/web/issues/12', '/acme/web/compare/main...feat'])
      expect([path, await pickedAt(path, 'nuxt')]).toEqual([path, 'acme'])
    expect(await pickedAt('/', 'nuxt')).toBe('nuxt')
  })

  it('keeps the one open when it brings the repository, and the one named when this browser has it', async () => {
    expect(await pickedAt('/acme/web/pull/7', 'web')).toBe('web')
    expect(await pickedAt('/acme/web/pull/7?w=nuxt', 'web')).toBe('nuxt')
    // Another browser's workspace, as in a link someone sent.
    expect(await pickedAt('/acme/web/pull/7?w=theirs', 'nuxt')).toBe('acme')
  })
})

// A workspace as stored, with nothing in it yet.
const workspace = (id: string) => ({ id, name: id, token: '', sources: [], views: [], pinned: [] })

describe('settings another tab saved', () => {
  it('keep what it changed when this tab changes something else before hearing of it', async () => {
    localStorage.clear()
    vi.resetModules()
    const tab = (await import('@/stores/settings')).settings
    tab.density = 'compact'
    await nextTick()
    // The other tab hides bots' posts. The browser hasn't told this tab yet, which changes its theme.
    const theirs = JSON.stringify({ ...JSON.parse(localStorage.getItem('zimam:settings')!), bots: 'hide' })
    localStorage.setItem('zimam:settings', theirs)
    tab.theme = 'dark'
    await nextTick()
    expect(JSON.parse(localStorage.getItem('zimam:settings')!)).toMatchObject({ bots: 'hide', theme: 'dark' })
    expect(tab.bots).toBe('hide')
    // The browser tells it at last, of what's older now than what's stored.
    globalThis.dispatchEvent(new StorageEvent('storage', { key: 'zimam:settings', newValue: theirs }))
    await nextTick()
    expect(tab).toMatchObject({ bots: 'hide', theme: 'dark' })
  })

  it('keep what it changed in a workspace, and what this tab changed in the same one or another', async () => {
    localStorage.clear()
    localStorage.setItem('zimam:settings', JSON.stringify({ version: 2, workspaces: [workspace('a'), workspace('b')] }))
    vi.resetModules()
    const tab = (await import('@/stores/settings')).settings
    // The other tab saves a view in the first workspace, and names the second anew. This tab hasn't heard yet: it
    // pins a repository in the first, and takes the second's token.
    const stored = JSON.parse(localStorage.getItem('zimam:settings')!)
    stored.workspaces[0].views = [{ id: 'v', name: 'Mine', query: 'is:open' }]
    stored.workspaces[1].name = 'Work'
    localStorage.setItem('zimam:settings', JSON.stringify(stored))
    tab.workspaces[0].pinned = ['R1']
    tab.workspaces[1].token = 'secret'
    await nextTick()
    const saved = JSON.parse(localStorage.getItem('zimam:settings')!).workspaces
    expect(saved).toMatchObject([
      { id: 'a', views: [{ id: 'v' }], pinned: ['R1'] },
      { id: 'b', name: 'Work', token: 'secret' },
    ])
    expect(tab.workspaces).toEqual(saved)
  })

  it('keep the workspaces either tab added, and leave out those either took away', async () => {
    localStorage.clear()
    localStorage.setItem('zimam:settings', JSON.stringify({ version: 2, workspaces: [workspace('a'), workspace('b')] }))
    vi.resetModules()
    const tab = (await import('@/stores/settings')).settings
    const stored = JSON.parse(localStorage.getItem('zimam:settings')!)
    stored.workspaces = [workspace('a'), workspace('c')]
    localStorage.setItem('zimam:settings', JSON.stringify(stored))
    tab.workspaces = [workspace('b'), workspace('d')]
    await nextTick()
    expect(JSON.parse(localStorage.getItem('zimam:settings')!).workspaces.map((ws: { id: string }) => ws.id)).toEqual([
      'c',
      'd',
    ])
  })
})
