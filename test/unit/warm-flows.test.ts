import { flushPromises, mount } from '@vue/test-utils'
import { IDBKeyRange, indexedDB } from 'fake-indexeddb'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { triggerRef } from 'vue'

import CheckRuns from '@/components/CheckRuns.vue'
import IssueView from '@/components/IssueView.vue'
import { readOwnBranches } from '@/lib/branches'
import { deleteCache } from '@/lib/cache'
import { readChanges, readListings, readTexts } from '@/lib/changes'
import { readCheckRuns } from '@/lib/checks'
import { createGitHub, GitHubError, NotFoundError, type GitHub } from '@/lib/github'
import { IssueMissing, peekIssue, peekIssueSync, readIssue, readMoreComments, type Thread } from '@/lib/issue'
import { ORG_REPOS, REVIEW_REQUESTED, SEARCH, type RawItem, type RawRepo } from '@/lib/queries'
import { idleStatus, Syncer, type SyncStore } from '@/lib/sync'
import { attachWarm, deleteWarm, openWarm, resetWarmDb } from '@/lib/warm'
import { i18n } from '@/locale'
import { branchOpened, ownBranches } from '@/stores/branches'
import { branches } from '@/stores/compare'
import { backgroundClient, client, items, loaded, manualSyncTick, me, repos, status, syncing } from '@/stores/data'
import {
  areasState,
  bytesAt,
  commitsInSight,
  commitsOnScreen,
  commitTick,
  comparison,
  contentOf,
  drawnOf,
  filesState,
  listedFiles,
  missingBranch,
  problem,
  pull,
  refreshFailed,
  refreshPull,
  runs,
  runsState,
  setViewed,
  viewedWhole,
} from '@/stores/pull'
import { progress, stackOnScreen } from '@/stores/stack'
import { openCompare, openIssue, openPull, pullScope } from '@/stores/view'
import type { Item, Repo, Workspace } from '@/types'

// jsdom has no IndexedDB and no Element.prototype.scrollTo.
Object.assign(globalThis, { indexedDB, IDBKeyRange })
Element.prototype.scrollTo = () => {}

// Nuxt UI's components need its Vite plugin. Plain stand-ins suffice for mounting IssueView.
const { stand } = vi.hoisted(() => ({
  stand: (tag: string) => async () => {
    const vue = await import('vue')
    return {
      default: vue.defineComponent({
        props: { label: { type: String, default: undefined } },
        setup:
          (props, { slots }) =>
          () =>
            vue.h(tag, props.label ?? slots.default?.()),
      }),
    }
  },
}))
vi.mock('@nuxt/ui/components/Avatar.vue', stand('span'))
vi.mock('@nuxt/ui/components/Button.vue', stand('button'))
vi.mock('@nuxt/ui/components/Icon.vue', stand('span'))
vi.mock('@nuxt/ui/components/Popover.vue', stand('span'))
vi.mock('@nuxt/ui/components/Skeleton.vue', stand('div'))
vi.mock('@nuxt/ui/components/Tooltip.vue', stand('span'))

const OID_BASE = 'a'.repeat(40)
const OID_H1 = 'b'.repeat(40)
const OID_H2 = 'c'.repeat(40)
const BLOB_1 = '1'.repeat(40)
const BLOB_2 = '2'.repeat(40)

const hex40 = (tag: string, n: number) => `${tag}${n.toString(16).padStart(4, '0')}`.padEnd(40, '0').slice(0, 40)

const makeCommitList = (oids: string[], baseOid: string) =>
  oids.map((oid, idx) => ({
    commit: {
      oid,
      abbreviatedOid: oid.slice(0, 7),
      messageHeadline: `commit ${idx + 1}`,
      messageBody: '',
      committedDate: `2026-12-01T10:${String(idx).padStart(2, '0')}:00Z`,
      author: { name: 'Ali', avatarUrl: '', user: { login: 'ali' } },
      statusCheckRollup: { state: 'SUCCESS' },
      parents: { nodes: [{ oid: idx === 0 ? baseOid : oids[idx - 1] }] },
    },
  }))

const makeRebasedPr = (num: number, oids: string[], baseOid: string) => ({
  id: `PR_REB_${num}`,
  number: num,
  title: `Rebased PR #${num}`,
  url: `https://github.com/acme/web/pull/${num}`,
  state: 'OPEN',
  isDraft: false,
  bodyHTML: '',
  author: { login: 'ali', avatarUrl: '' },
  authorAssociation: 'MEMBER',
  createdAt: '2026-12-01T09:00:00Z',
  updatedAt: '2026-12-01T10:30:00Z',
  baseRefName: 'main',
  headRefName: `reb-${num}`,
  baseRefOid: baseOid,
  headRefOid: oids.at(-1)!,
  headRepositoryOwner: { login: 'acme' },
  isCrossRepository: false,
  additions: 20,
  deletions: 5,
  changedFiles: 4,
  reviewDecision: null,
  mergeable: 'MERGEABLE',
  mergeStateStatus: 'CLEAN',
  labels: { nodes: [] },
  assignees: { nodes: [] },
  reviewRequests: { nodes: [] },
  latestOpinionatedReviews: { nodes: [] },
  headCommit: { nodes: [{ commit: { oid: oids.at(-1)!, statusCheckRollup: { state: 'SUCCESS' } } }] },
  commits: {
    totalCount: oids.length,
    pageInfo: { hasNextPage: false, endCursor: null },
    nodes: makeCommitList(oids, baseOid),
  },
  files: {
    pageInfo: { hasNextPage: false, endCursor: null },
    nodes: [
      ...Array.from({ length: oids.length }, (_, i) => ({ path: `file-${i}.ts`, viewerViewedState: 'VIEWED' })),
      { path: 'shared.ts', viewerViewedState: 'VIEWED' },
      { path: 'gone.ts', viewerViewedState: 'VIEWED' },
      { path: 'late.ts', viewerViewedState: 'VIEWED' },
    ],
  },
  timelineItems: { totalCount: 0, pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
  reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
  stack: null,
})

let seq = 0
const wsId = (label: string) => `flow-${label}-${++seq}`

function held() {
  const gate: { open?: () => void } = {}
  const promise = new Promise<void>((resolve) => (gate.open = resolve))
  return { promise, open: () => gate.open?.() }
}

const json = (body: unknown, statusCode = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status: statusCode,
    headers: { 'Content-Type': 'application/json', ...headers },
  })

const emptySyncStore = (): SyncStore => ({
  repos: new Map(),
  items: new Map(),
  me: { login: null, requested: new Set() },
  changed: () => {},
})

const rawIssueWithComment = (title: string, commentId: string, cursor: string | null) => ({
  id: 'I7',
  url: 'https://github.com/acme/web/issues/7',
  title,
  state: 'OPEN',
  stateReason: null,
  createdAt: '2026-11-01T10:00:00Z',
  lastEditedAt: null,
  authorAssociation: 'NONE',
  bodyHTML: '<p>Body</p>',
  author: null,
  labels: { nodes: [] },
  assignees: { nodes: [] },
  comments: {
    totalCount: 2,
    pageInfo: { hasNextPage: cursor !== null, endCursor: cursor },
    nodes: [
      {
        id: commentId,
        url: '',
        createdAt: '2026-11-02T10:00:00Z',
        lastEditedAt: null,
        isMinimized: false,
        minimizedReason: null,
        authorAssociation: 'NONE',
        bodyHTML: `<p>${commentId}</p>`,
        author: null,
      },
    ],
  },
})

const branchesAnswer = (names: string[]) => ({
  data: {
    repository: {
      defaultBranchRef: { name: 'main' },
      refs: {
        totalCount: names.length,
        nodes: names.map((name, index) => ({
          name,
          target: {
            committedDate: `2026-11-2${5 - index}T10:00:00Z`,
            author: { name: 'Ali', avatarUrl: '', user: { login: 'ali' } },
          },
        })),
      },
    },
  },
  errors: [],
})

const makeCompareClient = (
  warm: ReturnType<typeof openWarm>,
  opts: { hold?: Promise<void>; missing?: boolean } = {},
) => {
  const request = vi.fn(async (query: string) => {
    if (query.includes('compare(headRef:')) {
      await opts.hold
      if (opts.missing) {
        return {
          data: {
            repository: {
              ref: { target: { oid: OID_BASE }, compare: null },
              pullRequests: { nodes: [] },
            },
          },
          errors: [{ type: 'NOT_FOUND', message: 'No branch' }],
        }
      }
      return {
        data: {
          repository: {
            ref: {
              target: { oid: OID_BASE },
              compare: {
                behindBy: 0,
                status: 'AHEAD',
                headTarget: { oid: OID_H1 },
                commits: {
                  totalCount: 1,
                  pageInfo: { hasPreviousPage: false, startCursor: null },
                  nodes: [
                    {
                      oid: OID_H1,
                      messageHeadline: 'Commit 1',
                      messageBody: '',
                      committedDate: '2026-11-25T10:00:00Z',
                      url: 'https://github.com/acme/web/commit/' + OID_H1,
                      author: { name: 'Ali', user: null },
                      parents: { totalCount: 1, nodes: [{ oid: OID_BASE }] },
                      statusCheckRollup: null,
                    },
                  ],
                },
              },
            },
            pullRequests: { nodes: [] },
          },
        },
        errors: [],
      }
    }
    if (query.includes('refs(refPrefix:')) {
      return {
        data: { repository: { defaultBranchRef: { name: 'main' }, refs: { totalCount: 0, nodes: [] } } },
        errors: [],
      }
    }
    if (query.includes('... on Tree')) return { data: { repository: {} }, errors: [] }
    return { data: { repository: { f0: null } }, errors: [] }
  })
  const rest = vi.fn(async () => ({
    merge_base_commit: { sha: OID_BASE },
    files: [{ filename: 'a.ts', status: 'modified', additions: 1, deletions: 0, sha: BLOB_1 }],
  }))
  const gh = {
    request,
    query: async <T>(text: string) => (await request(text)).data as T,
    rest,
    restKept: vi.fn().mockResolvedValue([]),
    first() {
      return this
    },
  } as unknown as GitHub
  attachWarm(gh, warm)
  return gh
}

beforeEach(() => {
  localStorage.clear()
  resetWarmDb()
  openPull.value = null
  openCompare.value = null
  openIssue.value = null
  pullScope.value = null
  stackOnScreen.value = false
  client.value = null
  backgroundClient.value = null
  loaded.value = false
  syncing.value = false
  me.value = { login: null, requested: new Set() }
  items.value = new Map()
  repos.value = new Map()
  status.value = idleStatus()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

afterAll(() => {
  openPull.value = null
  openCompare.value = null
})

describe('Syncer reload and reconcile optimizations', () => {
  it('uses persisted ETags and token fingerprint on reload to confirm freshness with 0 GraphQL queries, and catches changes immediately', async () => {
    const id = wsId('sync-reload')
    const ws: Workspace = {
      id,
      name: 'acme',
      token: 'token-1',
      sources: [{ kind: 'org', name: 'acme' }],
      views: [],
      pinned: [],
    }
    const repo: RawRepo = {
      id: 'R1',
      name: 'web',
      nameWithOwner: 'acme/web',
      description: null,
      isPrivate: false,
      isArchived: false,
      pushedAt: '2026-11-25T10:00:00Z',
      owner: { login: 'acme', avatarUrl: '' },
      primaryLanguage: null,
      openIssues: { totalCount: 1 },
      openPrs: { totalCount: 0 },
      allIssues: { totalCount: 1 },
      allPrs: { totalCount: 0 },
    }
    const issue: RawItem = {
      kind: 'Issue',
      id: 'I1',
      number: 1,
      title: 'Original title',
      url: '',
      state: 'OPEN',
      createdAt: '2026-11-20T10:00:00Z',
      updatedAt: '2026-11-25T10:00:00Z',
      author: null,
      assignees: { nodes: [] },
      labels: { nodes: [] },
      comments: { totalCount: 0 },
      repository: { id: 'R1' },
    }
    let now = Date.parse('2026-11-25T12:00:00Z')
    vi.spyOn(Date, 'now').mockImplementation(() => now)

    let probeEtag = '"etag-1"'
    let updatedTitle = 'Original title'
    const calls: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof globalThis.fetch>(async (url, init) => {
        const path = (url as string).replace('https://api.github.com', '')
        if (path.startsWith('/orgs/acme/issues')) {
          calls.push('probe')
          const inm = (init?.headers as Record<string, string> | undefined)?.['If-None-Match']
          if (inm === probeEtag) return new Response(null, { status: 304 })
          return json([], 200, { etag: probeEtag })
        }
        const { query } = JSON.parse(init?.body as string) as { query: string }
        if (query === ORG_REPOS) {
          calls.push('repos')
          return json({
            data: {
              organization: { repositories: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [repo] } },
            },
          })
        }
        if (query === REVIEW_REQUESTED) {
          calls.push('requested')
          return json({
            data: {
              viewer: { login: 'ali' },
              search: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
            },
          })
        }
        if (query === SEARCH) {
          calls.push('search')
          const nodes =
            updatedTitle === 'Original title'
              ? []
              : [{ ...issue, title: updatedTitle, updatedAt: new Date(now).toISOString() }]
          return json({
            data: { search: { issueCount: nodes.length, pageInfo: { hasNextPage: false, endCursor: null }, nodes } },
          })
        }
        calls.push('items')
        return json({
          data: {
            repository: {
              issues: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [issue] },
            },
          },
        })
      }),
    )

    // First session: initial sync + two ticks so searchedAt and probe ETag are established.
    const w1 = openWarm(id, ws.token)
    const s1 = await Syncer.open(ws, createGitHub(ws.token, { warm: w1 }), emptySyncStore(), idleStatus())
    await s1.start()
    now += 60_000
    await s1.sync()
    now += 60_000
    await s1.sync()
    s1.stop()
    await new Promise((resolve) => setTimeout(resolve, 20))
    w1.close()

    // Reload 1 (unchanged on GitHub, same token): ONLY a free 304 probe! Zero GraphQL queries!
    now += 60_000
    calls.length = 0
    const w2 = openWarm(id, ws.token)
    const store2 = emptySyncStore()
    const s2 = await Syncer.open(ws, createGitHub(ws.token, { warm: w2 }), store2, idleStatus())
    await s2.start()
    expect(calls).toEqual(['probe'])
    expect(store2.items.get('I1')?.title).toBe('Original title')
    s2.stop()
    w2.close()

    // Reload 2 (something changed on GitHub): probe gets 200 with new ETag -> triggers SEARCH -> fresh data!
    now += 60_000
    probeEtag = '"etag-2"'
    updatedTitle = 'Fresh after reload'
    calls.length = 0
    const w3 = openWarm(id, ws.token)
    const store3 = emptySyncStore()
    const s3 = await Syncer.open(ws, createGitHub(ws.token, { warm: w3 }), store3, idleStatus())
    await s3.start()
    expect(calls).toEqual(['probe', 'search', 'search'])
    expect(store3.items.get('I1')?.title).toBe('Fresh after reload')
    s3.stop()
    w3.close()

    // Reload 3 (token rotated): drops Token 1's cached repos/items immediately on Syncer.open() (never exposing Token 1's
    // data), re-asks REVIEW_REQUESTED, and does not reuse Token 1's ETag.
    now += 60_000
    calls.length = 0
    const rotated = { ...ws, token: 'token-2' }
    const w4 = openWarm(id, rotated.token)
    const rotatedStore = emptySyncStore()
    const s4 = await Syncer.open(rotated, createGitHub(rotated.token, { warm: w4 }), rotatedStore, idleStatus())
    expect(rotatedStore.repos.size).toBe(0)
    expect(rotatedStore.items.size).toBe(0)
    await s4.start()
    expect(calls).toContain('requested')
    s4.stop()
    w4.close()

    // Reload 4 (sources changed): Syncer.fit() invalidates searchedAt and requestedAt so REVIEW_REQUESTED & SEARCH run.
    now += 60_000
    calls.length = 0
    const changedSources: Workspace = {
      ...rotated,
      sources: [{ kind: 'org', name: 'acme', only: ['R1'] }],
    }
    const w5 = openWarm(id, changedSources.token)
    const s5 = await Syncer.open(
      changedSources,
      createGitHub(changedSources.token, { warm: w5 }),
      emptySyncStore(),
      idleStatus(),
    )
    await s5.start()
    expect(calls).toContain('requested')
    expect(calls).toContain('search')
    s5.stop()
    w5.close()

    await Promise.all([deleteCache(id), deleteWarm(id)])
  })

  it('never misses a change when SEARCH fails after probe or when reloading during the SETTLE window', async () => {
    const id = wsId('sync-atomic-etag')
    const ws: Workspace = {
      id,
      name: 'acme',
      token: 'token-1',
      sources: [{ kind: 'org', name: 'acme' }],
      views: [],
      pinned: [],
    }
    const repo: RawRepo = {
      id: 'R1',
      name: 'web',
      nameWithOwner: 'acme/web',
      description: null,
      isPrivate: false,
      isArchived: false,
      pushedAt: '2026-11-25T10:00:00Z',
      owner: { login: 'acme', avatarUrl: '' },
      primaryLanguage: null,
      openIssues: { totalCount: 1 },
      openPrs: { totalCount: 0 },
      allIssues: { totalCount: 1 },
      allPrs: { totalCount: 0 },
    }
    const issue: RawItem = {
      kind: 'Issue',
      id: 'I1',
      number: 1,
      title: 'v1',
      url: '',
      state: 'OPEN',
      createdAt: '2026-11-20T10:00:00Z',
      updatedAt: '2026-11-25T10:00:00Z',
      author: null,
      assignees: { nodes: [] },
      labels: { nodes: [] },
      comments: { totalCount: 0 },
      repository: { id: 'R1' },
    }
    let now = Date.parse('2026-11-25T12:00:00Z')
    vi.spyOn(Date, 'now').mockImplementation(() => now)

    let probeEtag = '"e1"'
    let failSearch = false
    let title = 'v1'
    const calls: string[] = []
    const sentIfNoneMatch: (string | undefined)[] = []

    vi.stubGlobal(
      'fetch',
      vi.fn<typeof globalThis.fetch>(async (url, init) => {
        const path = (url as string).replace('https://api.github.com', '')
        if (path.startsWith('/orgs/acme/issues')) {
          calls.push('probe')
          const inm = (init?.headers as Record<string, string> | undefined)?.['If-None-Match']
          sentIfNoneMatch.push(inm)
          if (inm === probeEtag) return new Response(null, { status: 304 })
          return json([], 200, { etag: probeEtag })
        }
        const { query } = JSON.parse(init?.body as string) as { query: string }
        if (query === ORG_REPOS) {
          return json({
            data: {
              organization: { repositories: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [repo] } },
            },
          })
        }
        if (query === REVIEW_REQUESTED) {
          return json({
            data: {
              viewer: { login: 'ali' },
              search: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
            },
          })
        }
        if (query === SEARCH) {
          calls.push('search')
          if (failSearch) return new Response('boom', { status: 500 })
          const nodes = title === 'v1' ? [] : [{ ...issue, title, updatedAt: new Date(now).toISOString() }]
          return json({
            data: { search: { issueCount: nodes.length, pageInfo: { hasNextPage: false, endCursor: null }, nodes } },
          })
        }
        return json({
          data: { repository: { issues: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [issue] } } },
        })
      }),
    )

    // Establish baseline cache + committed ETag "e1".
    const w1 = openWarm(id, ws.token)
    const s1 = await Syncer.open(ws, createGitHub(ws.token, { warm: w1 }), emptySyncStore(), idleStatus())
    await s1.start()
    now += 60_000
    await s1.sync()
    now += 60_000
    await s1.sync()
    s1.stop()
    w1.close()

    // Case A: GitHub changes (ETag -> "e2"), probe returns 'changed', THEN SEARCH fails (500)!
    // Even if user reloads 3.5 minutes later (past SETTLE = 3 min), the uncommitted "e2" was NEVER persisted,
    // so reload still sends "e1", gets 200 'changed', and runs SEARCH!
    now += 60_000
    probeEtag = '"e2"'
    title = 'v2'
    failSearch = true
    const wFail = openWarm(id, ws.token)
    const sFail = await Syncer.open(ws, createGitHub(ws.token, { warm: wFail }), emptySyncStore(), idleStatus())
    await sFail.start()
    sFail.stop()
    wFail.close()

    now += 3.5 * 60_000
    failSearch = false
    calls.length = 0
    sentIfNoneMatch.length = 0
    const wRecover = openWarm(id, ws.token)
    const recoverStore = emptySyncStore()
    const sRecover = await Syncer.open(ws, createGitHub(ws.token, { warm: wRecover }), recoverStore, idleStatus())
    await sRecover.start()
    expect(sentIfNoneMatch).toEqual(['"e1"'])
    expect(calls).toEqual(['probe', 'search', 'search'])
    expect(recoverStore.items.get('I1')?.title).toBe('v2')
    sRecover.stop()
    wRecover.close()

    // Case B: Reload 1 minute later (still inside SETTLE = 3 min after the probed change):
    // GitHub's REST ETag is already "e2" (would answer 304!), yet Syncer persisted `settleUntil`/`busy`
    // and STILL runs SEARCH to catch a lagging search-index update ('v2-lagged')!
    now += 60_000
    title = 'v2-lagged'
    calls.length = 0
    const wSettle = openWarm(id, ws.token)
    const settleStore = emptySyncStore()
    const sSettle = await Syncer.open(ws, createGitHub(ws.token, { warm: wSettle }), settleStore, idleStatus())
    await sSettle.start()
    expect(calls).toEqual(['search', 'search'])
    expect(settleStore.items.get('I1')?.title).toBe('v2-lagged')
    sSettle.stop()
    wSettle.close()

    await Promise.all([deleteCache(id), deleteWarm(id)])
  })

  it('skips open-item reconciliation for already-loaded archived repos, and reconciles them once unarchived', async () => {
    const id = wsId('sync-archived')
    const ws: Workspace = {
      id,
      name: 'acme',
      token: 't',
      sources: [{ kind: 'org', name: 'acme' }],
      views: [],
      pinned: [],
    }
    let archived = true
    const itemReads: string[] = []
    const gh = {
      first() {
        return this
      },
      scopes: () => ['repo'],
      rate: () => null,
      probe: async () => 'same' as const,
      rest: () => Promise.reject(new Error('unused')),
      raw: () => Promise.reject(new Error('unused')),
      markdown: () => Promise.reject(new Error('unused')),
      restKept: () => Promise.reject(new Error('unused')),
      async request<T>(text: string, variables: Record<string, unknown> = {}) {
        return { data: await gh.query<T>(text, variables), errors: [] }
      },
      async query<T>(text: string, variables: Record<string, unknown> = {}): Promise<T> {
        if (text === ORG_REPOS) {
          const active: RawRepo = {
            id: 'R-active',
            name: 'active',
            nameWithOwner: 'acme/active',
            description: null,
            isPrivate: false,
            isArchived: false,
            pushedAt: null,
            owner: { login: 'acme', avatarUrl: '' },
            primaryLanguage: null,
            openIssues: { totalCount: 1 },
            openPrs: { totalCount: 0 },
            allIssues: { totalCount: 1 },
            allPrs: { totalCount: 0 },
          }
          const shelf: RawRepo = {
            ...active,
            id: 'R-shelf',
            name: 'shelf',
            nameWithOwner: 'acme/shelf',
            isArchived: archived,
          }
          return {
            organization: {
              repositories: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [active, shelf] },
            },
          } as T
        }
        if (text === REVIEW_REQUESTED)
          return {
            viewer: { login: 'ali' },
            search: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
          } as T
        if (text === SEARCH)
          return { search: { issueCount: 0, pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] } } as T
        const name = variables.name as string
        itemReads.push(name)
        const node: RawItem = {
          kind: 'Issue',
          id: `I-${name}`,
          number: 1,
          title: name,
          url: '',
          state: 'OPEN',
          createdAt: '2026-11-20T10:00:00Z',
          updatedAt: '2026-11-25T10:00:00Z',
          author: null,
          assignees: { nodes: [] },
          labels: { nodes: [] },
          comments: { totalCount: 0 },
          repository: { id: `R-${name}` },
        }
        return { repository: { issues: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [node] } } } as T
      },
    } as unknown as GitHub

    let now = Date.parse('2026-11-25T12:00:00Z')
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    const store: SyncStore = {
      repos: new Map(),
      items: new Map(),
      me: { login: null, requested: new Set() },
      changed: () => {},
    }
    const syncer = await Syncer.open(ws, gh, store, idleStatus())
    await syncer.sync()
    expect(itemReads.toSorted()).toEqual(['active', 'shelf'])

    // Manual refresh 15 min later reconciles active repo only, skipping read-only archived shelf.
    now += 15 * 60_000
    itemReads.length = 0
    await syncer.sync(true)
    expect(itemReads).toEqual(['active'])

    // Once shelf is unarchived, the next refresh immediately reconciles it too.
    archived = false
    now += 15 * 60_000
    itemReads.length = 0
    await syncer.sync(true)
    expect(itemReads.toSorted()).toEqual(['active', 'shelf'])

    syncer.stop()
    await deleteCache(id)
  })
})

describe('PR page instant warm reload and session reactivation', () => {
  it('hydrates a reloaded PR from IndexedDB before GitHub answers, with 0 change/blob/folder calls, and applies live updates', async () => {
    const id = wsId('pr-reload')
    const ref = { repo: 'acme/web', number: 42 }
    repos.value = new Map([['R1', { id: 'R1', fullName: 'acme/web' } as Repo]])

    let pullTitle = 'Initial title'
    let pullHold: Promise<void> | null = null
    const counts = { pull: 0, compare: 0, blobs: 0, trees: 0, checks: 0 }

    const makeClient = (warm: ReturnType<typeof openWarm>) => {
      const request = vi.fn(async (query: string, variables: Record<string, unknown> = {}) => {
        if (query.includes('pullRequest(number: $number)')) {
          counts.pull++
          await pullHold
          return {
            data: {
              repository: {
                pullRequest: {
                  id: 'P42',
                  url: 'https://github.com/acme/web/pull/42',
                  title: pullTitle,
                  number: 42,
                  state: 'OPEN',
                  isDraft: false,
                  createdAt: '2026-11-20T10:00:00Z',
                  lastEditedAt: null,
                  authorAssociation: 'MEMBER',
                  bodyHTML: '<p>Body</p>',
                  author: null,
                  mergedBy: null,
                  mergedAt: null,
                  updatedAt: pullTitle === 'Initial title' ? '2026-11-25T10:00:00Z' : '2026-11-25T10:05:00Z',
                  baseRefName: 'main',
                  headRefName: 'feat',
                  baseRefOid: OID_BASE,
                  headRefOid: OID_H1,
                  isCrossRepository: false,
                  headRepositoryOwner: { login: 'acme' },
                  additions: 5,
                  deletions: 1,
                  changedFiles: 1,
                  reviewDecision: null,
                  mergeable: 'MERGEABLE',
                  mergeStateStatus: 'CLEAN',
                  labels: { nodes: [] },
                  assignees: { nodes: [] },
                  reviewRequests: { nodes: [] },
                  latestOpinionatedReviews: { nodes: [] },
                  commits: {
                    totalCount: 1,
                    pageInfo: { hasNextPage: false, endCursor: null },
                    nodes: [
                      {
                        commit: {
                          oid: OID_H1,
                          messageHeadline: 'Add feature',
                          messageBody: '',
                          committedDate: '2026-11-25T10:00:00Z',
                          url: 'https://github.com/acme/web/commit/' + OID_H1,
                          author: { name: 'Ali', user: null },
                          parents: { totalCount: 1, nodes: [{ oid: OID_BASE }] },
                          statusCheckRollup: null,
                        },
                      },
                    ],
                  },
                  files: {
                    pageInfo: { hasNextPage: false, endCursor: null },
                    nodes: [{ path: 'src/app.ts', viewerViewedState: 'UNVIEWED', changeType: 'MODIFIED' }],
                  },
                  timelineItems: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
                  reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
                  stack: null,
                },
              },
            },
            errors: [],
          }
        }
        if (query.includes('... on Tree')) {
          counts.trees++
          const exprs = Object.entries(variables).filter(([k]) => k.startsWith('e'))
          return {
            data: {
              repository: Object.fromEntries(
                exprs.map(([k, v]) => [
                  `f${k.slice(1)}`,
                  (v as string).endsWith(':')
                    ? { entries: [{ name: 'package.json', type: 'blob' }] }
                    : { entries: [{ name: 'app.ts', type: 'blob' }] },
                ]),
              ),
            },
            errors: [],
          }
        }
        if (query.includes('... on Blob')) {
          counts.blobs++
          const exprs = Object.entries(variables).filter(([k]) => k.startsWith('e'))
          return {
            data: {
              repository: Object.fromEntries(
                exprs.map(([k, v]) => {
                  const expr = v as string
                  if (expr.endsWith('.gitattributes')) return [`f${k.slice(1)}`, null]
                  if (expr.endsWith('package.json'))
                    return [
                      `f${k.slice(1)}`,
                      {
                        oid: BLOB_2,
                        text: '{"dependencies":{"vue":"3"}}',
                        isBinary: false,
                        isTruncated: false,
                        byteSize: 28,
                      },
                    ]
                  return [
                    `f${k.slice(1)}`,
                    { oid: BLOB_1, text: 'export const x = 1\n', isBinary: false, isTruncated: false, byteSize: 19 },
                  ]
                }),
              ),
            },
            errors: [],
          }
        }
        counts.checks++
        return { data: { node: { commits: { nodes: [] } } }, errors: [] }
      })
      const rest = vi.fn(async () => {
        counts.compare++
        return {
          merge_base_commit: { sha: OID_BASE },
          files: [{ filename: 'src/app.ts', status: 'modified', additions: 5, deletions: 1, sha: BLOB_1 }],
        }
      })
      const gh = {
        request,
        query: async <T>(text: string) => (await request(text)).data as T,
        rest,
        first() {
          return this
        },
      } as unknown as GitHub
      attachWarm(gh, warm)
      return gh
    }

    // Visit 1: cold load populates snapshot + immutable git cache.
    const w1 = openWarm(id, 'tok')
    client.value = makeClient(w1)
    openPull.value = ref
    await vi.waitFor(() => {
      expect(pull.value?.title).toBe('Initial title')
      expect(filesState.value).toBe('ready')
      expect(areasState.value).toBe('ready')
      expect(contentOf(`${OID_H1}:src/app.ts`)).toEqual({ text: 'export const x = 1\n' })
    })
    await new Promise((resolve) => setTimeout(resolve, 25))
    const beforeReload = { ...counts }
    expect(beforeReload.compare).toBe(1)
    expect(beforeReload.blobs).toBeGreaterThanOrEqual(2)
    expect(beforeReload.trees).toBe(1)

    // Close and simulate a full page reload: brand-new WarmCache + brand-new client, holding GitHub's readPull.
    openPull.value = null
    await flushPromises()
    w1.close()

    const gate = held()
    pullHold = gate.promise
    pullTitle = 'Updated on GitHub'
    const w2 = openWarm(id, 'tok')
    client.value = makeClient(w2)
    openPull.value = { ...ref }

    // BEFORE GitHub answers, the full PR — header, files, areas, AND file text — is already hydrated from IndexedDB!
    await vi.waitFor(() => {
      expect(pull.value?.title).toBe('Initial title')
      expect(filesState.value).toBe('ready')
      expect(areasState.value).toBe('ready')
      expect(listedFiles.value.map((f) => f.path)).toEqual(['src/app.ts'])
      expect(contentOf(`${OID_H1}:src/app.ts`)).toEqual({ text: 'export const x = 1\n' })
    })

    // Now GitHub's background revalidation returns with the updated title.
    gate.open()
    await vi.waitFor(() => expect(pull.value?.title).toBe('Updated on GitHub'))
    await flushPromises()

    // Background revalidation refreshed pull metadata ONLY: 0 compare, 0 blob, 0 tree calls!
    expect(counts.pull).toBe(beforeReload.pull + 1)
    expect(counts.compare).toBe(beforeReload.compare)
    expect(counts.blobs).toBe(beforeReload.blobs)
    expect(counts.trees).toBe(beforeReload.trees)

    // Switching away and reopening in the same session restores synchronously in 0ms (no null flash) and still refreshes.
    const gate2 = held()
    pullHold = gate2.promise
    pullTitle = 'Third title'
    openPull.value = null
    await flushPromises()
    items.value.set('P42', {
      id: 'P42',
      kind: 'pr',
      repoId: 'R1',
      number: 42,
      title: 'Third title',
      url: '',
      state: 'open',
      notPlanned: false,
      author: null,
      assignees: [],
      labels: [],
      comments: 0,
      createdAt: '2026-11-20T10:00:00Z',
      updatedAt: '2026-11-25T10:10:00Z',
      review: 'optional',
      checks: null,
      merge: 'clean',
      diff: { additions: 5, deletions: 1 },
    } satisfies Item)
    triggerRef(items)
    openPull.value = { ...ref }
    // Immediately hydrated synchronously without waiting on gate2!
    await flushPromises()
    expect(pull.value?.title).toBe('Updated on GitHub')
    gate2.open()
    await vi.waitFor(() => expect(pull.value?.title).toBe('Third title'))
    await flushPromises()
    // Exactly ONE refresh read (catchUp didn't duplicate the open revalidation).
    expect(counts.pull).toBe(beforeReload.pull + 2)
    expect(runs.value).toBeNull()

    // Explicit manual refresh still works seamlessly.
    pullTitle = 'Manual refresh'
    await refreshPull(true)
    expect(pull.value?.title).toBe('Manual refresh')

    openPull.value = null
    w2.close()
    await deleteWarm(id)
  })
})

describe('Issue warm cache, comment-page preservation and deletion invalidation', () => {
  it('persists expanded comment pages across reloads and purges warm cache when deleted on GitHub', async () => {
    const id = wsId('issue-warm')
    const ref = { repo: 'acme/web', number: 7 }

    const request = vi
      .fn()
      .mockResolvedValueOnce({ data: { repository: { issue: rawIssueWithComment('v1', 'c1', 'cur1') } }, errors: [] })
      .mockResolvedValueOnce({
        data: {
          node: {
            comments: {
              totalCount: 2,
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [
                {
                  id: 'c2',
                  url: '',
                  createdAt: '2026-11-03T10:00:00Z',
                  lastEditedAt: null,
                  isMinimized: false,
                  minimizedReason: null,
                  authorAssociation: 'NONE',
                  bodyHTML: '<p>c2</p>',
                  author: null,
                },
              ],
            },
          },
        },
        errors: [],
      })
      .mockResolvedValueOnce({
        data: { repository: { issue: null } },
        errors: [{ type: 'NOT_FOUND', message: 'Gone' }],
      })

    const w1 = openWarm(id, 'tok')
    const gh1 = { request } as unknown as GitHub
    attachWarm(gh1, w1)

    let thread: Thread = await readIssue(gh1, ref, 't1')
    thread = await readMoreComments(gh1, thread)
    expect(thread.comments.map((c) => c.id)).toEqual(['c1', 'c2'])
    expect(peekIssueSync(gh1, ref)?.thread.comments.map((c) => c.id)).toEqual(['c1', 'c2'])
    await new Promise((resolve) => setTimeout(resolve, 20))
    w1.close()

    // Reload: peekIssue restores BOTH comment pages immediately from IndexedDB.
    const w2 = openWarm(id, 'tok')
    const gh2 = { request } as unknown as GitHub
    attachWarm(gh2, w2)
    const hydrated = await peekIssue(gh2, ref)
    expect(hydrated?.thread.comments.map((c) => c.id)).toEqual(['c1', 'c2'])

    // Background revalidation sees the issue was deleted -> throws IssueMissing AND purges warm cache.
    await expect(readIssue(gh2, ref, 't1', true)).rejects.toThrow(IssueMissing)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(await peekIssue(gh2, ref)).toBeNull()

    w2.close()
    await deleteWarm(id)
  })
})

describe('readChanges + readTexts + readListings cross-PR sharing in a stack', () => {
  it('shares base blobs and folder listings between adjacent stack layers', async () => {
    const id = wsId('stack-share')
    const request = vi.fn(async (query: string, variables: Record<string, string>) => {
      const exprs = Object.entries(variables)
        .filter(([k]) => k.startsWith('e'))
        .map(([, v]) => v)
      if (query.includes('... on Tree')) {
        return {
          data: {
            repository: Object.fromEntries(
              exprs.map((_, i) => [`f${i}`, { entries: [{ name: 'index.ts', type: 'blob' }] }]),
            ),
          },
          errors: [],
        }
      }
      return {
        data: {
          repository: Object.fromEntries(
            exprs.map((expr, i) => [
              `f${i}`,
              expr.endsWith('.gitattributes')
                ? null
                : {
                    oid: expr.startsWith(OID_H2) ? BLOB_2 : BLOB_1,
                    text: expr,
                    isBinary: false,
                    isTruncated: false,
                    byteSize: expr.length,
                  },
            ]),
          ),
        },
        errors: [],
      }
    })
    const rest = vi.fn(async (path: string) => ({
      merge_base_commit: { sha: path.includes(`${OID_BASE}...${OID_H1}`) ? OID_BASE : OID_H1 },
      files: [
        {
          filename: 'src/index.ts',
          status: 'modified',
          additions: 1,
          deletions: 1,
          sha: path.includes(OID_H2) ? BLOB_2 : BLOB_1,
        },
      ],
    }))

    const w = openWarm(id, 'tok')
    const gh = { request, rest } as unknown as GitHub
    attachWarm(gh, w)

    // Layer 1: OID_BASE -> OID_H1
    await readChanges(gh, {
      repo: 'acme/web',
      baseOid: OID_BASE,
      headOid: OID_H1,
      pull: { number: 1, changedFiles: 1 },
    })
    await readTexts(gh, 'acme/web', [`${OID_BASE}:src/index.ts`, `${OID_H1}:src/index.ts`])
    await readListings(gh, 'acme/web', [`${OID_H1}:src/`])

    // Layer 2 sits on top of Layer 1: OID_H1 -> OID_H2.
    // Its old side (OID_H1:src/index.ts) and OID_H1:src/ listing are ALREADY cached from Layer 1!
    const callsBefore = request.mock.calls.length
    const [oldSide, newSide] = await readTexts(gh, 'acme/web', [`${OID_H1}:src/index.ts`, `${OID_H2}:src/index.ts`])
    expect(oldSide.content).toEqual({ text: `${OID_H1}:src/index.ts` })
    expect(newSide.content).toEqual({ text: `${OID_H2}:src/index.ts` })
    // Only OID_H2:src/index.ts was queried in that batch!
    const lastVars = request.mock.calls[callsBefore][1]
    expect(
      Object.entries(lastVars)
        .filter(([k]) => k.startsWith('e'))
        .map(([, v]) => v),
    ).toEqual([`${OID_H2}:src/index.ts`])

    w.close()
    await deleteWarm(id)
  })
})

describe('Compare page warm branches and deleted branch invalidation', () => {
  it('fills default branch and pickers immediately from IndexedDB on reload, revalidates, and keeps warm list on transient error', async () => {
    const id = wsId('compare-branches')

    // Visit 1: loads branches and persists them to warm IndexedDB.
    const w1 = openWarm(id, 'tok')
    const req1 = vi.fn().mockResolvedValue(branchesAnswer(['main', 'feat']))
    const gh1 = {
      request: req1,
      restKept: vi.fn().mockResolvedValue([]),
      rest: vi.fn(),
      first() {
        return this
      },
    } as unknown as GitHub
    attachWarm(gh1, w1)
    client.value = gh1
    openCompare.value = { repo: 'acme/web', base: null, head: 'feat' }
    await vi.waitFor(() => {
      expect(branches.value).not.toBeNull()
      expect(branches.value !== 'failed' && branches.value?.list.map((b) => b.name)).toEqual(['main', 'feat'])
      expect(openCompare.value?.base).toBe('main')
    })
    await new Promise((resolve) => setTimeout(resolve, 25))
    openCompare.value = null
    client.value = null
    await flushPromises()
    w1.close()

    // Visit 2 (simulated reload): GitHub is held, yet defaultBranch fills openCompare.base IMMEDIATELY from IndexedDB!
    const gate = held()
    const w2 = openWarm(id, 'tok')
    const req2 = vi.fn(async () => {
      await gate.promise
      return branchesAnswer(['main', 'feat', 'hotfix'])
    })
    const gh2 = {
      request: req2,
      restKept: vi.fn().mockResolvedValue([]),
      rest: vi.fn(),
      first() {
        return this
      },
    } as unknown as GitHub
    attachWarm(gh2, w2)
    client.value = gh2
    openCompare.value = { repo: 'acme/web', base: null, head: 'feat' }
    await vi.waitFor(() => {
      expect(branches.value !== 'failed' && branches.value?.list.map((b) => b.name)).toEqual(['main', 'feat'])
      expect(openCompare.value?.base).toBe('main')
    })

    // GitHub answers with the newly pushed 'hotfix' branch -> seamlessly updated!
    gate.open()
    await vi.waitFor(() =>
      expect(branches.value !== 'failed' && branches.value?.list.map((b) => b.name)).toEqual([
        'main',
        'feat',
        'hotfix',
      ]),
    )

    // Visit 3: switching away and back when GitHub errors keeps the warm branch list visible instead of failing.
    openCompare.value = null
    await flushPromises()
    req2.mockRejectedValueOnce(new Error('offline'))
    openCompare.value = { repo: 'acme/web', base: 'main', head: 'feat' }
    await flushPromises()
    expect(branches.value !== 'failed' && branches.value?.list.map((b) => b.name)).toEqual(['main', 'feat', 'hotfix'])

    openCompare.value = null
    client.value = null
    w2.close()
    await deleteWarm(id)
  })

  it('hydrates a warm comparison on reload and purges it if the branch was deleted on GitHub', async () => {
    const id = wsId('compare-missing')

    // Visit 1: warm up the comparison snapshot.
    const w1 = openWarm(id, 'tok')
    client.value = makeCompareClient(w1)
    openCompare.value = { repo: 'acme/web', base: 'main', head: 'gone-branch' }
    await vi.waitFor(() => expect(comparison.value?.headOid).toBe(OID_H1))
    await new Promise((resolve) => setTimeout(resolve, 25))
    openCompare.value = null
    client.value = null
    await flushPromises()
    w1.close()

    // Visit 2: reload — hydrates warm comparison while GitHub is held, then GitHub says branch is deleted.
    const gate = held()
    const w2 = openWarm(id, 'tok')
    client.value = makeCompareClient(w2, { hold: gate.promise, missing: true })
    openCompare.value = { repo: 'acme/web', base: 'main', head: 'gone-branch' }
    await vi.waitFor(() => expect(comparison.value?.headOid).toBe(OID_H1))

    gate.open()
    await vi.waitFor(() => {
      expect(comparison.value).toBeNull()
      expect(missingBranch.value).toBe('gone-branch')
    })
    // Stale snapshot was purged from IndexedDB so a third reload won't flash the deleted branch.
    await new Promise((resolve) => setTimeout(resolve, 25))
    expect(await w2.get('view', 'pull:acme/web/compare/main...gone-branch')).toBeUndefined()

    openCompare.value = null
    client.value = null
    w2.close()
    await deleteWarm(id)
  })
})

describe('Own branches store persistence and startup coalescing', () => {
  it('hydrates persisted branches immediately on reload and defers live read until sync finishes', async () => {
    const id = wsId('own-branches')
    const now = Date.parse('2026-11-25T12:00:00Z')
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    repos.value = new Map([
      [
        'R1',
        {
          id: 'R1',
          name: 'web',
          fullName: 'acme/web',
          owner: 'acme',
          ownerAvatar: '',
          description: null,
          isPrivate: false,
          isArchived: false,
          language: null,
          pushedAt: '2026-11-25T10:00:00Z',
          openIssues: 0,
          openPrs: 0,
          issues: 0,
          prs: 0,
        } satisfies Repo,
      ],
    ])
    me.value = { login: 'ali', requested: new Set() }

    const restKept = vi.fn(async () => [
      {
        ref: 'refs/heads/my-wip',
        timestamp: '2026-11-25T11:00:00Z',
        activity_type: 'push',
        actor: { login: 'ali', avatar_url: '' },
      },
    ])
    const request = vi.fn(async () => ({
      data: {
        b0: {
          defaultBranchRef: { compare: { aheadBy: 2 } },
          ref: {
            associatedPullRequests: { totalCount: 0 },
            target: { oid: OID_H1, statusCheckRollup: null },
          },
        },
      },
      errors: [],
    }))

    // Session 1: reads and persists ownBranches.
    const w1 = openWarm(id, 'tok')
    const gh1 = {
      restKept,
      request,
      first() {
        return this
      },
    } as unknown as GitHub
    attachWarm(gh1, w1)
    status.value = { ...idleStatus(), phase: 'idle', reading: false, syncedAt: now }
    backgroundClient.value = gh1
    await vi.waitFor(() => expect(ownBranches.value.map((b) => b.branch)).toEqual(['my-wip']))
    await new Promise((resolve) => setTimeout(resolve, 25))
    backgroundClient.value = null
    await flushPromises()
    w1.close()

    // Session 2 (reload while Syncer is actively running phase 'changes'):
    // Hydrates 'my-wip' immediately from IndexedDB and does NOT start a redundant readOwnBranches yet.
    restKept.mockClear()
    request.mockClear()
    const w2 = openWarm(id, 'tok')
    const gh2 = {
      restKept,
      request,
      first() {
        return this
      },
    } as unknown as GitHub
    attachWarm(gh2, w2)
    status.value = { ...idleStatus(), phase: 'changes', reading: true, syncedAt: now }
    backgroundClient.value = gh2
    await vi.waitFor(() => expect(ownBranches.value.map((b) => b.branch)).toEqual(['my-wip']))
    await flushPromises()
    expect(restKept).not.toHaveBeenCalled()
    expect(request).not.toHaveBeenCalled()

    // Once Syncer finishes -> runs readOwnBranches exactly once.
    status.value = { ...idleStatus(), phase: 'idle', reading: false, syncedAt: now + 1000 }
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1))

    backgroundClient.value = null
    w2.close()
    await deleteWarm(id)
  })
})

describe('Stack store warm progress hydration', () => {
  it('hydrates other layers progress immediately on reload while refreshing GitHub ticks in the background', async () => {
    const id = wsId('stack-warm')
    const layer1Ref = { repo: 'acme/web', number: 1 }

    let layer2Viewed: 'UNVIEWED' | 'VIEWED' = 'UNVIEWED'
    let layer2Hold: Promise<void> | null = null

    const makeStackClient = (warm: ReturnType<typeof openWarm>) => {
      const request = vi.fn(async (query: string) => {
        if (query.includes('pullRequest(number: $number)')) {
          return {
            data: {
              repository: {
                pullRequest: {
                  id: 'P1',
                  url: 'https://github.com/acme/web/pull/1',
                  title: 'Layer 1',
                  number: 1,
                  state: 'OPEN',
                  isDraft: false,
                  createdAt: '2026-11-20T10:00:00Z',
                  lastEditedAt: null,
                  authorAssociation: 'MEMBER',
                  bodyHTML: '',
                  author: null,
                  mergedBy: null,
                  mergedAt: null,
                  updatedAt: '2026-11-25T10:00:00Z',
                  baseRefName: 'main',
                  headRefName: 'l1',
                  baseRefOid: OID_BASE,
                  headRefOid: OID_H1,
                  isCrossRepository: false,
                  headRepositoryOwner: { login: 'acme' },
                  additions: 1,
                  deletions: 0,
                  changedFiles: 1,
                  reviewDecision: null,
                  mergeable: 'MERGEABLE',
                  mergeStateStatus: 'CLEAN',
                  labels: { nodes: [] },
                  assignees: { nodes: [] },
                  reviewRequests: { nodes: [] },
                  latestOpinionatedReviews: { nodes: [] },
                  commits: { totalCount: 0, pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
                  files: {
                    pageInfo: { hasNextPage: false, endCursor: null },
                    nodes: [{ path: 'a.ts', viewerViewedState: 'UNVIEWED', changeType: 'MODIFIED' }],
                  },
                  timelineItems: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
                  reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
                  stack: {
                    number: 1,
                    size: 2,
                    baseRefName: 'main',
                    entries: {
                      nodes: [
                        {
                          position: 1,
                          pullRequest: {
                            id: 'P1',
                            number: 1,
                            title: 'Layer 1',
                            url: 'https://github.com/acme/web/pull/1',
                            state: 'OPEN',
                            isDraft: false,
                            reviewDecision: null,
                            mergeable: 'MERGEABLE',
                            statusCheckRollup: null,
                            additions: 1,
                            deletions: 0,
                            updatedAt: '2026-11-25T10:00:00Z',
                            baseRefName: 'main',
                            headRefName: 'l1',
                            baseRefOid: OID_BASE,
                            headRefOid: OID_H1,
                          },
                        },
                        {
                          position: 2,
                          pullRequest: {
                            id: 'P2',
                            number: 2,
                            title: 'Layer 2',
                            url: 'https://github.com/acme/web/pull/2',
                            state: 'OPEN',
                            isDraft: false,
                            reviewDecision: null,
                            mergeable: 'MERGEABLE',
                            statusCheckRollup: null,
                            additions: 1,
                            deletions: 0,
                            updatedAt: '2026-11-25T10:00:00Z',
                            baseRefName: 'l1',
                            headRefName: 'l2',
                            baseRefOid: OID_H1,
                            headRefOid: OID_H2,
                          },
                        },
                      ],
                    },
                  },
                },
              },
            },
            errors: [],
          }
        }
        if (query.includes('viewerViewedState') && query.includes('node(id: $id)')) {
          await layer2Hold
          return {
            data: {
              node: {
                headRefOid: OID_H2,
                files: {
                  pageInfo: { hasNextPage: false, endCursor: null },
                  nodes: [{ path: 'b.ts', viewerViewedState: layer2Viewed, changeType: 'MODIFIED' }],
                },
              },
            },
            errors: [],
          }
        }
        if (query.includes('... on Tree')) return { data: { repository: {} }, errors: [] }
        if (query.includes('... on Blob')) return { data: { repository: { f0: null } }, errors: [] }
        return { data: { node: { commits: { nodes: [] } } }, errors: [] }
      })
      const rest = vi.fn(async () => ({
        merge_base_commit: { sha: OID_BASE },
        files: [{ filename: 'a.ts', status: 'modified', additions: 1, deletions: 0, sha: BLOB_1 }],
      }))
      const gh = {
        request,
        query: async <T>(text: string) => (await request(text)).data as T,
        rest,
        first() {
          return this
        },
      } as unknown as GitHub
      attachWarm(gh, warm)
      return gh
    }

    // Visit 1: open Layer 1 with stack on screen -> reads and persists Layer 2's progress (0/1).
    const w1 = openWarm(id, 'tok')
    client.value = makeStackClient(w1)
    stackOnScreen.value = true
    openPull.value = layer1Ref
    await vi.waitFor(() => expect(progress.value.get(2)).toEqual({ n: 0, of: 1 }))
    await new Promise((resolve) => setTimeout(resolve, 25))
    openPull.value = null
    stackOnScreen.value = false
    client.value = null
    await flushPromises()
    w1.close()

    // Visit 2 (reload): Layer 2's GitHub tick changed to VIEWED, but readFileSummaries is held.
    // Progress immediately hydrates { n: 0, of: 1 } from IndexedDB instead of showing 'reading', then updates to { n: 1, of: 1 }.
    const gate = held()
    layer2Hold = gate.promise
    layer2Viewed = 'VIEWED'
    const w2 = openWarm(id, 'tok')
    client.value = makeStackClient(w2)
    stackOnScreen.value = true
    openPull.value = { ...layer1Ref }
    await vi.waitFor(() => expect(progress.value.get(2)).toEqual({ n: 0, of: 1 }))

    gate.open()
    await vi.waitFor(() => expect(progress.value.get(2)).toEqual({ n: 1, of: 1 }))

    openPull.value = null
    stackOnScreen.value = false
    client.value = null
    w2.close()
    await deleteWarm(id)
  })
})

describe('IssueView warm reopen and manual refresh', () => {
  it('renders a warm issue synchronously with zero skeleton and forces refresh on manualSyncTick', async () => {
    const id = wsId('issue-view')
    const ref = { repo: 'acme/web', number: 9 }
    let title = 'First title'
    let hold: Promise<void> | null = null
    const request = vi.fn(async () => {
      await hold
      return {
        data: {
          repository: {
            issue: {
              id: 'I9',
              url: 'https://github.com/acme/web/issues/9',
              title,
              state: 'OPEN',
              stateReason: null,
              createdAt: '2026-11-01T10:00:00Z',
              lastEditedAt: null,
              authorAssociation: 'NONE',
              bodyHTML: '<p>Body</p>',
              author: null,
              labels: { nodes: [] },
              assignees: { nodes: [] },
              comments: { totalCount: 0, pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
            },
          },
        },
        errors: [],
      }
    })

    const w = openWarm(id, 'tok')
    const gh = {
      request,
      first() {
        return this
      },
    } as unknown as GitHub
    attachWarm(gh, w)
    client.value = gh
    loaded.value = true
    repos.value = new Map([['R1', { id: 'R1', fullName: 'acme/web' } as Repo]])
    items.value = new Map([
      [
        'I9',
        {
          id: 'I9',
          kind: 'issue',
          repoId: 'R1',
          number: 9,
          title: 'First title',
          url: '',
          state: 'open',
          notPlanned: false,
          author: null,
          assignees: [],
          labels: [],
          comments: 0,
          createdAt: '2026-11-01T10:00:00Z',
          updatedAt: '2026-11-25T10:00:00Z',
          review: null,
          checks: null,
          merge: null,
          diff: null,
        } satisfies Item,
      ],
    ])
    openIssue.value = ref

    // First mount populates L1 + L2 cache.
    const first = mount(IssueView, { props: { issue: ref }, global: { plugins: [i18n] } })
    await vi.waitFor(() => expect(first.text()).toContain('First title'))
    expect(request).toHaveBeenCalledTimes(1)
    first.unmount()

    // Reopen while network is blocked: synchronously shows warm issue in 0ms with 0 extra API calls because version matches!
    const gate = held()
    hold = gate.promise
    const second = mount(IssueView, { props: { issue: ref }, global: { plugins: [i18n] } })
    await flushPromises()
    expect(second.text()).toContain('First title')
    expect(request).toHaveBeenCalledTimes(1)

    // Manual refresh (pressing `r` -> manualSyncTick++) forces a fresh read from GitHub and updates the title!
    title = 'Refreshed title'
    manualSyncTick.value++
    await flushPromises()
    expect(request).toHaveBeenCalledTimes(2)
    gate.open()
    await vi.waitFor(() => expect(second.text()).toContain('Refreshed title'))

    second.unmount()
    openIssue.value = null
    client.value = null
    w.close()
    await deleteWarm(id)
  })
})

describe('CheckRuns.vue instant warm hydration and manual refresh', () => {
  it('shows warm checks immediately on reload without skeleton and forces fresh read on manualSyncTick', async () => {
    const id = wsId('check-runs-vue')
    let conclusion = 'FAILURE'
    let hold: Promise<void> | null = null
    const request = vi.fn(async () => {
      await hold
      return {
        data: {
          node: {
            commits: {
              nodes: [
                {
                  commit: {
                    id: 'C1',
                    statusCheckRollup: {
                      contexts: {
                        totalCount: 1,
                        nodes: [{ kind: 'CheckRun', name: 'ci', status: 'COMPLETED', conclusion, detailsUrl: null }],
                      },
                    },
                  },
                },
              ],
            },
          },
        },
        errors: [],
      }
    })

    const item: Item = {
      id: 'P99',
      kind: 'pr',
      repoId: 'R1',
      number: 99,
      title: 'Checks PR',
      url: '',
      state: 'open',
      notPlanned: false,
      author: null,
      assignees: [],
      labels: [],
      comments: 0,
      createdAt: '2026-11-20T00:00:00Z',
      updatedAt: '2026-11-25T10:00:00Z',
      review: 'optional',
      checks: 'failure',
      merge: 'clean',
      diff: { additions: 1, deletions: 0 },
    }
    repos.value = new Map([['R1', { id: 'R1', fullName: 'acme/web' } as Repo]])

    let now = Date.parse('2026-11-25T12:00:00Z')
    vi.spyOn(Date, 'now').mockImplementation(() => now)

    // Session 1: populates checks in warm IndexedDB.
    const w1 = openWarm(id, 'tok')
    const gh1 = {
      request,
      first() {
        return this
      },
    } as unknown as GitHub
    attachWarm(gh1, w1)
    client.value = gh1
    const p1 = mount(CheckRuns, { props: { item }, global: { plugins: [i18n] } })
    await vi.waitFor(() => expect(p1.text()).toContain('ci'))
    expect(request).toHaveBeenCalledTimes(1)
    p1.unmount()

    // Remount 5s later on the same client: immediate watcher must NOT set forced = true -> 0 extra GraphQL calls!
    now += 5000
    const p1Again = mount(CheckRuns, { props: { item }, global: { plugins: [i18n] } })
    await flushPromises()
    expect(p1Again.text()).toContain('ci')
    expect(request).toHaveBeenCalledTimes(1)
    p1Again.unmount()

    await new Promise((resolve) => setTimeout(resolve, 20))
    w1.close()

    // Session 2 (reload 2 minutes later, past 60s fresh window, with GitHub held):
    // Hydrates warm checks immediately from IndexedDB (zero skeleton!) while revalidating in the background!
    now += 2 * 60_000
    const gate = held()
    hold = gate.promise
    conclusion = 'SUCCESS'
    const w2 = openWarm(id, 'tok')
    const gh2 = {
      request,
      first() {
        return this
      },
    } as unknown as GitHub
    attachWarm(gh2, w2)
    client.value = gh2
    const p2 = mount(CheckRuns, { props: { item }, global: { plugins: [i18n] } })
    await vi.waitFor(() => {
      expect(p2.text()).toContain('ci')
      expect(p2.find('[aria-busy="true"]').exists()).toBe(false)
    })
    gate.open()
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2))

    // Manual refresh (`r` -> manualSyncTick++) forces a fresh GitHub read even within 60s!
    manualSyncTick.value++
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(3))

    p2.unmount()
    client.value = null
    w2.close()
    await deleteWarm(id)
  })
})

describe('Own branches quiet-minute zero-GraphQL standing and syncing startup coalescing', () => {
  it('skips GraphQL standing() when /activity answers 304 and re-checks on PR change, activity 200, cadence, or force', async () => {
    const id = wsId('branches-quiet')
    let now = Date.parse('2026-11-25T12:00:00Z')
    vi.spyOn(Date, 'now').mockImplementation(() => now)

    const repo: Repo = {
      id: 'R1',
      name: 'web',
      fullName: 'acme/web',
      owner: 'acme',
      ownerAvatar: '',
      description: null,
      isPrivate: false,
      isArchived: false,
      language: null,
      pushedAt: '2026-11-25T10:00:00Z',
      openIssues: 0,
      openPrs: 0,
      issues: 0,
      prs: 0,
    }
    let activityEtag = '"act-1"'
    let repoActivityEtag = '"repo-act-1"'
    let graphqlCalls = 0
    let checkState: string | null = 'SUCCESS'
    let prCount = 0

    vi.stubGlobal(
      'fetch',
      vi.fn<typeof globalThis.fetch>(async (url, init) => {
        const path = (url as string).replace('https://api.github.com', '')
        if (path.startsWith('/repos/acme/web/activity')) {
          const inm = (init?.headers as Record<string, string> | undefined)?.['If-None-Match']
          const isActor = path.includes('actor=')
          const tag = isActor ? activityEtag : repoActivityEtag
          if (inm === tag) return new Response(null, { status: 304 })
          return json(
            [
              {
                ref: 'refs/heads/feat',
                timestamp: '2026-11-25T11:00:00Z',
                activity_type: 'push',
                actor: { login: 'ali', avatar_url: '' },
              },
            ],
            200,
            { etag: tag },
          )
        }
        graphqlCalls++
        return json({
          data: {
            b0: {
              defaultBranchRef: { compare: { aheadBy: 2 } },
              ref: {
                associatedPullRequests: { totalCount: prCount },
                target: { oid: OID_H1, statusCheckRollup: checkState ? { state: checkState } : null },
              },
            },
          },
        })
      }),
    )

    const w = openWarm(id, 'tok')
    const gh = createGitHub('tok', { warm: w })
    const opened = new Set<string>()

    // Tick 1 (with known map passed as stores/branches does): seeds both actor & repo activity ETags, 1 GraphQL call.
    const r1 = await readOwnBranches(gh, 'ali', [repo], now, opened, { known: new Map() })
    expect(r1.branches.map((b) => b.branch)).toEqual(['feat'])
    expect(graphqlCalls).toBe(1)

    // Tick 2 (1 min later, both actor & repo activity 304, settled checks): 0 GraphQL standing() calls!
    now += 60_000
    const r2 = await readOwnBranches(gh, 'ali', [repo], now, opened, { known: r1.checked })
    expect(r2.branches.map((b) => b.branch)).toEqual(['feat'])
    expect(graphqlCalls).toBe(1)

    // Tick 2b (collaborator pushes to shared branch: actor activity STILL 304, repo-wide 1-item feed 200!):
    // Immediately triggers standing()!
    repoActivityEtag = '"repo-act-2"'
    const rCollab = await readOwnBranches(gh, 'ali', [repo], now, opened, { known: r2.checked })
    expect(graphqlCalls).toBe(2)

    // Tick 2c (memo with item: null still triggers standing() when own.last advances after a new push):
    const nullMemo = new Map([['branch acme/web feat', { checkedAt: now, last: '2026-11-25T10:00:00Z', item: null }]])
    await readOwnBranches(gh, 'ali', [repo], now, opened, { known: nullMemo })
    expect(graphqlCalls).toBe(3)

    // Tick 3 (force manual refresh): immediately runs standing()!
    const r3 = await readOwnBranches(gh, 'ali', [repo], now, opened, { known: rCollab.checked, force: true })
    expect(graphqlCalls).toBe(4)

    // Tick 4 (a PR opened in R1 -> prChangedRepos includes R1): immediately runs standing() and hides the branch!
    prCount = 1
    const r4 = await readOwnBranches(gh, 'ali', [repo], now, opened, {
      known: r3.checked,
      prChangedRepos: new Set(['R1']),
    })
    expect(graphqlCalls).toBe(5)
    expect(r4.branches).toEqual([])
    expect(r4.opened).toEqual(['branch acme/web feat'])

    // Also verify `syncing.value = true` (even when phase === 'idle' & reading === false) closes startup lock gap,
    // while `phase === 'history'` does NOT block ownBranches behind 45s history slices!
    repos.value = new Map([['R1', repo]])
    me.value = { login: 'ali', requested: new Set() }
    status.value = { ...idleStatus(), phase: 'idle', reading: false, syncedAt: now }
    syncing.value = true
    const beforeGap = graphqlCalls
    prCount = 0
    checkState = 'SUCCESS'
    activityEtag = '"act-2"'
    backgroundClient.value = gh
    await flushPromises()
    expect(graphqlCalls).toBe(beforeGap)

    // Entering history backfill unblocks ownBranches immediately (even while syncing is still true)!
    status.value = { ...idleStatus(), phase: 'history', reading: false, syncedAt: now }
    await vi.waitFor(() => expect(graphqlCalls).toBe(beforeGap + 1))
    syncing.value = false
    await new Promise((resolve) => setTimeout(resolve, 25))
    backgroundClient.value = null
    await flushPromises()
    w.close()

    // Reload 1 (unchanged PRs, 304 /activity, settled memo): awaits IDB hydration and skips standing() (0 GraphQL)!
    now += 60_000
    const beforeQuietReload = graphqlCalls
    const wQuiet = openWarm(id, 'tok')
    const ghQuiet = createGitHub('tok', { warm: wQuiet })
    backgroundClient.value = ghQuiet
    await vi.waitFor(() => expect(ownBranches.value.map((b) => b.branch)).toEqual(['feat']))
    await flushPromises()
    expect(graphqlCalls).toBe(beforeQuietReload)
    backgroundClient.value = null
    await flushPromises()
    wQuiet.close()

    // Reload 2 after opening a PR on GitHub while /activity still returns 304 and memo is settled (<15m):
    // Persisted `openPrs` detects the new open PR in `items`, awaits IDB hydration, runs standing(), and hides `feat`!
    now += 60_000
    prCount = 1
    const beforeReload = graphqlCalls
    items.value = new Map([
      [
        'PR-NEW',
        {
          id: 'PR-NEW',
          kind: 'pr',
          repoId: 'R1',
          number: 5,
          title: 'Opened from feat',
          url: '',
          state: 'open',
          notPlanned: false,
          author: null,
          assignees: [],
          labels: [],
          comments: 0,
          createdAt: '2026-11-25T12:01:00Z',
          updatedAt: '2026-11-25T12:01:00Z',
          review: 'optional',
          checks: null,
          merge: 'clean',
          diff: { additions: 1, deletions: 0 },
        } satisfies Item,
      ],
    ])
    const wReload = openWarm(id, 'tok')
    const ghReload = createGitHub('tok', { warm: wReload })
    backgroundClient.value = ghReload
    await vi.waitFor(() => {
      expect(graphqlCalls).toBe(beforeReload + 1)
      expect(ownBranches.value).toEqual([])
    })

    backgroundClient.value = null
    wReload.close()
    await deleteWarm(id)
  })
})

describe('PR rapid same-tab stepping and evicted-changes parallel fallback', () => {
  it('skips redundant readPull on rapid same-tab reopen (<15s) and revalidates after visibilitychange or >15s', async () => {
    const id = wsId('pr-rapid-step')
    const ref = { repo: 'acme/web', number: 77 }
    let now = Date.parse('2026-11-25T12:00:00Z')
    vi.spyOn(Date, 'now').mockImplementation(() => now)

    let pullCalls = 0
    const makeClient = (warm: ReturnType<typeof openWarm>) => {
      const request = vi.fn(async (query: string) => {
        if (query.includes('pullRequest(number: $number)')) {
          pullCalls++
          return {
            data: {
              repository: {
                pullRequest: {
                  id: 'P77',
                  url: 'https://github.com/acme/web/pull/77',
                  title: 'Rapid PR',
                  number: 77,
                  state: 'OPEN',
                  isDraft: false,
                  createdAt: '2026-11-20T10:00:00Z',
                  lastEditedAt: null,
                  authorAssociation: 'MEMBER',
                  bodyHTML: '',
                  author: null,
                  mergedBy: null,
                  mergedAt: null,
                  updatedAt: '2026-11-25T10:00:00Z',
                  baseRefName: 'main',
                  headRefName: 'rapid',
                  baseRefOid: OID_BASE,
                  headRefOid: OID_H1,
                  isCrossRepository: false,
                  headRepositoryOwner: { login: 'acme' },
                  additions: 1,
                  deletions: 0,
                  changedFiles: 1,
                  reviewDecision: null,
                  mergeable: 'MERGEABLE',
                  mergeStateStatus: 'CLEAN',
                  labels: { nodes: [] },
                  assignees: { nodes: [] },
                  reviewRequests: { nodes: [] },
                  latestOpinionatedReviews: { nodes: [] },
                  commits: { totalCount: 0, pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
                  files: {
                    pageInfo: { hasNextPage: false, endCursor: null },
                    nodes: [{ path: 'a.ts', viewerViewedState: 'UNVIEWED', changeType: 'MODIFIED' }],
                  },
                  timelineItems: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
                  reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
                  stack: null,
                },
              },
            },
            errors: [],
          }
        }
        if (query.includes('... on Tree')) return { data: { repository: {} }, errors: [] }
        if (query.includes('... on Blob')) return { data: { repository: { f0: null } }, errors: [] }
        return { data: { node: { commits: { nodes: [] } } }, errors: [] }
      })
      const rest = vi.fn(async () => ({
        merge_base_commit: { sha: OID_BASE },
        files: [{ filename: 'a.ts', status: 'modified', additions: 1, deletions: 0, sha: BLOB_1 }],
      }))
      const gh = {
        request,
        query: async <T>(text: string) => (await request(text)).data as T,
        rest,
        first() {
          return this
        },
      } as unknown as GitHub
      attachWarm(gh, warm)
      return gh
    }

    const w = openWarm(id, 'tok')
    client.value = makeClient(w)
    openPull.value = ref
    await vi.waitFor(() => {
      expect(pull.value?.title).toBe('Rapid PR')
      expect(filesState.value).toBe('ready')
    })
    expect(pullCalls).toBe(1)

    // Bounce away and right back 3 seconds later in the same tab (no tab hide, no list news): 0ms & 0 API calls!
    now += 3000
    openPull.value = null
    await flushPromises()
    openPull.value = { ...ref }
    await flushPromises()
    expect(pull.value?.title).toBe('Rapid PR')
    expect(pullCalls).toBe(1)

    // Tab visibility changes (user visited GitHub in another tab and came back): MUST revalidate!
    now += 2000
    document.dispatchEvent(new Event('visibilitychange'))
    openPull.value = null
    await flushPromises()
    openPull.value = { ...ref }
    await vi.waitFor(() => expect(pullCalls).toBe(2))

    // Window focus/blur (dual-monitor / split-screen user clicked into GitHub and back): MUST revalidate!
    now += 2000
    globalThis.dispatchEvent(new Event('focus'))
    openPull.value = null
    await flushPromises()
    openPull.value = { ...ref }
    await vi.waitFor(() => expect(pullCalls).toBe(3))

    // Advance 20 seconds (> 15s fresh window): MUST revalidate!
    now += 20_000
    openPull.value = null
    await flushPromises()
    openPull.value = { ...ref }
    await vi.waitFor(() => expect(pullCalls).toBe(4))

    openPull.value = null
    client.value = null
    w.close()
    await deleteWarm(id)
  })

  it('starts fetching evicted diff changes immediately in parallel with readPull when reloading a warm snapshot', async () => {
    const id = wsId('pr-evicted-git')
    const ref = { repo: 'acme/web', number: 88 }
    let pullHold: Promise<void> | null = null
    let compareCalls = 0
    const makeEvictClient = (warm: ReturnType<typeof openWarm>) => {
      const request = vi.fn(async (query: string) => {
        if (query.includes('pullRequest(number: $number)')) {
          await pullHold
          return {
            data: {
              repository: {
                pullRequest: {
                  id: 'P88',
                  url: 'https://github.com/acme/web/pull/88',
                  title: 'Evicted diff PR',
                  number: 88,
                  state: 'OPEN',
                  isDraft: false,
                  createdAt: '2026-11-20T10:00:00Z',
                  lastEditedAt: null,
                  authorAssociation: 'MEMBER',
                  bodyHTML: '',
                  author: null,
                  mergedBy: null,
                  mergedAt: null,
                  updatedAt: '2026-11-25T10:00:00Z',
                  baseRefName: 'main',
                  headRefName: 'evict',
                  baseRefOid: OID_BASE,
                  headRefOid: OID_H1,
                  isCrossRepository: false,
                  headRepositoryOwner: { login: 'acme' },
                  additions: 1,
                  deletions: 0,
                  changedFiles: 1,
                  reviewDecision: null,
                  mergeable: 'MERGEABLE',
                  mergeStateStatus: 'CLEAN',
                  labels: { nodes: [] },
                  assignees: { nodes: [] },
                  reviewRequests: { nodes: [] },
                  latestOpinionatedReviews: { nodes: [] },
                  commits: { totalCount: 0, pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
                  files: {
                    pageInfo: { hasNextPage: false, endCursor: null },
                    nodes: [{ path: 'a.ts', viewerViewedState: 'UNVIEWED', changeType: 'MODIFIED' }],
                  },
                  timelineItems: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
                  reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
                  stack: null,
                },
              },
            },
            errors: [],
          }
        }
        if (query.includes('... on Tree')) return { data: { repository: {} }, errors: [] }
        if (query.includes('... on Blob')) return { data: { repository: { f0: null } }, errors: [] }
        return { data: { node: { commits: { nodes: [] } } }, errors: [] }
      })
      const rest = vi.fn(async () => {
        compareCalls++
        return {
          merge_base_commit: { sha: OID_BASE },
          files: [{ filename: 'a.ts', status: 'modified', additions: 1, deletions: 0, sha: BLOB_1 }],
        }
      })
      const gh = {
        request,
        query: async <T>(text: string) => (await request(text)).data as T,
        rest,
        first() {
          return this
        },
      } as unknown as GitHub
      attachWarm(gh, warm)
      return gh
    }

    // Visit 1 populates both `view` snapshot and `git` changes, then evicts only the `git` range entry.
    const w1 = openWarm(id, 'tok')
    client.value = makeEvictClient(w1)
    openPull.value = ref
    await vi.waitFor(() => expect(filesState.value).toBe('ready'))
    await new Promise((resolve) => setTimeout(resolve, 25))
    await w1.remove('git', `range:acme/web:${OID_BASE}...${OID_H1}`)
    openPull.value = null
    client.value = null
    await flushPromises()
    w1.close()

    // Visit 2 (reload): readPull is HELD, yet hydrateFromWarm kicks off `/compare` immediately in parallel!
    const gate = held()
    pullHold = gate.promise
    compareCalls = 0
    const w2 = openWarm(id, 'tok')
    client.value = makeEvictClient(w2)
    openPull.value = { ...ref }
    await vi.waitFor(() => {
      expect(pull.value?.title).toBe('Evicted diff PR')
      expect(compareCalls).toBe(1)
      expect(filesState.value).toBe('ready')
    })

    gate.open()
    await flushPromises()
    // readPull returning with unchanged heads does not duplicate `/compare`!
    expect(compareCalls).toBe(1)

    openPull.value = null
    client.value = null
    w2.close()
    await deleteWarm(id)
  })
})

describe('Round-3 review hardening regressions', () => {
  it('flags refreshFailed on transient error, purges warm PR on FORBIDDEN, clears stale check runs on head change, and expires signed Markdown + releases media on leave', async () => {
    const id = wsId('pr-hardening')
    const ref = { repo: 'acme/web', number: 66 }
    let headOid = OID_H1
    let checkState = 'FAILURE'
    let mode: 'ok' | 'transient' | 'forbidden' = 'ok'
    let runsHold: Promise<void> | null = null
    let rawCalls = 0
    let markdownCalls = 0

    const makeClient = (warm: ReturnType<typeof openWarm>) => {
      const request = vi.fn(async (query: string) => {
        if (query.includes('pullRequest(number: $number)')) {
          if (mode === 'transient') throw new Error('network down')
          if (mode === 'forbidden')
            return {
              data: { repository: { pullRequest: null } },
              errors: [{ type: 'FORBIDDEN', message: 'SAML required' }],
            }
          return {
            data: {
              repository: {
                pullRequest: {
                  id: 'P66',
                  url: 'https://github.com/acme/web/pull/66',
                  title: 'Hardened PR',
                  number: 66,
                  state: 'OPEN',
                  isDraft: false,
                  createdAt: '2026-11-20T10:00:00Z',
                  lastEditedAt: null,
                  authorAssociation: 'MEMBER',
                  bodyHTML: '',
                  author: null,
                  mergedBy: null,
                  mergedAt: null,
                  updatedAt: '2026-11-25T10:00:00Z',
                  baseRefName: 'main',
                  headRefName: 'harden',
                  baseRefOid: OID_BASE,
                  headRefOid: headOid,
                  isCrossRepository: false,
                  headRepositoryOwner: { login: 'acme' },
                  additions: 1,
                  deletions: 0,
                  changedFiles: 1,
                  reviewDecision: null,
                  mergeable: 'MERGEABLE',
                  mergeStateStatus: 'CLEAN',
                  labels: { nodes: [] },
                  assignees: { nodes: [] },
                  reviewRequests: { nodes: [] },
                  latestOpinionatedReviews: { nodes: [] },
                  commits: {
                    totalCount: 1,
                    pageInfo: { hasNextPage: false, endCursor: null },
                    nodes: [
                      {
                        commit: {
                          oid: headOid,
                          messageHeadline: 'Commit',
                          messageBody: '',
                          committedDate: '2026-11-25T10:00:00Z',
                          url: '',
                          author: { name: 'Ali', user: null },
                          parents: { totalCount: 1, nodes: [{ oid: OID_BASE }] },
                          statusCheckRollup: { state: checkState },
                        },
                      },
                    ],
                  },
                  files: {
                    pageInfo: { hasNextPage: false, endCursor: null },
                    nodes: [{ path: 'README.md', viewerViewedState: 'UNVIEWED', changeType: 'MODIFIED' }],
                  },
                  timelineItems: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
                  reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
                  stack: null,
                },
              },
            },
            errors: [],
          }
        }
        if (query.includes('statusCheckRollup')) {
          await runsHold
          return {
            data: {
              node: {
                commits: {
                  nodes: [
                    {
                      commit: {
                        id: headOid,
                        statusCheckRollup: {
                          contexts: {
                            totalCount: 1,
                            nodes: [
                              {
                                kind: 'CheckRun',
                                name: 'ci',
                                status: 'COMPLETED',
                                conclusion: checkState,
                                detailsUrl: null,
                              },
                            ],
                          },
                        },
                      },
                    },
                  ],
                },
              },
            },
            errors: [],
          }
        }
        if (query.includes('... on Tree')) return { data: { repository: {} }, errors: [] }
        if (query.includes('... on Blob')) {
          return {
            data: {
              repository: {
                f0: { oid: BLOB_1, text: '# Signed doc', isBinary: false, isTruncated: false, byteSize: 12 },
              },
            },
            errors: [],
          }
        }
        return { data: {}, errors: [] }
      })
      const gh = {
        request,
        query: async <T>(text: string) => (await request(text)).data as T,
        rest: vi.fn(async () => ({
          merge_base_commit: { sha: OID_BASE },
          files: [{ filename: 'README.md', status: 'modified', additions: 1, deletions: 0, sha: BLOB_1 }],
        })),
        raw: vi.fn(async () => {
          rawCalls++
          // >2 MiB image so it is NOT persisted in warm IDB, verifying `bytes.clear()` releases it on leave!
          return new Blob([new Uint8Array(2 * 1024 * 1024 + 10)], { type: 'image/png' })
        }),
        markdown: vi.fn(async () => {
          markdownCalls++
          return `<img src="https://private-user-images.githubusercontent.com/1/a.png?jwt=tok${markdownCalls}">`
        }),
        first() {
          return this
        },
      } as unknown as GitHub
      attachWarm(gh, warm)
      return gh
    }

    const w = openWarm(id, 'tok')
    client.value = makeClient(w)
    openPull.value = ref
    await vi.waitFor(() => {
      expect(pull.value?.title).toBe('Hardened PR')
      expect(runs.value?.runs[0].state).toBe('failure')
      expect(contentOf(`${OID_H1}:README.md`)).toEqual({ text: '# Signed doc' })
    })

    // Draw signed Markdown + load >2 MiB image.
    const drawn1 = await drawnOf(`${OID_H1}:README.md`)
    expect(drawn1.html).toContain('jwt=tok1')
    await bytesAt(OID_H1, 'huge.png', 'image/png')
    expect(rawCalls).toBe(1)

    // Leave and reopen: signed Markdown drawing is dropped so fresh JWT renders, AND large image Blob was released!
    openPull.value = null
    await flushPromises()
    openPull.value = { ...ref }
    await flushPromises()
    const drawn2 = await drawnOf(`${OID_H1}:README.md`)
    expect(drawn2.html).toContain('jwt=tok2')
    await bytesAt(OID_H1, 'huge.png', 'image/png')
    expect(rawCalls).toBe(2)

    // Transient error keeps warm PR visible and surfaces refreshFailed; Retry clears it.
    mode = 'transient'
    await refreshPull(true)
    expect(pull.value?.title).toBe('Hardened PR')
    expect(refreshFailed.value).toBe(true)

    // Head moves to OID_H2 while checkRuns is held: old head's runs MUST clear to null immediately!
    mode = 'ok'
    headOid = OID_H2
    checkState = 'SUCCESS'
    const gate = held()
    runsHold = gate.promise
    await refreshPull(true)
    expect(refreshFailed.value).toBe(false)
    expect(pull.value?.headOid).toBe(OID_H2)
    expect(runs.value).toBeNull()
    gate.open()
    await vi.waitFor(() => expect(runs.value?.runs[0].state).toBe('success'))

    // Definitive FORBIDDEN error purges warm session + IDB snapshot and exposes problem!
    mode = 'forbidden'
    await refreshPull(true)
    expect(pull.value).toBeNull()
    expect(problem.value).toContain('SAML')
    expect(refreshFailed.value).toBe(false)
    await new Promise((resolve) => setTimeout(resolve, 25))
    expect(await w.get('view', 'pull:acme/web#66')).toBeUndefined()

    openPull.value = null
    client.value = null
    w.close()
    await deleteWarm(id)
  })

  it('corrects provisional cached compare defaultBranch when live branches report a different defaultBranch', async () => {
    const id = wsId('compare-provisional')
    let defaultBranch = 'master'
    let hold: Promise<void> | null = null
    const makeBranches = () => ({
      data: {
        repository: {
          defaultBranchRef: { name: defaultBranch },
          refs: {
            totalCount: 2,
            nodes: [
              {
                name: defaultBranch,
                target: { committedDate: '2026-11-25T10:00:00Z', author: { name: 'A', avatarUrl: '', user: null } },
              },
              {
                name: 'feat',
                target: { committedDate: '2026-11-25T11:00:00Z', author: { name: 'A', avatarUrl: '', user: null } },
              },
            ],
          },
        },
      },
      errors: [],
    })

    // Visit 1 caches defaultBranch = 'master'.
    const w1 = openWarm(id, 'tok')
    const gh1 = {
      request: vi.fn(async () => makeBranches()),
      restKept: vi.fn().mockResolvedValue([]),
      rest: vi.fn(),
      first() {
        return this
      },
    } as unknown as GitHub
    attachWarm(gh1, w1)
    client.value = gh1
    openCompare.value = { repo: 'acme/web', base: null, head: 'feat' }
    await vi.waitFor(() => expect(openCompare.value?.base).toBe('master'))
    await new Promise((resolve) => setTimeout(resolve, 25))
    openCompare.value = null
    client.value = null
    await flushPromises()
    w1.close()

    // Visit 2 (reload): GitHub renamed default branch to 'main'.
    // Cached 'master' fills provisionally immediately, then live answer switches openCompare.base to 'main'!
    defaultBranch = 'main'
    const gate = held()
    hold = gate.promise
    const w2 = openWarm(id, 'tok')
    const gh2 = {
      request: vi.fn(async () => {
        await hold
        return makeBranches()
      }),
      restKept: vi.fn().mockResolvedValue([]),
      rest: vi.fn(),
      first() {
        return this
      },
    } as unknown as GitHub
    attachWarm(gh2, w2)
    client.value = gh2
    openCompare.value = { repo: 'acme/web', base: null, head: 'feat' }
    await vi.waitFor(() => expect(openCompare.value?.base).toBe('master'))
    gate.open()
    await vi.waitFor(() => expect(openCompare.value?.base).toBe('main'))

    openCompare.value = null
    client.value = null
    w2.close()
    await deleteWarm(id)
  })

  it('prevents an older readMoreComments() from overwriting a newer V2 issue in warm cache', async () => {
    const id = wsId('issue-more-race')
    const ref = { repo: 'acme/web', number: 7 }
    const moreGate = held()
    const request = vi.fn(async (query: string) => {
      if (query.includes('comments(first: 100, after:')) {
        await moreGate.promise
        return {
          data: {
            node: {
              comments: {
                totalCount: 2,
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: [
                  {
                    id: 'c2',
                    url: '',
                    createdAt: '2026-11-03T10:00:00Z',
                    lastEditedAt: null,
                    isMinimized: false,
                    minimizedReason: null,
                    authorAssociation: 'NONE',
                    bodyHTML: '<p>c2</p>',
                    author: null,
                  },
                ],
              },
            },
          },
          errors: [],
        }
      }
      const isSecond = request.mock.calls.filter(([q]) => q.includes('issue(number:')).length > 1
      return {
        data: {
          repository: {
            issue: rawIssueWithComment(isSecond ? 'v2-fresh' : 'v1-old', 'c1', 'cur1'),
          },
        },
        errors: [],
      }
    })

    const w = openWarm(id, 'tok')
    const gh = { request } as unknown as GitHub
    attachWarm(gh, w)

    const v1 = await readIssue(gh, ref, 'v1')
    // Start loading page 2 for v1 (held), while a fresh readIssue(v2) completes!
    const morePromise = readMoreComments(gh, v1)
    const v2 = await readIssue(gh, ref, 'v2', true)
    expect(v2.title).toBe('v2-fresh')
    moreGate.open()
    await morePromise

    // Warm cache MUST still hold v2-fresh (NOT overwritten by stale v1 + page 2)!
    expect(peekIssueSync(gh, ref)?.thread.title).toBe('v2-fresh')
    expect(await peekIssue(gh, ref)).toMatchObject({ thread: { title: 'v2-fresh' } })

    w.close()
    await deleteWarm(id)
  })

  it('does not fall through to a cold readPull when navigating away during warm IDB hydration', async () => {
    const id = wsId('hydrate-cancel')
    const ref = { repo: 'acme/web', number: 123 }
    const w = openWarm(id, 'tok')
    await w.set('view', 'pull:acme/web#123', {
      subject: {
        id: 'P123',
        ref,
        url: '',
        title: 'Cached',
        state: 'open',
        post: { id: 'P123', url: '', author: null, association: 'NONE', createdAt: '', editedAt: null, html: '' },
        mergedBy: null,
        mergedAt: null,
        updatedAt: '2026-11-25T10:00:00Z',
        base: 'main',
        head: 'feat',
        headOwner: 'acme',
        cross: false,
        baseOid: OID_BASE,
        headOid: OID_H1,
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
        commitCount: 0,
        files: [],
        entries: [],
        threads: [],
        cut: false,
        stack: null,
      },
      runs: null,
      savedAt: Date.now(),
    })

    // Hold warm.getMany (called inside hydrateFromWarm -> cachedChanges) while user navigates away.
    const gate = held()
    const origGetMany = w.getMany.bind(w)
    const wrappedWarm = {
      ...w,
      getMany: async <T>(kind: 'http' | 'git' | 'view', names: readonly string[]) => {
        await gate.promise
        return origGetMany<T>(kind, names)
      },
    }
    const request = vi.fn()
    const gh = {
      request,
      query: vi.fn(),
      rest: vi.fn(),
      first() {
        return this
      },
    } as unknown as GitHub
    attachWarm(gh, wrappedWarm)
    client.value = gh

    openPull.value = ref
    await flushPromises()
    // User navigates away while hydrateFromWarm is awaiting IDB.
    openPull.value = null
    gate.open()
    await flushPromises()
    await new Promise((resolve) => setTimeout(resolve, 20))

    // Must NOT fall through to cold readPull after hydrateFromWarm returned false!
    expect(request).not.toHaveBeenCalled()

    client.value = null
    w.close()
    await deleteWarm(id)
  })

  it('keeps open PR visible with refreshFailed on transient GraphQL query error, purges NotFoundError even after navigation, and stops readRuns resurrection after reset', async () => {
    const id = wsId('pr-transient-vs-definitive')
    const ref = { repo: 'acme/web', number: 42 }
    const w = openWarm(id, 'tok')
    const prRaw = {
      id: 'P42',
      url: 'https://github.com/acme/web/pull/42',
      title: 'Important PR',
      number: 42,
      state: 'OPEN',
      isDraft: false,
      author: null,
      authorAssociation: 'MEMBER',
      createdAt: '2026-11-20T00:00:00Z',
      lastEditedAt: null,
      bodyHTML: '',
      mergedBy: null,
      mergedAt: null,
      updatedAt: '2026-11-25T10:00:00Z',
      baseRefName: 'main',
      headRefName: 'feat',
      baseRefOid: OID_BASE,
      headRefOid: OID_H1,
      headRepositoryOwner: { login: 'acme' },
      isCrossRepository: false,
      additions: 1,
      deletions: 0,
      changedFiles: 1,
      reviewDecision: null,
      mergeable: 'MERGEABLE',
      mergeStateStatus: 'CLEAN',
      labels: { nodes: [] },
      assignees: { nodes: [] },
      reviewRequests: { nodes: [] },
      latestOpinionatedReviews: { nodes: [] },
      headCommit: { nodes: [{ commit: { oid: OID_H1, statusCheckRollup: { state: 'SUCCESS' } } }] },
      commits: {
        totalCount: 1,
        pageInfo: { hasNextPage: false, endCursor: null },
        nodes: [
          {
            commit: {
              oid: OID_H1,
              abbreviatedOid: OID_H1.slice(0, 7),
              messageHeadline: 'c1',
              messageBody: '',
              committedDate: '2026-11-25T09:00:00Z',
              author: { name: 'Ali', avatarUrl: '', user: { login: 'ali' } },
              statusCheckRollup: { state: 'SUCCESS' },
              parents: { nodes: [{ oid: OID_BASE }] },
            },
          },
        ],
      },
      files: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
      timelineItems: { totalCount: 0, pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
      reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
      stack: null,
    }
    let mode: 'ok' | 'transient-query' | 'not-found-held' | 'reset-held' = 'ok'
    let resetEntered = false
    const navGate = held()
    const resetGate = held()
    const request = vi.fn(async (query: string) => {
      if (query.includes('statusCheckRollup { contexts')) {
        return {
          data: {
            node: {
              commits: {
                nodes: [
                  {
                    commit: {
                      id: 'C1',
                      oid: OID_H1,
                      statusCheckRollup: {
                        contexts: {
                          totalCount: 1,
                          nodes: [
                            {
                              kind: 'CheckRun',
                              name: 'ci',
                              status: 'COMPLETED',
                              conclusion: 'SUCCESS',
                              detailsUrl: null,
                            },
                          ],
                        },
                      },
                    },
                  },
                ],
              },
            },
          },
          errors: [],
        }
      }
      if (mode === 'transient-query') throw new GitHubError('Something went wrong while executing your query', 'query')
      if (mode === 'not-found-held') {
        await navGate.promise
        throw new NotFoundError('Could not resolve to a PullRequest')
      }
      if (mode === 'reset-held') {
        resetEntered = true
        await resetGate.promise
        return { data: { repository: { pullRequest: prRaw } }, errors: [] }
      }
      return { data: { repository: { pullRequest: prRaw } }, errors: [] }
    })
    const gh = {
      request,
      query: vi.fn().mockResolvedValue({ repository: {} }),
      rest: vi.fn().mockResolvedValue({ merge_base_commit: { sha: OID_BASE }, files: [] }),
      first() {
        return this
      },
    } as unknown as GitHub
    attachWarm(gh, w)
    client.value = gh

    openPull.value = ref
    await vi.waitFor(() => expect(pull.value?.title).toBe('Important PR'))
    await vi.waitFor(() => expect(runs.value?.runs).toHaveLength(1))

    // Transient GraphQL `{ data: null }` query error keeps open PR visible and sets refreshFailed (NOT purged).
    mode = 'transient-query'
    await refreshPull(true)
    expect(pull.value?.title).toBe('Important PR')
    expect(problem.value).toBeNull()
    expect(refreshFailed.value).toBe(true)
    expect(await w.get('view', 'pull:acme/web#42')).toBeDefined()

    // Definitive NotFoundError purges warm snapshot even if the user navigated away mid-refresh!
    mode = 'not-found-held'
    const inflightNotFound = refreshPull(true)
    openPull.value = null
    navGate.open()
    await inflightNotFound
    expect(await w.get('view', 'pull:acme/web#42')).toBeUndefined()

    // Cross-tab reset during cold PR load must NOT let dependent readRuns() resurrect the snapshot!
    mode = 'reset-held'
    openPull.value = { repo: 'acme/web', number: 43 }
    await vi.waitFor(() => expect(resetEntered).toBe(true))
    await deleteWarm(id)
    resetGate.open()
    await flushPromises()
    await new Promise((resolve) => setTimeout(resolve, 25))
    expect(await w.get('view', 'pull:acme/web#43')).toBeUndefined()

    openPull.value = null
    client.value = null
    w.close()
    await deleteWarm(id)
  })

  it('stamps tokenHash on partial first sync so a rotated token never sees private items', async () => {
    const id = wsId('partial-token-isolation')
    const wsA: Workspace = {
      id,
      name: 'org',
      token: 'token-A-secret',
      sources: [{ kind: 'org', name: 'acme' }],
      views: [],
      pinned: [],
    }
    const wsB: Workspace = { ...wsA, token: 'token-B-limited' }
    const ghA = {
      query: vi.fn(async (q: string) => {
        if (q === ORG_REPOS) {
          return {
            organization: {
              repositories: {
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: [
                  {
                    id: 'Rpriv',
                    name: 'secret',
                    nameWithOwner: 'acme/secret',
                    description: null,
                    isPrivate: true,
                    isArchived: false,
                    pushedAt: '2026-11-25T10:00:00Z',
                    owner: { login: 'acme', avatarUrl: '' },
                    primaryLanguage: null,
                    openIssues: { totalCount: 1 },
                    openPrs: { totalCount: 0 },
                    allIssues: { totalCount: 1 },
                    allPrs: { totalCount: 0 },
                  } satisfies RawRepo,
                ],
              },
            },
          }
        }
        if (q === REVIEW_REQUESTED) throw new GitHubError('network', 'network')
        if (q.includes('issues(first:')) {
          return {
            repository: {
              issues: {
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: [
                  {
                    kind: 'Issue',
                    id: 'I_PRIV',
                    number: 1,
                    title: 'Top secret issue',
                    url: 'https://github.com/acme/secret/issues/1',
                    state: 'OPEN',
                    createdAt: '2026-11-25T09:00:00Z',
                    updatedAt: '2026-11-25T09:00:00Z',
                    author: null,
                    assignees: { nodes: [] },
                    labels: { nodes: [] },
                    comments: { totalCount: 0 },
                    repository: { id: 'Rpriv' },
                  } satisfies RawItem,
                ],
              },
            },
          }
        }
        return { search: { issueCount: 0, pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] } }
      }),
      request: vi.fn(),
      probe: vi.fn().mockResolvedValue('new'),
      rate: () => null,
    } as unknown as GitHub

    const storeA: SyncStore = {
      repos: new Map(),
      items: new Map(),
      me: { login: null, requested: new Set() },
      changed: () => {},
    }
    const syncerA = await Syncer.open(wsA, ghA, storeA, idleStatus())
    await syncerA.start()
    expect(storeA.items.has('I_PRIV')).toBe(true)
    syncerA.stop()

    // Control: reopening with Token A publishes I_PRIV on the first hydrated change event.
    let firstPublishA: boolean | null = null
    const storeA2: SyncStore = {
      repos: new Map(),
      items: new Map(),
      me: { login: null, requested: new Set() },
      changed: () => {
        if (firstPublishA === null) firstPublishA = storeA2.items.has('I_PRIV')
      },
    }
    const emptyGh = {
      query: vi.fn(async (q: string) => {
        if (q === ORG_REPOS)
          return { organization: { repositories: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] } } }
        if (q === REVIEW_REQUESTED)
          return { viewer: { login: 'bob' }, search: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] } }
        return { search: { issueCount: 0, pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] } }
      }),
      request: vi.fn(),
      probe: vi.fn().mockResolvedValue('same'),
      rate: () => null,
    } as unknown as GitHub
    const syncerA2 = await Syncer.open(wsA, emptyGh, storeA2, idleStatus())
    await syncerA2.start()
    expect(firstPublishA).toBe(true)
    syncerA2.stop()

    // Token B opens and starts the workspace: first published snapshot AND final store must NEVER expose I_PRIV!
    let sawPrivForB = false
    const storeB: SyncStore = {
      repos: new Map(),
      items: new Map(),
      me: { login: null, requested: new Set() },
      changed: () => {
        if (storeB.items.has('I_PRIV')) sawPrivForB = true
      },
    }
    const syncerB = await Syncer.open(wsB, emptyGh, storeB, idleStatus())
    await syncerB.start()
    expect(sawPrivForB).toBe(false)
    expect(storeB.items.has('I_PRIV')).toBe(false)
    syncerB.stop()
    await deleteCache(id)
  })

  it('clears mounted IssueView on client token change, purges auth failures, and shows warning banner on transient errors', async () => {
    const id = wsId('issue-view-auth-banner')
    const ref = { repo: 'acme/web', number: 19 }
    const wA = openWarm(id, 'tok-a')
    let mode: 'ok' | 'network' | 'forbidden' = 'ok'
    const ghA = {
      request: vi.fn(async () => {
        if (mode === 'network') throw new GitHubError('network', 'network')
        if (mode === 'forbidden')
          return { data: { repository: { issue: null } }, errors: [{ type: 'FORBIDDEN', message: 'Denied' }] }
        return { data: { repository: { issue: rawIssueWithComment('Private Issue 19', 'c1', null) } }, errors: [] }
      }),
    } as unknown as GitHub
    attachWarm(ghA, wA)
    client.value = ghA
    loaded.value = true
    openIssue.value = ref

    const wrapper = mount(IssueView, { props: { issue: ref }, global: { plugins: [i18n] } })
    const wB = openWarm(id, 'tok-b')
    try {
      await vi.waitFor(() => expect(wrapper.text()).toContain('Private Issue 19'))

      // Transient error on refresh keeps content visible AND shows the status warning bar.
      mode = 'network'
      manualSyncTick.value++
      await vi.waitFor(() => expect(wrapper.find('[role="status"]').exists()).toBe(true))
      expect(wrapper.text()).toContain('Private Issue 19')

      // Token change (new client) clears Token A's private thread immediately and shows failure on FORBIDDEN.
      const ghB = {
        request: vi.fn().mockResolvedValue({
          data: { repository: { issue: null } },
          errors: [{ type: 'FORBIDDEN', message: 'Denied' }],
        }),
      } as unknown as GitHub
      attachWarm(ghB, wB)
      client.value = ghB
      await vi.waitFor(() => expect(wrapper.text()).not.toContain('Private Issue 19'))
      expect(wrapper.text()).toContain("Couldn't load this issue")

      // Switching back to ghA when access has been revoked (FORBIDDEN) purges ghA's warm cache and shows failure.
      mode = 'forbidden'
      client.value = ghA
      await vi.waitFor(async () => expect(await wA.get('view', 'issue:acme/web#19')).toBeUndefined())
      expect(wrapper.text()).not.toContain('Private Issue 19')
      expect(wrapper.text()).toContain("Couldn't load this issue")
    } finally {
      wrapper.unmount()
      openIssue.value = null
      client.value = null
      wA.close()
      wB.close()
      await deleteWarm(id)
    }
  })

  it('updates provisional cached defaultBranch in repo Compare picker (head: null) when live defaultBranch differs', async () => {
    const id = wsId('compare-picker-provisional')
    const w = openWarm(id, 'tok')
    await w.set('view', 'branches:acme/web', {
      repo: 'acme/web',
      defaultBranch: 'master',
      list: [{ name: 'master', at: '2026-11-20T00:00:00Z', author: { login: 'ali', name: 'Ali', avatarUrl: '' } }],
      complete: true,
    })
    const gate = held()
    const gh = {
      request: vi.fn(async () => {
        await gate.promise
        return {
          data: {
            repository: {
              defaultBranchRef: { name: 'main' },
              refs: {
                totalCount: 1,
                nodes: [
                  {
                    name: 'main',
                    target: {
                      committedDate: '2026-11-25T00:00:00Z',
                      author: { name: 'Ali', avatarUrl: '', user: { login: 'ali' } },
                    },
                  },
                ],
              },
            },
          },
          errors: [],
        }
      }),
      restKept: vi.fn().mockResolvedValue([]),
      rest: vi.fn(),
      first() {
        return this
      },
    } as unknown as GitHub
    attachWarm(gh, w)
    client.value = gh

    // Opened from RepoRow with base: null, head: null -> fills cached 'master', then corrects to live 'main'.
    openCompare.value = { repo: 'acme/web', base: null, head: null }
    await vi.waitFor(() => expect(openCompare.value?.base).toBe('master'))
    gate.open()
    await vi.waitFor(() => expect(openCompare.value?.base).toBe('main'))

    openCompare.value = null
    client.value = null
    w.close()
    await deleteWarm(id)
  })

  it('retries standing() on the next sync after a failed branch read so a collaborator push is never lost for 14 min', async () => {
    const id = wsId('branches-failed-standing-retry')
    const w = openWarm(id, 'tok')
    const nowIso = new Date().toISOString()
    let repoEtag = '"r1"'
    let headOid = OID_H1
    let failStanding = false
    let standingCalls = 0
    const fetchMock = vi.fn<typeof globalThis.fetch>(async (url, init) => {
      const u = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url
      if (u.endsWith('/graphql')) {
        standingCalls++
        if (failStanding) return new Response('Server error', { status: 502 })
        return new Response(
          JSON.stringify({
            data: {
              b0: {
                defaultBranchRef: { compare: { aheadBy: 1 } },
                ref: {
                  associatedPullRequests: { totalCount: 0 },
                  target: { oid: headOid, statusCheckRollup: { state: 'SUCCESS' } },
                },
              },
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      const inm = new Headers(init?.headers).get('if-none-match')
      if (u.includes('actor=ali')) {
        if (inm === '"a1"') return new Response(null, { status: 304 })
        return new Response(
          JSON.stringify([
            {
              ref: 'refs/heads/shared',
              activity_type: 'push',
              timestamp: nowIso,
              actor: { login: 'ali', avatar_url: '' },
            },
          ]),
          { status: 200, headers: { etag: '"a1"', 'content-type': 'application/json' } },
        )
      }
      if (inm === repoEtag) return new Response(null, { status: 304 })
      return new Response(
        JSON.stringify([
          {
            ref: 'refs/heads/shared',
            activity_type: 'push',
            timestamp: nowIso,
            actor: { login: 'bob', avatar_url: '' },
          },
        ]),
        { status: 200, headers: { etag: repoEtag, 'content-type': 'application/json' } },
      )
    })
    vi.stubGlobal('fetch', fetchMock)

    const gh = createGitHub('tok', { warm: w })
    repos.value = new Map([['R1', { id: 'R1', fullName: 'acme/web', isArchived: false, pushedAt: nowIso } as Repo]])
    me.value = { login: 'ali', requested: new Set() }
    triggerRef(me)
    syncing.value = false
    status.value = { ...idleStatus(), syncedAt: Date.now() }
    backgroundClient.value = gh
    await vi.waitFor(() => expect(ownBranches.value[0]?.head).toBe(OID_H1))
    expect(standingCalls).toBe(1)

    // Collaborator Bob pushes OID_H2 -> repo activity returns 200 with new ETag "r2", then standing() gets 502!
    repoEtag = '"r2"'
    headOid = OID_H2
    failStanding = true
    status.value = { ...idleStatus(), syncedAt: Date.now() + 60_000 }
    await vi.waitFor(() => expect(standingCalls).toBe(2))
    expect(ownBranches.value[0]?.head).toBe(OID_H1)

    // Next sync: both /activity endpoints now return 304, yet standing() MUST retry because the prior read failed!
    failStanding = false
    status.value = { ...idleStatus(), syncedAt: Date.now() + 120_000 }
    await vi.waitFor(() => expect(ownBranches.value[0]?.head).toBe(OID_H2))
    expect(standingCalls).toBe(3)

    backgroundClient.value = null
    repos.value = new Map()
    w.close()
    await deleteWarm(id)
  })

  it('prevents late readRuns() resurrection after definitive purge, aborts hydrateFromWarm on mid-hydration reset, and auto-retries PR refreshFailed on next sync', async () => {
    const id = wsId('signoff-pr-resurrection-hydrate-retry')
    const ref = { repo: 'acme/web', number: 91 }
    const w = openWarm(id, 'tok')
    const prRaw = {
      id: 'P91',
      url: 'https://github.com/acme/web/pull/91',
      title: 'Protected PR',
      number: 91,
      state: 'OPEN',
      isDraft: false,
      author: null,
      authorAssociation: 'MEMBER',
      createdAt: '2026-11-20T00:00:00Z',
      lastEditedAt: null,
      bodyHTML: '',
      mergedBy: null,
      mergedAt: null,
      updatedAt: '2026-11-25T10:00:00Z',
      baseRefName: 'main',
      headRefName: 'feat',
      baseRefOid: OID_BASE,
      headRefOid: OID_H1,
      headRepositoryOwner: { login: 'acme' },
      isCrossRepository: false,
      additions: 1,
      deletions: 0,
      changedFiles: 1,
      reviewDecision: null,
      mergeable: 'MERGEABLE',
      mergeStateStatus: 'CLEAN',
      labels: { nodes: [] },
      assignees: { nodes: [] },
      reviewRequests: { nodes: [] },
      latestOpinionatedReviews: { nodes: [] },
      headCommit: { nodes: [{ commit: { oid: OID_H1, statusCheckRollup: { state: 'SUCCESS' } } }] },
      commits: {
        totalCount: 1,
        pageInfo: { hasNextPage: false, endCursor: null },
        nodes: [],
      },
      files: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
      timelineItems: { totalCount: 0, pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
      reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
      stack: null,
    }

    const runsGate = held()
    let prMode: 'ok' | 'transient' | 'not-found' = 'ok'
    const gh = {
      request: vi.fn(async (query: string) => {
        if (query.includes('statusCheckRollup { contexts')) {
          await runsGate.promise
          return {
            data: {
              node: {
                commits: {
                  nodes: [
                    {
                      commit: {
                        id: 'C1',
                        oid: OID_H1,
                        statusCheckRollup: {
                          contexts: {
                            totalCount: 1,
                            nodes: [
                              {
                                kind: 'CheckRun',
                                name: 'ci',
                                status: 'COMPLETED',
                                conclusion: 'SUCCESS',
                                detailsUrl: null,
                              },
                            ],
                          },
                        },
                      },
                    },
                  ],
                },
              },
            },
            errors: [],
          }
        }
        if (prMode === 'transient') throw new GitHubError('offline', 'network')
        if (prMode === 'not-found') throw new NotFoundError('Gone')
        return { data: { repository: { pullRequest: prRaw } }, errors: [] }
      }),
      query: vi.fn().mockResolvedValue({ repository: {} }),
      rest: vi.fn().mockResolvedValue({ merge_base_commit: { sha: OID_BASE }, files: [] }),
      first() {
        return this
      },
    } as unknown as GitHub
    attachWarm(gh, w)
    client.value = gh

    openPull.value = ref
    await vi.waitFor(() => expect(pull.value?.title).toBe('Protected PR'))

    // Transient failure sets refreshFailed; a subsequent successful sync automatically retries and clears it!
    prMode = 'transient'
    await refreshPull(true)
    expect(refreshFailed.value).toBe(true)
    prMode = 'ok'
    status.value = { ...idleStatus(), syncedAt: Date.now() + 1000 }
    await vi.waitFor(() => expect(refreshFailed.value).toBe(false))

    // Definitive NotFoundError after navigating away cancels in-flight readRuns() so it cannot resurrect the PR!
    prMode = 'not-found'
    const refresh = refreshPull(true)
    openPull.value = null
    await refresh
    runsGate.open()
    await flushPromises()
    await new Promise((resolve) => setTimeout(resolve, 25))
    expect(await w.get('view', 'pull:acme/web#91')).toBeUndefined()

    // Reset midway through hydrateFromWarm() aborts without publishing or remembering the wiped snapshot!
    const snapRef = { repo: 'acme/web', number: 92 }
    await w.set('view', 'pull:acme/web#92', {
      subject: {
        id: 'P92',
        ref: snapRef,
        url: '',
        title: 'Wiped During Hydrate',
        state: 'open',
        post: { id: 'P92', url: '', author: null, role: null, createdAt: '', edited: false, html: '', hidden: null },
        mergedBy: null,
        mergedAt: null,
        updatedAt: '2026-11-25T10:00:00Z',
        base: 'main',
        head: 'feat',
        headOwner: 'acme',
        cross: false,
        baseOid: OID_BASE,
        headOid: OID_H1,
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
        commitCount: 0,
        files: [],
        entries: [],
        threads: [],
        cut: false,
        stack: null,
      },
      runs: null,
      savedAt: Date.now(),
    })
    const hydrateGate = held()
    let enteredChanges = false
    const origGetMany = w.getMany.bind(w)
    const wrappedWarm = {
      ...w,
      getMany: async <T>(kind: 'http' | 'git' | 'view', names: readonly string[]) => {
        if (kind === 'git') {
          enteredChanges = true
          await hydrateGate.promise
        }
        return origGetMany<T>(kind, names)
      },
    }
    const ghOffline = {
      request: vi.fn().mockRejectedValue(new GitHubError('offline', 'network')),
      query: vi.fn(),
      rest: vi.fn(),
      first() {
        return this
      },
    } as unknown as GitHub
    attachWarm(ghOffline, wrappedWarm)
    client.value = ghOffline
    openPull.value = snapRef
    await vi.waitFor(() => expect(enteredChanges).toBe(true))
    await deleteWarm(id)
    hydrateGate.open()
    await vi.waitFor(() => expect(problem.value).toBe('offline'))
    expect(pull.value).toBeNull()

    openPull.value = null
    client.value = null
    w.close()
    await deleteWarm(id)
  })

  it('wipes mounted IssueView and purges cache when Show more gets HTTP 403', async () => {
    const id = wsId('signoff-issue-show-more-403')
    const ref = { repo: 'acme/web', number: 27 }
    const w = openWarm(id, 'tok')
    const gh = {
      request: vi.fn(async (query: string) => {
        if (query.includes('comments(first: 100, after:')) throw new GitHubError('Forbidden', 'auth')
        return { data: { repository: { issue: rawIssueWithComment('Private Issue 27', 'c1', 'cur1') } }, errors: [] }
      }),
    } as unknown as GitHub
    attachWarm(gh, w)
    client.value = gh
    loaded.value = true
    openIssue.value = ref

    const wrapper = mount(IssueView, { props: { issue: ref }, global: { plugins: [i18n] } })
    try {
      await vi.waitFor(() => expect(wrapper.text()).toContain('Private Issue 27'))
      const showMoreBtn = wrapper.findAll('button').find((b) => b.text().includes('Show'))
      expect(showMoreBtn).toBeDefined()
      await showMoreBtn!.trigger('click')
      await vi.waitFor(() => expect(wrapper.text()).not.toContain('Private Issue 27'))
      expect(wrapper.text()).toContain("Couldn't load this issue")
      expect(await w.get('view', 'issue:acme/web#27')).toBeUndefined()
    } finally {
      wrapper.unmount()
      openIssue.value = null
      client.value = null
      w.close()
      await deleteWarm(id)
    }
  })

  it('preserves branch standing retry across rate-limit pauses and reloads, and timestamps branchOpened() without an existing row', async () => {
    const id = wsId('signoff-branches-retry-reload-and-opened')
    let now = Date.parse('2026-11-30T12:00:00Z')
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    let repoEtag = '"r1"'
    let headOid = OID_H1
    let standingMode: 'ok' | 'rate' | '502' = 'ok'
    let standingCalls = 0
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof globalThis.fetch>(async (url, init) => {
        const u = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url
        if (u.endsWith('/graphql')) {
          standingCalls++
          if (standingMode === 'rate')
            return new Response('rate limited', { status: 429, headers: { 'retry-after': '90' } })
          if (standingMode === '502') return new Response('boom', { status: 502 })
          return json({
            data: {
              b0: {
                defaultBranchRef: { compare: { aheadBy: 1 } },
                ref: {
                  associatedPullRequests: { totalCount: 0 },
                  target: { oid: headOid, statusCheckRollup: { state: 'SUCCESS' } },
                },
              },
            },
          })
        }
        const inm = new Headers(init?.headers).get('if-none-match')
        if (u.includes('actor=ali')) {
          if (inm === '"a1"') return new Response(null, { status: 304 })
          return json(
            [
              {
                ref: 'refs/heads/shared',
                activity_type: 'push',
                timestamp: '2026-11-30T11:00:00Z',
                actor: { login: 'ali', avatar_url: '' },
              },
            ],
            200,
            { etag: '"a1"' },
          )
        }
        if (inm === repoEtag) return new Response(null, { status: 304 })
        return json(
          [
            {
              ref: 'refs/heads/shared',
              activity_type: 'push',
              timestamp: '2026-11-30T11:00:00Z',
              actor: { login: 'bob', avatar_url: '' },
            },
          ],
          200,
          { etag: repoEtag },
        )
      }),
    )

    const w1 = openWarm(id, 'tok')
    const gh1 = createGitHub('tok', { warm: w1 })
    repos.value = new Map([
      ['R1', { id: 'R1', fullName: 'acme/web', isArchived: false, pushedAt: '2026-11-30T11:00:00Z' } as Repo],
    ])
    me.value = { login: 'ali', requested: new Set() }
    triggerRef(me)
    syncing.value = false
    status.value = { ...idleStatus(), syncedAt: now }
    backgroundClient.value = gh1
    await vi.waitFor(() => expect(ownBranches.value[0]?.head).toBe(OID_H1))
    expect(standingCalls).toBe(1)

    // Case A: Rate-limit pause (retry-after: 90s) after /activity 200. An intervening sync inside the pause must NOT consume forceNext!
    repoEtag = '"r2"'
    headOid = OID_H2
    standingMode = 'rate'
    now += 60_000
    status.value = { ...idleStatus(), syncedAt: now }
    await vi.waitFor(() => expect(standingCalls).toBe(2))
    // Sync inside pause (only +30s < 90s): skipped, forceNext preserved.
    now += 30_000
    status.value = { ...idleStatus(), syncedAt: now }
    await flushPromises()
    expect(standingCalls).toBe(2)
    // Sync after pause expires (+70s more -> total 100s > 90s): both /activity are 304 yet standing() retries immediately!
    standingMode = 'ok'
    now += 70_000
    status.value = { ...idleStatus(), syncedAt: now }
    await vi.waitFor(() => expect(ownBranches.value[0]?.head).toBe(OID_H2))
    expect(standingCalls).toBe(3)

    // Case B: 502 followed by a full reload (new client + warm handle): persisted retryStanding forces standing() after reload!
    repoEtag = '"r3"'
    headOid = OID_BASE
    standingMode = '502'
    now += 60_000
    status.value = { ...idleStatus(), syncedAt: now }
    await vi.waitFor(() => expect(standingCalls).toBe(4))
    await new Promise((resolve) => setTimeout(resolve, 25))
    backgroundClient.value = null
    await flushPromises()
    w1.close()

    standingMode = 'ok'
    now += 60_000
    const w2 = openWarm(id, 'tok')
    const gh2 = createGitHub('tok', { warm: w2 })
    status.value = { ...idleStatus(), syncedAt: now }
    backgroundClient.value = gh2
    await vi.waitFor(() => expect(ownBranches.value[0]?.head).toBe(OID_BASE))
    expect(standingCalls).toBe(5)

    // Case C: branchOpened() on a branch not in ownBranches records an openedAt timestamp in persisted storage.
    branchOpened('acme/web', 'unlisted-branch')
    await new Promise((resolve) => setTimeout(resolve, 25))
    const stored = await w2.get<{ openedAt?: [string, string][] }>('view', 'ownBranches')
    expect(stored?.openedAt?.some(([branchId]) => branchId === 'branch acme/web unlisted-branch')).toBe(true)

    backgroundClient.value = null
    repos.value = new Map()
    w2.close()
    await deleteWarm(id)
  })

  it('uses a clean session after mid-hydration reset so cold fallback loads H2 diff, cancels overlapping IssueView load on Show more 403, isolates org-scoped GraphQL FORBIDDEN in Syncer, and persists branch retry during mid-standing switch', async () => {
    // 1. Mid-hydration reset during cachedTexts must discard dirty H1 changes so cold fallback reads H2's diff!
    const prWs = wsId('round4-hydrate-clean-session')
    const prRef = { repo: 'acme/web', number: 99 }
    const wPr = openWarm(prWs, 'tok')
    await wPr.set('git', `files:acme/web:${OID_BASE}...${OID_H1}`, {
      mergeBase: OID_BASE,
      files: [
        { path: 'old.ts', oldPath: null, status: 'modified', additions: 1, deletions: 0, blob: BLOB_1, patchId: null },
      ],
      capped: false,
    })
    await wPr.set('view', 'pull:acme/web#99', {
      subject: {
        id: 'P99',
        ref: prRef,
        url: '',
        title: 'H1 title',
        state: 'open',
        post: { id: 'P99', url: '', author: null, role: null, createdAt: '', edited: false, html: '', hidden: null },
        mergedBy: null,
        mergedAt: null,
        updatedAt: '2026-11-25T10:00:00Z',
        base: 'main',
        head: 'feat',
        headOwner: 'acme',
        cross: false,
        baseOid: OID_BASE,
        headOid: OID_H1,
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
        commitCount: 0,
        files: [],
        entries: [],
        threads: [],
        cut: false,
        stack: null,
      },
      runs: null,
      savedAt: Date.now(),
    })

    const textsGate = held()
    let enteredTexts = false
    const origGetMany = wPr.getMany.bind(wPr)
    const wrappedWarm = {
      ...wPr,
      getMany: async <T>(kind: 'http' | 'git' | 'view', names: readonly string[]) => {
        if (kind === 'git' && names.some((name) => name.startsWith('blob:') || name.startsWith('at:'))) {
          enteredTexts = true
          await textsGate.promise
        }
        return origGetMany<T>(kind, names)
      },
    }
    const prRest = vi.fn(async (path: string) => {
      if (path.includes(OID_H2))
        return {
          merge_base_commit: { sha: OID_BASE },
          files: [{ filename: 'new.ts', status: 'modified', additions: 2, deletions: 0, sha: BLOB_2 }],
        }
      return {
        merge_base_commit: { sha: OID_BASE },
        files: [{ filename: 'old.ts', status: 'modified', additions: 1, deletions: 0, sha: BLOB_1 }],
      }
    })
    const prGh = {
      request: vi.fn(async (query: string) => {
        if (query.includes('pullRequest(number: $number)')) {
          return {
            data: {
              repository: {
                pullRequest: {
                  id: 'P99',
                  url: 'https://github.com/acme/web/pull/99',
                  title: 'H2 title',
                  number: 99,
                  state: 'OPEN',
                  isDraft: false,
                  author: null,
                  authorAssociation: 'MEMBER',
                  createdAt: '2026-11-20T00:00:00Z',
                  lastEditedAt: null,
                  bodyHTML: '',
                  mergedBy: null,
                  mergedAt: null,
                  updatedAt: '2026-11-25T11:00:00Z',
                  baseRefName: 'main',
                  headRefName: 'feat',
                  baseRefOid: OID_BASE,
                  headRefOid: OID_H2,
                  headRepositoryOwner: { login: 'acme' },
                  isCrossRepository: false,
                  additions: 2,
                  deletions: 0,
                  changedFiles: 1,
                  reviewDecision: null,
                  mergeable: 'MERGEABLE',
                  mergeStateStatus: 'CLEAN',
                  labels: { nodes: [] },
                  assignees: { nodes: [] },
                  reviewRequests: { nodes: [] },
                  latestOpinionatedReviews: { nodes: [] },
                  headCommit: { nodes: [{ commit: { oid: OID_H2, statusCheckRollup: null } }] },
                  commits: { totalCount: 0, pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
                  files: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
                  timelineItems: { totalCount: 0, pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
                  reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
                  stack: null,
                },
              },
            },
            errors: [],
          }
        }
        return { data: { repository: {} }, errors: [] }
      }),
      query: vi.fn().mockResolvedValue({ repository: {} }),
      rest: prRest,
      first() {
        return this
      },
    } as unknown as GitHub
    attachWarm(prGh, wrappedWarm)
    client.value = prGh

    openPull.value = prRef
    await vi.waitFor(() => expect(enteredTexts).toBe(true))
    await deleteWarm(prWs)
    textsGate.open()
    await vi.waitFor(() => {
      expect(pull.value?.headOid).toBe(OID_H2)
      expect(listedFiles.value.map((f) => f.path)).toEqual(['new.ts'])
    })
    openPull.value = null
    client.value = null
    wPr.close()
    await deleteWarm(prWs)

    // 2. Overlapping IssueView refresh cannot restore private content after Show more receives HTTP 403!
    const issueWs = wsId('round4-issue-overlap-403')
    const issueRef = { repo: 'acme/web', number: 28 }
    const wIssue = openWarm(issueWs, 'tok')
    let refreshCount = 0
    const refreshGate = held()
    const issueGh = {
      request: vi.fn(async (query: string) => {
        if (query.includes('comments(first: 100, after:')) throw new GitHubError('Forbidden', 'auth')
        refreshCount++
        if (refreshCount === 2) await refreshGate.promise
        return { data: { repository: { issue: rawIssueWithComment('Secret Overlap', 'c1', 'cur1') } }, errors: [] }
      }),
    } as unknown as GitHub
    attachWarm(issueGh, wIssue)
    client.value = issueGh
    loaded.value = true
    openIssue.value = issueRef
    const wrapper = mount(IssueView, { props: { issue: issueRef }, global: { plugins: [i18n] } })
    try {
      await vi.waitFor(() => expect(wrapper.text()).toContain('Secret Overlap'))
      manualSyncTick.value++
      await vi.waitFor(() => expect(refreshCount).toBe(2))
      const showMoreBtn = wrapper.findAll('button').find((b) => b.text().includes('Show'))
      await showMoreBtn!.trigger('click')
      await vi.waitFor(() => expect(wrapper.text()).not.toContain('Secret Overlap'))
      // Release the older successful refresh: ticket++ must prevent it from restoring 'Secret Overlap'!
      refreshGate.open()
      await flushPromises()
      expect(wrapper.text()).not.toContain('Secret Overlap')
      expect(wrapper.text()).toContain("Couldn't load this issue")
    } finally {
      wrapper.unmount()
      openIssue.value = null
      client.value = null
      wIssue.close()
      await deleteWarm(issueWs)
    }

    // 3. Org-scoped GraphQL `{ data: null, errors: [{ type: 'FORBIDDEN' }] }` only marks that org in failedSources
    //    and continues syncing accessible orgs without disabling the Syncer.
    const syncWs = wsId('round4-scoped-forbidden-sync')
    const ws: Workspace = {
      id: syncWs,
      name: 'multi',
      token: 'tok',
      sources: [
        { kind: 'org', name: 'denied-org' },
        { kind: 'org', name: 'good-org' },
      ],
      views: [],
      pinned: [],
    }
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof globalThis.fetch>(async (_url, init) => {
        const { query, variables } = JSON.parse(init?.body as string) as {
          query: string
          variables?: { login?: string }
        }
        if (query === ORG_REPOS && variables?.login === 'denied-org')
          return json({ data: null, errors: [{ type: 'FORBIDDEN', path: ['organization'], message: 'SSO needed' }] })
        if (query === ORG_REPOS && variables?.login === 'good-org')
          return json({
            data: {
              organization: {
                repositories: {
                  pageInfo: { hasNextPage: false, endCursor: null },
                  nodes: [
                    {
                      id: 'R_GOOD',
                      name: 'ok',
                      nameWithOwner: 'good-org/ok',
                      description: null,
                      isPrivate: false,
                      isArchived: false,
                      pushedAt: '2026-11-25T10:00:00Z',
                      owner: { login: 'good-org', avatarUrl: '' },
                      primaryLanguage: null,
                      openIssues: { totalCount: 0 },
                      openPrs: { totalCount: 0 },
                      allIssues: { totalCount: 0 },
                      allPrs: { totalCount: 0 },
                    } satisfies RawRepo,
                  ],
                },
              },
            },
          })
        if (query === REVIEW_REQUESTED)
          return json({
            data: {
              viewer: { login: 'ali' },
              search: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
            },
          })
        return json({
          data: { search: { issueCount: 0, pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] } },
        })
      }),
    )
    const syncStore = emptySyncStore()
    const syncStatus = idleStatus()
    const syncer = await Syncer.open(ws, createGitHub('tok'), syncStore, syncStatus)
    await syncer.start()
    expect(syncStatus.error).toBeNull()
    expect(syncStatus.failedSources).toEqual(['denied-org'])
    expect(syncStore.repos.has('R_GOOD')).toBe(true)
    syncer.stop()
    await deleteCache(syncWs)

    // 4. Switching workspaces while standing() is in flight preserves retryStanding on disk so returning forces standing().
    const brWs = wsId('round4-branches-mid-standing-switch')
    let clock = Date.parse('2026-11-30T12:00:00Z')
    vi.spyOn(Date, 'now').mockImplementation(() => clock)
    let repoEtag = '"r1"'
    let headOid = OID_H1
    let standingCalls = 0
    const standingGate = held()
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof globalThis.fetch>(async (url, init) => {
        const u = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url
        if (u.endsWith('/graphql')) {
          const mine = ++standingCalls
          if (mine === 2) await standingGate.promise
          return json({
            data: {
              b0: {
                defaultBranchRef: { compare: { aheadBy: 1 } },
                ref: {
                  associatedPullRequests: { totalCount: 0 },
                  target: { oid: headOid, statusCheckRollup: { state: 'SUCCESS' } },
                },
              },
            },
          })
        }
        const inm = new Headers(init?.headers).get('if-none-match')
        if (u.includes('actor=ali')) {
          if (inm === '"a1"') return new Response(null, { status: 304 })
          return json(
            [
              {
                ref: 'refs/heads/shared',
                activity_type: 'push',
                timestamp: '2026-11-30T11:00:00Z',
                actor: { login: 'ali', avatar_url: '' },
              },
            ],
            200,
            { etag: '"a1"' },
          )
        }
        if (inm === repoEtag) return new Response(null, { status: 304 })
        return json(
          [
            {
              ref: 'refs/heads/shared',
              activity_type: 'push',
              timestamp: '2026-11-30T11:00:00Z',
              actor: { login: 'bob', avatar_url: '' },
            },
          ],
          200,
          { etag: repoEtag },
        )
      }),
    )
    const wBr1 = openWarm(brWs, 'tok')
    const ghBr1 = createGitHub('tok', { warm: wBr1 })
    repos.value = new Map([
      ['R1', { id: 'R1', fullName: 'acme/web', isArchived: false, pushedAt: '2026-11-30T11:00:00Z' } as Repo],
    ])
    me.value = { login: 'ali', requested: new Set() }
    triggerRef(me)
    syncing.value = false
    status.value = { ...idleStatus(), syncedAt: clock }
    backgroundClient.value = ghBr1
    await vi.waitFor(() => expect(ownBranches.value[0]?.head).toBe(OID_H1))
    expect(standingCalls).toBe(1)

    // Collaborator pushes H2 -> /activity persists "r2", standing() starts (held), user switches away before it resolves!
    repoEtag = '"r2"'
    headOid = OID_H2
    clock += 60_000
    status.value = { ...idleStatus(), syncedAt: clock }
    await vi.waitFor(() => expect(standingCalls).toBe(2))
    await new Promise((resolve) => setTimeout(resolve, 25))
    backgroundClient.value = null
    await flushPromises()
    standingGate.open()
    await flushPromises()
    wBr1.close()

    // Returning to workspace: both /activity endpoints return 304, yet persisted retryStanding forces standing() -> H2!
    clock += 60_000
    const wBr2 = openWarm(brWs, 'tok')
    const ghBr2 = createGitHub('tok', { warm: wBr2 })
    status.value = { ...idleStatus(), syncedAt: clock }
    backgroundClient.value = ghBr2
    await vi.waitFor(() => expect(ownBranches.value[0]?.head).toBe(OID_H2))
    expect(standingCalls).toBe(3)

    backgroundClient.value = null
    repos.value = new Map()
    wBr2.close()
    await deleteWarm(brWs)
  })

  it('keeps multi-org Syncer healthy when a preserved repo becomes FORBIDDEN, isolates branch retry across mid-activity workspace switches, cancels peer-removed comparison checks & mounted IssueView, and clears refused CheckRuns', async () => {
    // 1. Multi-org Syncer: Org 1's preserved repo returns repository: null + FORBIDDEN on later reconcile/sync ->
    //    marks repo hidden, keeps status.error === null, and still receives Org 2's new issue updates!
    const syncWs = wsId('r5-multi-org-preserved-repo')
    let clock = Date.parse('2026-11-30T12:00:00Z')
    vi.spyOn(Date, 'now').mockImplementation(() => clock)
    let org1Denied = false
    let org2IssueTitle = 'Org2 initial'
    const syncWorkspace: Workspace = {
      id: syncWs,
      name: 'multi',
      token: 'tok',
      sources: [
        { kind: 'org', name: 'org1' },
        { kind: 'org', name: 'org2' },
      ],
      views: [],
      pinned: [],
    }
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof globalThis.fetch>(async (url, init) => {
        const u = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url
        if (u.includes('/orgs/')) return json([], 200, { etag: `"p-${org2IssueTitle}"` })
        const { query, variables } = JSON.parse(init?.body as string) as {
          query: string
          variables?: { login?: string; owner?: string }
        }
        if (query === ORG_REPOS && variables?.login === 'org1') {
          if (org1Denied)
            return json({ data: null, errors: [{ type: 'FORBIDDEN', path: ['organization'], message: 'SSO lapsed' }] })
          return json({
            data: {
              organization: {
                repositories: {
                  pageInfo: { hasNextPage: false, endCursor: null },
                  nodes: [
                    {
                      id: 'R_ORG1',
                      name: 'app1',
                      nameWithOwner: 'org1/app1',
                      description: null,
                      isPrivate: true,
                      isArchived: false,
                      pushedAt: '2026-11-29T10:00:00Z',
                      owner: { login: 'org1', avatarUrl: '' },
                      primaryLanguage: null,
                      openIssues: { totalCount: 1 },
                      openPrs: { totalCount: 0 },
                      allIssues: { totalCount: 1 },
                      allPrs: { totalCount: 0 },
                    } satisfies RawRepo,
                  ],
                },
              },
            },
          })
        }
        if (query === ORG_REPOS && variables?.login === 'org2') {
          return json({
            data: {
              organization: {
                repositories: {
                  pageInfo: { hasNextPage: false, endCursor: null },
                  nodes: [
                    {
                      id: 'R_ORG2',
                      name: 'app2',
                      nameWithOwner: 'org2/app2',
                      description: null,
                      isPrivate: false,
                      isArchived: false,
                      pushedAt: '2026-11-29T10:00:00Z',
                      owner: { login: 'org2', avatarUrl: '' },
                      primaryLanguage: null,
                      openIssues: { totalCount: 1 },
                      openPrs: { totalCount: 0 },
                      allIssues: { totalCount: 1 },
                      allPrs: { totalCount: 0 },
                    } satisfies RawRepo,
                  ],
                },
              },
            },
          })
        }
        if (query === REVIEW_REQUESTED)
          return json({
            data: {
              viewer: { login: 'ali' },
              search: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
            },
          })
        if (query === SEARCH) {
          const nodes: RawItem[] =
            org2IssueTitle === 'Org2 initial'
              ? []
              : [
                  {
                    kind: 'Issue',
                    id: 'I_ORG2',
                    number: 1,
                    title: org2IssueTitle,
                    url: '',
                    state: 'OPEN',
                    createdAt: '2026-11-20T00:00:00Z',
                    updatedAt: new Date(clock).toISOString(),
                    author: null,
                    assignees: { nodes: [] },
                    labels: { nodes: [] },
                    comments: { totalCount: 0 },
                    repository: { id: 'R_ORG2' },
                  },
                ]
          return json({
            data: { search: { issueCount: nodes.length, pageInfo: { hasNextPage: false, endCursor: null }, nodes } },
          })
        }
        if (variables?.owner === 'org1') {
          if (org1Denied)
            return json({
              data: { repository: null },
              errors: [{ type: 'FORBIDDEN', path: ['repository'], message: 'SSO lapsed' }],
            })
          return json({
            data: {
              repository: {
                issues: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
                pullRequests: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
              },
            },
          })
        }
        return json({
          data: {
            repository: {
              issues: {
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: [
                  {
                    kind: 'Issue',
                    id: 'I_ORG2',
                    number: 1,
                    title: org2IssueTitle,
                    url: '',
                    state: 'OPEN',
                    createdAt: '2026-11-20T00:00:00Z',
                    updatedAt: '2026-11-29T10:00:00Z',
                    author: null,
                    assignees: { nodes: [] },
                    labels: { nodes: [] },
                    comments: { totalCount: 0 },
                    repository: { id: 'R_ORG2' },
                  } satisfies RawItem,
                ],
              },
              pullRequests: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
            },
          },
        })
      }),
    )
    const syncStore = emptySyncStore()
    const syncStatus = idleStatus()
    const syncer = await Syncer.open(syncWorkspace, createGitHub('tok'), syncStore, syncStatus)
    await syncer.start()
    expect(syncStore.items.get('I_ORG2')?.title).toBe('Org2 initial')

    // Org 1's SAML lapses; manual refresh past reconcile interval marks org1/app1 hidden instead of breaking sync!
    org1Denied = true
    clock += 15 * 60_000
    await syncer.sync(true)
    expect(syncStatus.error).toBeNull()
    expect(syncStatus.failedSources).toEqual(['org1'])

    // Next automatic tick still receives Org 2's fresh issue update!
    org2IssueTitle = 'Org2 updated after org1 lapse'
    clock += 60_000
    await syncer.sync()
    expect(syncStatus.error).toBeNull()
    expect(syncStore.items.get('I_ORG2')?.title).toBe('Org2 updated after org1 lapse')
    syncer.stop()
    await deleteCache(syncWs)

    // 2. Switching Workspace A -> B during multi-repo activity scan never corrupts B and preserves retryStanding on A!
    const wsA = wsId('r5-branch-wsA')
    const wsB = wsId('r5-branch-wsB')
    let etagRepo1 = '"r1"'
    let headA = OID_H1
    let standingCallsA = 0
    const repo2Gate = held()
    let enteredRepo2 = false
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof globalThis.fetch>(async (url, init) => {
        const u = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url
        if (u.endsWith('/graphql')) {
          standingCallsA++
          return json({
            data: {
              b0: {
                defaultBranchRef: { compare: { aheadBy: 1 } },
                ref: {
                  associatedPullRequests: { totalCount: 0 },
                  target: { oid: headA, statusCheckRollup: { state: 'SUCCESS' } },
                },
              },
            },
          })
        }
        const inm = new Headers(init?.headers).get('if-none-match')
        if (u.includes('/repos/acme/repo2/activity')) {
          if (etagRepo1 === '"r2"') {
            enteredRepo2 = true
            await repo2Gate.promise
          }
          return json([], 200, { etag: '"r2-empty"' })
        }
        if (u.includes('/repos/other/repo/activity')) return json([], 200, { etag: '"b-empty"' })
        if (u.includes('actor=ali')) {
          if (inm === '"a1"') return new Response(null, { status: 304 })
          return json(
            [
              {
                ref: 'refs/heads/shared',
                activity_type: 'push',
                timestamp: '2026-11-30T11:00:00Z',
                actor: { login: 'ali', avatar_url: '' },
              },
            ],
            200,
            { etag: '"a1"' },
          )
        }
        if (inm === etagRepo1) return new Response(null, { status: 304 })
        return json(
          [
            {
              ref: 'refs/heads/shared',
              activity_type: 'push',
              timestamp: '2026-11-30T11:00:00Z',
              actor: { login: 'bob', avatar_url: '' },
            },
          ],
          200,
          { etag: etagRepo1 },
        )
      }),
    )
    const wA1 = openWarm(wsA, 'tok-a')
    const ghA1 = createGitHub('tok-a', { warm: wA1 })
    const wB1 = openWarm(wsB, 'tok-b')
    const ghB1 = createGitHub('tok-b', { warm: wB1 })
    repos.value = new Map([
      ['R1', { id: 'R1', fullName: 'acme/repo1', isArchived: false, pushedAt: '2026-11-30T11:00:00Z' } as Repo],
      ['R2', { id: 'R2', fullName: 'acme/repo2', isArchived: false, pushedAt: '2026-11-30T11:00:00Z' } as Repo],
    ])
    me.value = { login: 'ali', requested: new Set() }
    triggerRef(me)
    syncing.value = false
    status.value = { ...idleStatus(), syncedAt: clock }
    backgroundClient.value = ghA1
    await vi.waitFor(() => expect(ownBranches.value[0]?.head).toBe(OID_H1))
    expect(standingCallsA).toBe(1)

    // Collaborator pushes H2 on repo1 (ETag -> "r2"); repo2 activity hangs while user switches to Workspace B!
    etagRepo1 = '"r2"'
    headA = OID_H2
    clock += 60_000
    status.value = { ...idleStatus(), syncedAt: clock }
    await vi.waitFor(() => expect(enteredRepo2).toBe(true))
    // Switch to Workspace B (different login 'bob' & repo) BEFORE repo2 finishes!
    repos.value = new Map([
      ['RB', { id: 'RB', fullName: 'other/repo', isArchived: false, pushedAt: '2026-11-30T11:00:00Z' } as Repo],
    ])
    me.value = { login: 'bob', requested: new Set() }
    triggerRef(me)
    backgroundClient.value = ghB1
    repo2Gate.open()
    await flushPromises()
    await new Promise((resolve) => setTimeout(resolve, 25))
    // Workspace B must NOT have Workspace A's login or retryStanding written into it!
    const storedB = await wB1.get<{ login: string; retryStanding?: boolean }>('view', 'ownBranches')
    expect(storedB?.login).toBe('bob')
    expect(storedB?.retryStanding).toBeUndefined()
    // Reopening Workspace A: activity returns 304, yet persisted retryStanding on A immediately fetches H2!
    wA1.close()
    const wA2 = openWarm(wsA, 'tok-a')
    const ghA2 = createGitHub('tok-a', { warm: wA2 })
    repos.value = new Map([
      ['R1', { id: 'R1', fullName: 'acme/repo1', isArchived: false, pushedAt: '2026-11-30T11:00:00Z' } as Repo],
    ])
    me.value = { login: 'ali', requested: new Set() }
    triggerRef(me)
    clock += 60_000
    status.value = { ...idleStatus(), syncedAt: clock }
    backgroundClient.value = ghA2
    await vi.waitFor(() => expect(ownBranches.value[0]?.head).toBe(OID_H2))
    backgroundClient.value = null
    repos.value = new Map()
    wA2.close()
    wB1.close()
    await Promise.all([deleteWarm(wsA), deleteWarm(wsB)])

    // 3. Cross-tab peer removal cancels Tab A's in-flight comparison checks AND wipes mounted IssueView!
    const peerWs = wsId('r5-peer-remove-ui')
    const wPeerA = openWarm(peerWs, 'tok')
    const wPeerB = openWarm(peerWs, 'tok')
    const compChecksGate = held()
    let enteredCompChecks = false
    const compGhA = {
      request: vi.fn(async (query: string) => {
        if (query.includes('compare(headRef:')) {
          return {
            data: {
              repository: {
                ref: {
                  target: { oid: OID_BASE },
                  compare: {
                    behindBy: 0,
                    status: 'AHEAD',
                    headTarget: { oid: OID_H1 },
                    commits: {
                      totalCount: 1,
                      pageInfo: { hasPreviousPage: false, startCursor: null },
                      nodes: [
                        {
                          oid: OID_H1,
                          messageHeadline: 'c1',
                          messageBody: '',
                          committedDate: '2026-11-25T10:00:00Z',
                          url: '',
                          author: { name: 'Ali', user: null },
                          parents: { totalCount: 1, nodes: [{ oid: OID_BASE }] },
                          statusCheckRollup: { state: 'SUCCESS' },
                        },
                      ],
                    },
                  },
                },
                pullRequests: { nodes: [] },
              },
            },
            errors: [],
          }
        }
        if (query.includes('object(oid: $oid)')) {
          enteredCompChecks = true
          await compChecksGate.promise
          return {
            data: {
              repository: {
                object: {
                  id: 'C1',
                  statusCheckRollup: {
                    contexts: {
                      totalCount: 1,
                      nodes: [
                        {
                          kind: 'CheckRun',
                          name: 'Run on H1',
                          status: 'COMPLETED',
                          conclusion: 'SUCCESS',
                          detailsUrl: null,
                        },
                      ],
                    },
                  },
                },
              },
            },
            errors: [],
          }
        }
        return { data: { repository: {} }, errors: [] }
      }),
      query: vi.fn().mockResolvedValue({ repository: {} }),
      rest: vi.fn().mockResolvedValue({ merge_base_commit: { sha: OID_BASE }, files: [] }),
      restKept: vi.fn().mockResolvedValue([]),
      first() {
        return this
      },
    } as unknown as GitHub
    attachWarm(compGhA, wPeerA)
    client.value = compGhA
    openCompare.value = { repo: 'acme/web', base: 'main', head: 'deleted-branch' }
    await vi.waitFor(() => expect(enteredCompChecks).toBe(true))
    // Peer Tab B definitively removes the deleted comparison -> cancels Tab A's in-flight check read!
    await wPeerB.remove('view', 'pull:acme/web/compare/main...deleted-branch')
    compChecksGate.open()
    await flushPromises()
    await new Promise((resolve) => setTimeout(resolve, 25))
    expect(comparison.value).toBeNull()
    expect(await wPeerB.get('view', 'pull:acme/web/compare/main...deleted-branch')).toBeUndefined()
    openCompare.value = null

    // Mounted IssueView on Tab A immediately clears when Tab B purges its issue!
    const issueRef = { repo: 'acme/web', number: 55 }
    const issueGhA = {
      request: vi.fn().mockResolvedValue({
        data: { repository: { issue: rawIssueWithComment('Peer Purged Secret', 'c1', null) } },
        errors: [],
      }),
    } as unknown as GitHub
    attachWarm(issueGhA, wPeerA)
    client.value = issueGhA
    loaded.value = true
    openIssue.value = issueRef
    const issueWrapper = mount(IssueView, { props: { issue: issueRef }, global: { plugins: [i18n] } })
    try {
      await vi.waitFor(() => expect(issueWrapper.text()).toContain('Peer Purged Secret'))
      await wPeerB.remove('view', 'issue:acme/web#55')
      await vi.waitFor(() => expect(issueWrapper.text()).not.toContain('Peer Purged Secret'))
      expect(issueWrapper.text()).toContain("Couldn't load this issue")
    } finally {
      issueWrapper.unmount()
      openIssue.value = null
    }

    // 4. Mounted CheckRuns.vue clears refused check runs on FORBIDDEN and never shows them on reopen!
    let checkDenied = false
    const checksGh = {
      request: vi.fn(async () => {
        if (checkDenied) throw new GitHubError('Forbidden', 'auth')
        return {
          data: {
            node: {
              commits: {
                nodes: [
                  {
                    commit: {
                      id: 'C1',
                      oid: OID_H1,
                      statusCheckRollup: {
                        contexts: {
                          totalCount: 1,
                          nodes: [
                            {
                              kind: 'CheckRun',
                              name: 'Private deployment CI',
                              status: 'COMPLETED',
                              conclusion: 'SUCCESS',
                              detailsUrl: null,
                            },
                          ],
                        },
                      },
                    },
                  },
                ],
              },
            },
          },
          errors: [],
        }
      }),
    } as unknown as GitHub
    attachWarm(checksGh, wPeerA)
    client.value = checksGh
    const prItem: Item = {
      id: 'PR_CHK_DENIED',
      kind: 'pr',
      repoId: 'R1',
      number: 1,
      title: 'PR',
      url: '',
      state: 'open',
      notPlanned: false,
      author: null,
      assignees: [],
      labels: [],
      comments: 0,
      createdAt: '2026-11-25T10:00:00Z',
      updatedAt: '2026-11-25T10:00:00Z',
      review: 'optional',
      checks: 'success',
      merge: 'clean',
      diff: { additions: 1, deletions: 0 },
    }
    const chkWrapper = mount(CheckRuns, { props: { item: prItem }, global: { plugins: [i18n] } })
    try {
      await vi.waitFor(() => expect(chkWrapper.text()).toContain('Private deployment CI'))
      checkDenied = true
      manualSyncTick.value++
      await vi.waitFor(() => expect(chkWrapper.text()).not.toContain('Private deployment CI'))
      expect(await wPeerA.get('view', 'checks:PR_CHK_DENIED')).toBeUndefined()
    } finally {
      chkWrapper.unmount()
      client.value = null
      wPeerA.close()
      wPeerB.close()
      await deleteWarm(peerWs)
    }
  })

  it('prevents in-flight PR refresh resurrection after peer purge, clears embedded PR checks on FORBIDDEN, sets problem on peer-deleted settled comparison, and clears branch CheckRuns on peer removal', async () => {
    const id = wsId('r6-peer-purge-embedded-checks-branch-popover')
    const wA = openWarm(id, 'tok')
    const wB = openWarm(id, 'tok')

    // 1. In-flight refreshPull() on Tab A must NOT resurrect PR after Tab B removes it, AND FORBIDDEN checks wipe embedded PR runs!
    const prRef = { repo: 'acme/web', number: 71 }
    const prRaw = {
      id: 'P71',
      url: 'https://github.com/acme/web/pull/71',
      title: 'Important PR 71',
      number: 71,
      state: 'OPEN',
      isDraft: false,
      author: null,
      authorAssociation: 'MEMBER',
      createdAt: '2026-11-20T00:00:00Z',
      lastEditedAt: null,
      bodyHTML: '',
      mergedBy: null,
      mergedAt: null,
      updatedAt: '2026-11-25T10:00:00Z',
      baseRefName: 'main',
      headRefName: 'feat',
      baseRefOid: OID_BASE,
      headRefOid: OID_H1,
      headRepositoryOwner: { login: 'acme' },
      isCrossRepository: false,
      additions: 1,
      deletions: 0,
      changedFiles: 1,
      reviewDecision: null,
      mergeable: 'MERGEABLE',
      mergeStateStatus: 'CLEAN',
      labels: { nodes: [] },
      assignees: { nodes: [] },
      reviewRequests: { nodes: [] },
      latestOpinionatedReviews: { nodes: [] },
      headCommit: { nodes: [{ commit: { oid: OID_H1, statusCheckRollup: { state: 'SUCCESS' } } }] },
      commits: {
        totalCount: 1,
        pageInfo: { hasNextPage: false, endCursor: null },
        nodes: [
          {
            commit: {
              oid: OID_H1,
              abbreviatedOid: OID_H1.slice(0, 7),
              messageHeadline: 'c1',
              messageBody: '',
              committedDate: '2026-11-25T09:00:00Z',
              author: { name: 'Ali', avatarUrl: '', user: { login: 'ali' } },
              statusCheckRollup: { state: 'SUCCESS' },
              parents: { nodes: [{ oid: OID_BASE }] },
            },
          },
        ],
      },
      files: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
      timelineItems: { totalCount: 0, pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
      reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
      stack: null,
    }
    let checksForbidden = false
    let holdPrRefresh = false
    let enteredPrRefresh = false
    const prRefreshGate = held()
    const prGhA = {
      request: vi.fn(async (query: string) => {
        if (query.includes('statusCheckRollup { contexts')) {
          if (checksForbidden)
            return { data: { node: null }, errors: [{ type: 'FORBIDDEN', message: 'Checks denied' }] }
          return {
            data: {
              node: {
                commits: {
                  nodes: [
                    {
                      commit: {
                        id: 'C1',
                        oid: OID_H1,
                        statusCheckRollup: {
                          contexts: {
                            totalCount: 1,
                            nodes: [
                              {
                                kind: 'CheckRun',
                                name: 'Private deployment CI',
                                status: 'COMPLETED',
                                conclusion: 'SUCCESS',
                                detailsUrl: null,
                              },
                            ],
                          },
                        },
                      },
                    },
                  ],
                },
              },
            },
            errors: [],
          }
        }
        if (holdPrRefresh) {
          enteredPrRefresh = true
          await prRefreshGate.promise
        }
        return { data: { repository: { pullRequest: prRaw } }, errors: [] }
      }),
      query: vi.fn().mockResolvedValue({ repository: {} }),
      rest: vi.fn().mockResolvedValue({ merge_base_commit: { sha: OID_BASE }, files: [] }),
      first() {
        return this
      },
    } as unknown as GitHub
    attachWarm(prGhA, wA)
    client.value = prGhA
    openPull.value = prRef
    await vi.waitFor(() => expect(runs.value?.runs[0].name).toBe('Private deployment CI'))

    // Force refresh with unchanged PR metadata + FORBIDDEN on checks -> clears runs AND purges dedicated checks entry!
    checksForbidden = true
    await refreshPull(true)
    await vi.waitFor(() => expect(runs.value).toBeNull())
    await new Promise((resolve) => setTimeout(resolve, 25))
    const snapAfterForbidden = await wA.get<{ runs?: unknown }>('view', 'pull:acme/web#71')
    expect(snapAfterForbidden?.runs).toBeUndefined()
    expect(await wA.get('view', 'checks:P71')).toBeUndefined()

    // Start an in-flight refresh on Tab A; Tab B purges pull:acme/web#71 mid-flight -> Tab A MUST NOT resurrect it!
    holdPrRefresh = true
    const inflight = refreshPull(true)
    await vi.waitFor(() => expect(enteredPrRefresh).toBe(true))
    await wB.remove('view', 'pull:acme/web#71')
    prRefreshGate.open()
    expect(await inflight).toBe(false)
    expect(pull.value).toBeNull()
    expect(problem.value).toBe('Not found')
    expect(await wA.get('view', 'pull:acme/web#71')).toBeUndefined()
    openPull.value = null

    // 2. Peer removal of a settled comparison sets problem (never stuck loading with problem: null)!
    const compGhA = makeCompareClient(wA)
    client.value = compGhA
    openCompare.value = { repo: 'acme/web', base: 'main', head: 'settled-feat' }
    await vi.waitFor(() => expect(comparison.value?.headOid).toBe(OID_H1))
    await wB.remove('view', 'pull:acme/web/compare/main...settled-feat')
    await vi.waitFor(() => expect(comparison.value).toBeNull())
    expect(problem.value).toBe('Not found')
    openCompare.value = null

    // 3. Branch CheckRuns popover clears immediately when peer removes `commitChecks:acme/web@${OID_H1}`!
    repos.value = new Map([['R1', { id: 'R1', fullName: 'acme/web' } as Repo]])
    const brChecksGh = {
      request: vi.fn().mockResolvedValue({
        data: {
          repository: {
            object: {
              id: 'CB1',
              statusCheckRollup: {
                contexts: {
                  totalCount: 1,
                  nodes: [
                    {
                      kind: 'CheckRun',
                      name: 'Private branch CI',
                      status: 'COMPLETED',
                      conclusion: 'SUCCESS',
                      detailsUrl: null,
                    },
                  ],
                },
              },
            },
          },
        },
        errors: [],
      }),
    } as unknown as GitHub
    attachWarm(brChecksGh, wA)
    client.value = brChecksGh
    const branchItem = {
      id: 'branch acme/web feat',
      kind: 'branch' as const,
      branch: 'feat',
      head: OID_H1,
      repoId: 'R1',
      number: null,
      title: 'feat',
      url: '',
      state: 'open' as const,
      notPlanned: false,
      author: null,
      assignees: [],
      labels: [],
      comments: 0,
      createdAt: '2026-11-25T10:00:00Z',
      updatedAt: '2026-11-25T10:00:00Z',
      review: null,
      checks: 'success' as const,
      merge: null,
      diff: null,
    }
    const brWrapper = mount(CheckRuns, { props: { item: branchItem }, global: { plugins: [i18n] } })
    try {
      await vi.waitFor(() => expect(brWrapper.text()).toContain('Private branch CI'))
      await wB.remove('view', `commitChecks:acme/web@${OID_H1}`)
      await vi.waitFor(() => expect(brWrapper.text()).not.toContain('Private branch CI'))
    } finally {
      brWrapper.unmount()
      client.value = null
      repos.value = new Map()
      wA.close()
      wB.close()
      await deleteWarm(id)
    }
  })

  it('clears pooled PR checks on list refusal, broadcasts cold PR refusals, guards compare pickers, and tracks branch head in CheckRuns', async () => {
    const id = 'round7-flows'
    await deleteWarm(id)
    const wA = openWarm(id, 'tok')
    const wB = openWarm(id, 'tok')

    const makePrRaw = (num: number, headOid: string, updatedAt: string, checksState: 'SUCCESS' | 'FAILURE') => ({
      id: `P${num}`,
      number: num,
      title: `PR #${num}`,
      url: `https://github.com/acme/web/pull/${num}`,
      state: 'OPEN',
      isDraft: false,
      bodyHTML: '',
      author: { login: 'ali', avatarUrl: '' },
      authorAssociation: 'MEMBER',
      createdAt: '2026-11-25T09:00:00Z',
      updatedAt,
      baseRefName: 'main',
      headRefName: 'feat',
      baseRefOid: OID_BASE,
      headRefOid: headOid,
      headRepositoryOwner: { login: 'acme' },
      isCrossRepository: false,
      additions: 1,
      deletions: 0,
      changedFiles: 1,
      reviewDecision: null,
      mergeable: 'MERGEABLE',
      mergeStateStatus: 'CLEAN',
      labels: { nodes: [] },
      assignees: { nodes: [] },
      reviewRequests: { nodes: [] },
      latestOpinionatedReviews: { nodes: [] },
      headCommit: { nodes: [{ commit: { oid: headOid, statusCheckRollup: { state: checksState } } }] },
      commits: {
        totalCount: 1,
        pageInfo: { hasNextPage: false, endCursor: null },
        nodes: [
          {
            commit: {
              oid: headOid,
              abbreviatedOid: headOid.slice(0, 7),
              messageHeadline: 'c1',
              messageBody: '',
              committedDate: '2026-11-25T09:00:00Z',
              author: { name: 'Ali', avatarUrl: '', user: { login: 'ali' } },
              statusCheckRollup: { state: checksState },
              parents: { nodes: [{ oid: OID_BASE }] },
            },
          },
        ],
      },
      files: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
      timelineItems: { totalCount: 0, pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
      reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
      stack: null,
    })

    // 1. List-popover FORBIDDEN refusal clears pooled PR session runs AND IDB checks so reopening PR never shows private runs.
    let checks81Mode: 'ok' | 'forbidden' = 'ok'
    const gh81 = {
      request: vi.fn(async (query: string) => {
        if (query.includes('statusCheckRollup { contexts')) {
          if (checks81Mode === 'forbidden')
            return { data: { node: null }, errors: [{ type: 'FORBIDDEN', message: 'Denied' }] }
          return {
            data: {
              node: {
                commits: {
                  nodes: [
                    {
                      commit: {
                        id: 'C81',
                        oid: OID_H1,
                        statusCheckRollup: {
                          contexts: {
                            totalCount: 1,
                            nodes: [
                              {
                                kind: 'CheckRun',
                                name: 'Private deployment CI',
                                status: 'COMPLETED',
                                conclusion: 'SUCCESS',
                                detailsUrl: null,
                              },
                            ],
                          },
                        },
                      },
                    },
                  ],
                },
              },
            },
            errors: [],
          }
        }
        return {
          data: { repository: { pullRequest: makePrRaw(81, OID_H1, '2026-11-25T10:00:00Z', 'SUCCESS') } },
          errors: [],
        }
      }),
      query: vi.fn().mockResolvedValue({ repository: {} }),
      rest: vi.fn().mockResolvedValue({ merge_base_commit: { sha: OID_BASE }, files: [] }),
      first() {
        return this
      },
    } as unknown as GitHub
    attachWarm(gh81, wA)
    client.value = gh81
    openPull.value = { repo: 'acme/web', number: 81 }
    await vi.waitFor(() => expect(runs.value?.runs[0].name).toBe('Private deployment CI'))
    // Return to list (PR stays in warm session pool).
    openPull.value = null
    await flushPromises()
    // List popover receives FORBIDDEN on checks:P81.
    checks81Mode = 'forbidden'
    await expect(
      readCheckRuns(gh81, { id: 'P81', updatedAt: '2026-11-25T10:00:00Z', checks: 'success' }, true),
    ).rejects.toThrow()
    await new Promise((resolve) => setTimeout(resolve, 25))
    expect(await wA.get('view', 'checks:P81')).toBeUndefined()
    // Reopen PR #81 immediately (within rapid-step window) -> MUST NOT show Private deployment CI!
    openPull.value = { repo: 'acme/web', number: 81 }
    await flushPromises()
    expect(runs.value).toBeNull()
    openPull.value = null
    await flushPromises()

    // Delayed H1 NOT_FOUND check refusal on Tab A must NEVER overwrite H2 PR snapshot or H2 checks saved by Tab B!
    const h1ChecksGate = held()
    let enteredH1Checks = false
    const gh82 = {
      request: vi.fn(async (query: string) => {
        if (query.includes('statusCheckRollup { contexts')) {
          enteredH1Checks = true
          await h1ChecksGate.promise
          return { data: { node: null }, errors: [{ type: 'NOT_FOUND', message: 'Old head gone' }] }
        }
        return {
          data: { repository: { pullRequest: makePrRaw(82, OID_H1, '2026-11-25T10:00:00Z', 'FAILURE') } },
          errors: [],
        }
      }),
      query: vi.fn().mockResolvedValue({ repository: {} }),
      rest: vi.fn().mockResolvedValue({ merge_base_commit: { sha: OID_BASE }, files: [] }),
      first() {
        return this
      },
    } as unknown as GitHub
    attachWarm(gh82, wA)
    client.value = gh82
    openPull.value = { repo: 'acme/web', number: 82 }
    await vi.waitFor(() => expect(enteredH1Checks).toBe(true))
    // Peer Tab B saves H2 (same updatedAt!) and H2 checks while Tab A's H1 checks are in flight.
    const h2Now = performance.timeOrigin + performance.now() + 100
    await wB.set('view', 'pull:acme/web#82', {
      subject: {
        ref: { repo: 'acme/web', number: 82 },
        id: 'P82',
        headOid: OID_H2,
        baseOid: OID_BASE,
        updatedAt: '2026-11-25T10:00:00Z',
        checks: 'success',
      },
      savedAt: Date.now() + 100,
      order: h2Now,
    })
    await wB.set('view', 'checks:P82', {
      runs: { runs: [{ name: 'Success on H2', detail: null, state: 'success', url: null }], unread: 0 },
      key: `${OID_H2} 2026-11-25T10:00:00Z success`,
      headOid: OID_H2,
      savedAt: Date.now() + 100,
      startedAt: Date.now() + 100,
      order: h2Now,
    })
    h1ChecksGate.open()
    await flushPromises()
    await new Promise((resolve) => setTimeout(resolve, 25))
    const snap82 = await wB.get<{ subject: { headOid: string } }>('view', 'pull:acme/web#82')
    const checks82 = await wB.get<{ runs: { runs: { name: string }[] } }>('view', 'checks:P82')
    expect(snap82?.subject.headOid).toBe(OID_H2)
    expect(checks82?.runs.runs[0].name).toBe('Success on H2')
    openPull.value = null
    await flushPromises()

    // 2. Cold PR refusal notifies peers AND peer removal cancels an in-flight cold open().
    const peerRemovals: string[] = []
    wB.onRemove((kind, name, fromPeer) => {
      if (fromPeer) peerRemovals.push(`${kind}:${name}`)
    })
    const ghColdFail = {
      request: vi.fn().mockRejectedValue(new GitHubError('Forbidden', 'auth')),
      query: vi.fn(),
      rest: vi.fn(),
      first() {
        return this
      },
    } as unknown as GitHub
    attachWarm(ghColdFail, wA)
    client.value = ghColdFail
    openPull.value = { repo: 'acme/web', number: 83 }
    await vi.waitFor(() => expect(problem.value).toBe('Forbidden'))
    await vi.waitFor(() => expect(peerRemovals).toContain('view:pull:acme/web#83'))
    openPull.value = null
    await flushPromises()

    const coldGate = held()
    let enteredCold = false
    const ghColdHold = {
      request: vi.fn(async () => {
        enteredCold = true
        await coldGate.promise
        return {
          data: { repository: { pullRequest: makePrRaw(84, OID_H1, '2026-11-25T10:00:00Z', 'SUCCESS') } },
          errors: [],
        }
      }),
      query: vi.fn().mockResolvedValue({ repository: {} }),
      rest: vi.fn().mockResolvedValue({ merge_base_commit: { sha: OID_BASE }, files: [] }),
      first() {
        return this
      },
    } as unknown as GitHub
    attachWarm(ghColdHold, wA)
    client.value = ghColdHold
    openPull.value = { repo: 'acme/web', number: 84 }
    await vi.waitFor(() => expect(enteredCold).toBe(true))
    await wB.remove('view', 'pull:acme/web#84')
    coldGate.open()
    await flushPromises()
    await new Promise((resolve) => setTimeout(resolve, 25))
    expect(pull.value).toBeNull()
    expect(problem.value).toBe('Not found')
    expect(await wA.get('view', 'pull:acme/web#84')).toBeUndefined()
    openPull.value = null
    await flushPromises()

    // 3. Compare branch picker cancels pending first read on peer HTTP 403 AND clears an already-loaded picker.
    const branchGate = held()
    let enteredBranches = false
    const ghBranchHold = {
      request: vi.fn(async () => {
        enteredBranches = true
        await branchGate.promise
        return {
          data: {
            repository: {
              defaultBranchRef: { name: 'main' },
              refs: {
                totalCount: 1,
                nodes: [
                  {
                    name: 'private-launch',
                    target: {
                      committedDate: '2026-11-25T10:00:00Z',
                      author: { name: 'Ali', avatarUrl: '', user: null },
                    },
                  },
                ],
              },
            },
          },
          errors: [],
        }
      }),
      query: vi.fn(),
      rest: vi.fn(),
      restKept: vi.fn().mockResolvedValue([]),
      first() {
        return this
      },
    } as unknown as GitHub
    attachWarm(ghBranchHold, wA)
    client.value = ghBranchHold
    openCompare.value = { repo: 'acme/secret', base: null, head: null }
    await vi.waitFor(() => expect(enteredBranches).toBe(true))
    await wB.remove('view', 'branches:acme/secret')
    branchGate.open()
    await flushPromises()
    await new Promise((resolve) => setTimeout(resolve, 25))
    expect(branches.value).toBe('failed')
    expect(await wA.get('view', 'branches:acme/secret')).toBeUndefined()
    openCompare.value = null
    await flushPromises()

    // Already-loaded compare picker clears immediately on peer removal.
    const ghBranchLoaded = {
      request: vi.fn().mockResolvedValue({
        data: {
          repository: {
            defaultBranchRef: { name: 'main' },
            refs: {
              totalCount: 1,
              nodes: [
                {
                  name: 'private-launch',
                  target: { committedDate: '2026-11-25T10:00:00Z', author: { name: 'Ali', avatarUrl: '', user: null } },
                },
              ],
            },
          },
        },
        errors: [],
      }),
      query: vi.fn(),
      rest: vi.fn(),
      restKept: vi.fn().mockResolvedValue([]),
      first() {
        return this
      },
    } as unknown as GitHub
    attachWarm(ghBranchLoaded, wA)
    client.value = ghBranchLoaded
    openCompare.value = { repo: 'acme/secret2', base: null, head: null }
    await vi.waitFor(() => expect(branches.value !== null && branches.value !== 'failed').toBe(true))
    await wB.remove('view', 'branches:acme/secret2')
    await vi.waitFor(() => expect(branches.value).toBe('failed'))
    openCompare.value = null
    await flushPromises()

    // 4. Mounted branch CheckRuns popover reacts to `item.head` changes even when `updatedAt` and `checks` stay identical.
    repos.value = new Map([['R7', { id: 'R7', fullName: 'acme/web' } as Repo]])
    const requestedOids: string[] = []
    const ghHeadWatch = {
      request: vi.fn(async (_q: string, vars: { oid: string }) => {
        requestedOids.push(vars.oid)
        const label = vars.oid === OID_H1 ? 'CI on H1' : 'CI on H2'
        return {
          data: {
            repository: {
              object: {
                id: `C_${vars.oid}`,
                statusCheckRollup: {
                  contexts: {
                    totalCount: 1,
                    nodes: [
                      {
                        kind: 'CheckRun',
                        name: label,
                        status: 'COMPLETED',
                        conclusion: 'SUCCESS',
                        detailsUrl: null,
                      },
                    ],
                  },
                },
              },
            },
          },
          errors: [],
        }
      }),
    } as unknown as GitHub
    attachWarm(ghHeadWatch, wA)
    client.value = ghHeadWatch
    const baseBranch = {
      id: 'branch acme/web collab',
      kind: 'branch' as const,
      branch: 'collab',
      head: OID_H1,
      repoId: 'R7',
      number: null,
      title: 'collab',
      url: '',
      state: 'open' as const,
      notPlanned: false,
      author: null,
      assignees: [],
      labels: [],
      comments: 0,
      createdAt: '2026-11-25T10:00:00Z',
      updatedAt: '2026-11-25T10:00:00Z',
      review: null,
      checks: 'success' as const,
      merge: null,
      diff: null,
    }
    const wrapper = mount(CheckRuns, { props: { item: baseBranch }, global: { plugins: [i18n] } })
    try {
      await vi.waitFor(() => expect(wrapper.text()).toContain('CI on H1'))
      await wrapper.setProps({ item: { ...baseBranch, head: OID_H2 } })
      await vi.waitFor(() => expect(wrapper.text()).toContain('CI on H2'))
      expect(wrapper.text()).not.toContain('CI on H1')
      expect(requestedOids).toEqual([OID_H1, OID_H2])
    } finally {
      wrapper.unmount()
      client.value = null
      repos.value = new Map()
      wA.close()
      wB.close()
      await deleteWarm(id)
    }
  })

  it('rejects incompatible cached checks after a same-commit rerun failure and flags refreshFailed when retained checks fail to revalidate', async () => {
    const id = 'round8-incompatible-checks-reload'
    await deleteWarm(id)
    const w1 = openWarm(id, 'tok')

    // 1. PR page: cache passing checks on H1, then CI reruns and fails while detailed checks return HTTP 503.
    let prChecksState: 'SUCCESS' | 'FAILURE' = 'SUCCESS'
    let checksDown = false
    const makePrClient = (warm: ReturnType<typeof openWarm>) => {
      const gh = {
        request: vi.fn(async (query: string) => {
          if (query.includes('statusCheckRollup { contexts')) {
            if (checksDown) throw new GitHubError('Service Unavailable', 'server')
            return {
              data: {
                node: {
                  commits: {
                    nodes: [
                      {
                        commit: {
                          id: 'C88',
                          oid: OID_H1,
                          statusCheckRollup: {
                            contexts: {
                              totalCount: 1,
                              nodes: [
                                {
                                  kind: 'CheckRun',
                                  name: prChecksState === 'SUCCESS' ? 'passing-ci' : 'failing-ci',
                                  status: 'COMPLETED',
                                  conclusion: prChecksState,
                                  detailsUrl: null,
                                },
                              ],
                            },
                          },
                        },
                      },
                    ],
                  },
                },
              },
              errors: [],
            }
          }
          return {
            data: {
              repository: {
                pullRequest: {
                  id: 'P88',
                  number: 88,
                  title: 'PR #88',
                  url: 'https://github.com/acme/web/pull/88',
                  state: 'OPEN',
                  isDraft: false,
                  bodyHTML: '',
                  author: { login: 'ali', avatarUrl: '' },
                  authorAssociation: 'MEMBER',
                  createdAt: '2026-11-25T09:00:00Z',
                  updatedAt: '2026-11-25T10:00:00Z',
                  baseRefName: 'main',
                  headRefName: 'feat',
                  baseRefOid: OID_BASE,
                  headRefOid: OID_H1,
                  headRepositoryOwner: { login: 'acme' },
                  isCrossRepository: false,
                  additions: 1,
                  deletions: 0,
                  changedFiles: 1,
                  reviewDecision: null,
                  mergeable: 'MERGEABLE',
                  mergeStateStatus: 'CLEAN',
                  labels: { nodes: [] },
                  assignees: { nodes: [] },
                  reviewRequests: { nodes: [] },
                  latestOpinionatedReviews: { nodes: [] },
                  headCommit: { nodes: [{ commit: { oid: OID_H1, statusCheckRollup: { state: prChecksState } } }] },
                  commits: {
                    totalCount: 1,
                    pageInfo: { hasNextPage: false, endCursor: null },
                    nodes: [
                      {
                        commit: {
                          oid: OID_H1,
                          abbreviatedOid: OID_H1.slice(0, 7),
                          messageHeadline: 'c1',
                          messageBody: '',
                          committedDate: '2026-11-25T09:00:00Z',
                          author: { name: 'Ali', avatarUrl: '', user: { login: 'ali' } },
                          statusCheckRollup: { state: prChecksState },
                          parents: { nodes: [{ oid: OID_BASE }] },
                        },
                      },
                    ],
                  },
                  files: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
                  timelineItems: { totalCount: 0, pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
                  reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
                  stack: null,
                },
              },
            },
            errors: [],
          }
        }),
        query: vi.fn().mockResolvedValue({ repository: {} }),
        rest: vi.fn().mockResolvedValue({ merge_base_commit: { sha: OID_BASE }, files: [] }),
        first() {
          return this
        },
      } as unknown as GitHub
      attachWarm(gh, warm)
      return gh
    }

    client.value = makePrClient(w1)
    openPull.value = { repo: 'acme/web', number: 88 }
    await vi.waitFor(() => expect(runs.value?.runs[0].name).toBe('passing-ci'))
    expect(runsState.value).toBe('ready')

    // Same-status transient 503 during force refresh retains compatible checks AND flags refreshFailed!
    checksDown = true
    await refreshPull(true)
    await vi.waitFor(() => expect(refreshFailed.value).toBe(true))
    expect(runs.value?.runs[0].name).toBe('passing-ci')

    // Rerun fails on the SAME commit while detailed checks remain 503 -> saves failure snapshot, clears passing runs.
    prChecksState = 'FAILURE'
    await refreshPull(true)
    await vi.waitFor(() => expect(runsState.value).toBe('failed'))
    expect(runs.value).toBeNull()

    // Reload on a fresh client while checks endpoint is STILL 503 -> MUST NOT hydrate old 'passing-ci'!
    openPull.value = null
    await flushPromises()
    w1.close()
    const w2 = openWarm(id, 'tok')
    client.value = makePrClient(w2)
    openPull.value = { repo: 'acme/web', number: 88 }
    await vi.waitFor(() => expect(runsState.value).toBe('failed'))
    expect(runs.value).toBeNull()
    openPull.value = null
    await flushPromises()

    // 2. Comparison page: same scenario (passing -> rerun failure + 503 -> reload must NOT show passing checks).
    let compChecksState: 'SUCCESS' | 'FAILURE' = 'SUCCESS'
    let compChecksDown = false
    const makeCompClient = (warm: ReturnType<typeof openWarm>) => {
      const gh = {
        request: vi.fn(async (query: string) => {
          if (query.includes('statusCheckRollup { contexts')) {
            if (compChecksDown) throw new GitHubError('Service Unavailable', 'server')
            return {
              data: {
                repository: {
                  object: {
                    id: 'CC88',
                    statusCheckRollup: {
                      contexts: {
                        totalCount: 1,
                        nodes: [
                          {
                            kind: 'CheckRun',
                            name: 'comp-passing',
                            status: 'COMPLETED',
                            conclusion: 'SUCCESS',
                            detailsUrl: null,
                          },
                        ],
                      },
                    },
                  },
                },
              },
              errors: [],
            }
          }
          return {
            data: {
              repository: {
                defaultBranchRef: { name: 'main' },
                refs: { totalCount: 0, nodes: [] },
                ref: {
                  target: { oid: OID_BASE },
                  compare: {
                    status: 'AHEAD',
                    behindBy: 0,
                    headTarget: { oid: OID_H1, statusCheckRollup: { state: compChecksState } },
                    commits: {
                      totalCount: 1,
                      pageInfo: { hasPreviousPage: false, startCursor: null },
                      nodes: [
                        {
                          oid: OID_H1,
                          messageHeadline: 'c1',
                          messageBody: '',
                          committedDate: '2026-11-25T09:00:00Z',
                          url: 'https://github.com/acme/web/commit/' + OID_H1,
                          author: { name: 'Ali', user: { login: 'ali', avatarUrl: '' } },
                          statusCheckRollup: { state: compChecksState },
                          parents: { totalCount: 1, nodes: [{ oid: OID_BASE }] },
                        },
                      ],
                    },
                  },
                },
                pullRequests: { nodes: [] },
              },
            },
            errors: [],
          }
        }),
        query: vi.fn().mockResolvedValue({ repository: {} }),
        rest: vi.fn().mockResolvedValue({ merge_base_commit: { sha: OID_BASE }, files: [] }),
        restKept: vi.fn().mockResolvedValue([]),
        first() {
          return this
        },
      } as unknown as GitHub
      attachWarm(gh, warm)
      return gh
    }

    client.value = makeCompClient(w2)
    openCompare.value = { repo: 'acme/web', base: 'main', head: 'rerun-feat' }
    await vi.waitFor(() => expect(runs.value?.runs[0].name).toBe('comp-passing'))
    compChecksState = 'FAILURE'
    compChecksDown = true
    await refreshPull(true)
    await vi.waitFor(() => expect(runsState.value).toBe('failed'))

    // Reload comparison on fresh handle while checks endpoint is still 503 -> MUST NOT hydrate 'comp-passing'!
    openCompare.value = null
    await flushPromises()
    w2.close()
    const w3 = openWarm(id, 'tok')
    client.value = makeCompClient(w3)
    openCompare.value = { repo: 'acme/web', base: 'main', head: 'rerun-feat' }
    await vi.waitFor(() => expect(runsState.value).toBe('failed'))
    expect(runs.value).toBeNull()

    openCompare.value = null
    client.value = null
    await flushPromises()
    w3.close()
    await deleteWarm(id)
  })

  it('loads rebased commits with bounded 4-way concurrency, propagates intermediate blob OIDs, cancels on scroll/purge/reset, recovers partial 502s, prioritizes commitTick, and reloads in 0 calls', async () => {
    const id = 'concurrent-rebased-commits'
    await deleteWarm(id)
    const BASE = hex40('a000', 0)
    const C = Array.from({ length: 10 }, (_, i) => hex40('c100', i + 1))
    const SHARED_BLOB = (i: number) => hex40('b100', i + 1)
    const ADDED_BLOB_3 = hex40('b200', 3)
    const ADDED_BLOB_4 = hex40('b200', 4)
    const GONE_BLOB_BASE = hex40('b300', 0)
    const LATE_BLOB_BASE = hex40('b400', 0)
    const LATE_BLOB_6 = hex40('b400', 6)

    // Per-commit diff map for a 10-commit rebased PR:
    // - Each commit C[i] modifies its own file `file-${i}.ts` (viewed on GitHub)
    // - C[2] adds `shared.ts` (ADDED_BLOB_3); C[3] modifies `shared.ts` (ADDED_BLOB_4, head) -> C[2]'s shared.ts is
    //   superseded, and C[3]'s oldAt `C[2]:shared.ts` MUST be resolved via recordRangeVersions (0 readVersions query!)
    // - C[4] removes `gone.ts` (GONE_BLOB_BASE)
    // - C[5] modifies `late.ts` (never touched in C[0..4], so C[4]:late.ts MUST be queried via readVersions!)
    const filesForRange = (base: string, head: string) => {
      if (base === BASE && head === prCommits.at(-1)) {
        return [
          ...Array.from({ length: prCommits.length }, (_, i) => ({
            filename: `file-${i}.ts`,
            status: 'added',
            additions: 2,
            deletions: 0,
            sha: SHARED_BLOB(i),
            patch: `@@ -0,0 +1 @@\n+f${i}`,
          })),
          {
            filename: 'shared.ts',
            status: 'added',
            additions: 3,
            deletions: 0,
            sha: ADDED_BLOB_4,
            patch: '@@ -0,0 +1 @@\n+a4',
          },
          {
            filename: 'gone.ts',
            status: 'removed',
            additions: 0,
            deletions: 2,
            sha: GONE_BLOB_BASE,
            patch: '@@ -1 +0,0 @@\n-g',
          },
          {
            filename: 'late.ts',
            status: 'modified',
            additions: 1,
            deletions: 1,
            sha: LATE_BLOB_6,
            patch: '@@ -1 +1 @@\n+l6',
          },
        ]
      }
      const idx = prCommits.indexOf(head)
      const list = [
        {
          filename: `file-${Math.max(0, idx)}.ts`,
          status: 'added',
          additions: 2,
          deletions: 0,
          sha: SHARED_BLOB(Math.max(0, idx)),
          patch: `@@ -0,0 +1 @@\n+f${idx}`,
        },
      ]
      if (idx === 2)
        list.push({
          filename: 'shared.ts',
          status: 'added',
          additions: 2,
          deletions: 0,
          sha: ADDED_BLOB_3,
          patch: '@@ -0,0 +1 @@\n+a3',
        })
      if (idx === 3)
        list.push({
          filename: 'shared.ts',
          status: 'modified',
          additions: 1,
          deletions: 0,
          sha: ADDED_BLOB_4,
          patch: '@@ -1 +1 @@\n+a4',
        })
      if (idx === 4)
        list.push({
          filename: 'gone.ts',
          status: 'removed',
          additions: 0,
          deletions: 2,
          sha: GONE_BLOB_BASE,
          patch: '@@ -1 +0,0 @@\n-g',
        })
      if (idx === 5)
        list.push({
          filename: 'late.ts',
          status: 'modified',
          additions: 1,
          deletions: 1,
          sha: LATE_BLOB_6,
          patch: '@@ -1 +1 @@\n+l6',
        })
      return list
    }

    let inFlightRanges = 0
    let maxInFlightRanges = 0
    const startedRanges: string[] = []
    const versionQueries: string[] = []
    let failRange: string | null = null
    const rangeDelays = new Map<string, number>()
    const rangeGates = new Map<string, ReturnType<typeof held>>()
    let prCommits = C

    const origFetch = globalThis.fetch
    const installFetch = () => {
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
        const path = url.replace('https://api.github.com', '')
        if (path.includes('/compare/')) {
          const [base, head] = path.split('/compare/')[1].split('?')[0].split('...')
          const rangeKey = `${base}..${head}`
          const isPerCommit = !(base === BASE && head === prCommits.at(-1))
          if (isPerCommit) {
            startedRanges.push(rangeKey)
            inFlightRanges++
            if (inFlightRanges > maxInFlightRanges) maxInFlightRanges = inFlightRanges
          }
          try {
            const gate = rangeGates.get(rangeKey)
            if (gate) await gate.promise
            const delay = rangeDelays.get(rangeKey) ?? (isPerCommit ? 20 : 1)
            await new Promise((r) => setTimeout(r, delay))
            if (failRange === rangeKey) return new Response('Bad Gateway', { status: 502 })
            return new Response(
              JSON.stringify({ merge_base_commit: { sha: base }, files: filesForRange(base, head) }),
              { status: 200, headers: { 'content-type': 'application/json' } },
            )
          } finally {
            if (isPerCommit) inFlightRanges--
          }
        }
        const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
          query: string
          variables?: Record<string, unknown>
        }
        const q = body.query ?? ''
        const vars = body.variables ?? {}
        if (q.includes('pullRequest(number:')) {
          const num = Number(vars.number ?? 91)
          return new Response(
            JSON.stringify({ data: { repository: { pullRequest: makeRebasedPr(num, prCommits, BASE) } } }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          )
        }
        if (q.includes('statusCheckRollup { contexts')) {
          return new Response(
            JSON.stringify({
              data: {
                node: {
                  commits: {
                    nodes: [
                      {
                        commit: {
                          id: 'CR1',
                          oid: prCommits.at(-1),
                          statusCheckRollup: { contexts: { totalCount: 0, nodes: [] } },
                        },
                      },
                    ],
                  },
                },
              },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          )
        }
        if (q.includes('f0: object(expression:')) {
          const isVersionOnly = !q.includes('text') && !q.includes('... on Tree')
          const repoOut: Record<string, unknown> = {}
          let i = 0
          while (`e${i}` in vars) {
            const expr = String(vars[`e${i}`])
            if (isVersionOnly) versionQueries.push(expr)
            const [commit, filePath] = expr.split(':')
            if (q.includes('... on Tree')) {
              repoOut[`f${i}`] = { entries: [] }
            } else if (filePath === '.gitattributes') {
              repoOut[`f${i}`] = null
            } else if (filePath.startsWith('file-')) {
              const fIdx = Number(filePath.slice(5, -3))
              const oid = commit === BASE ? null : SHARED_BLOB(fIdx)
              repoOut[`f${i}`] = oid
                ? { oid, text: `f${fIdx}\n`, isBinary: false, byteSize: 3, isTruncated: false }
                : null
            } else if (filePath === 'shared.ts') {
              const oid = commit === prCommits[2] ? ADDED_BLOB_3 : commit === prCommits[3] ? ADDED_BLOB_4 : null
              repoOut[`f${i}`] = oid ? { oid, text: 'a\n', isBinary: false, byteSize: 2, isTruncated: false } : null
            } else if (filePath === 'gone.ts') {
              repoOut[`f${i}`] =
                commit === BASE || (prCommits.includes(commit) && prCommits.indexOf(commit) < 4)
                  ? { oid: GONE_BLOB_BASE, text: 'g\n', isBinary: false, byteSize: 2, isTruncated: false }
                  : null
            } else if (filePath === 'late.ts') {
              const oid = prCommits.indexOf(commit) >= 5 ? LATE_BLOB_6 : LATE_BLOB_BASE
              repoOut[`f${i}`] = { oid, text: 'l\n', isBinary: false, byteSize: 2, isTruncated: false }
            } else {
              repoOut[`f${i}`] = null
            }
            i++
          }
          return new Response(JSON.stringify({ data: { repository: repoOut } }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        }
        return new Response(JSON.stringify({ data: {} }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      })
    }

    const wA = openWarm(id, 'tok')
    const wB = openWarm(id, 'tok')
    try {
      installFetch()
      const ghA = createGitHub('tok', { warm: wA })
      client.value = ghA

      // 1. 10-commit rebased PR: out-of-order completion (C[3] faster than C[2]), bounded 4-way concurrency,
      //    and intermediate blob-OID propagation skipping GraphQL readVersions for shared.ts!
      rangeDelays.set(`${C[1]}..${C[2]}`, 45)
      rangeDelays.set(`${C[2]}..${C[3]}`, 5)
      commitsInSight.value = null
      commitsOnScreen.value = true
      openPull.value = { repo: 'acme/web', number: 91 }
      // 8 of 10 commits start from BASE/base and end at head VIEWED (`C[2]` and `C[3]` split `shared.ts` into two
      // intermediate steps: BASE->ADDED_BLOB_3 and ADDED_BLOB_3->ADDED_BLOB_4; `C[5]` needs readVersions for late.ts).
      await vi.waitFor(
        () => {
          expect(viewedWhole.value.commits.size).toBe(8)
          expect(viewedWhole.value.commits.has(C[5])).toBe(true)
        },
        { timeout: 10_000 },
      )
      expect(viewedWhole.value.commits.has(C[2])).toBe(false)
      expect(viewedWhole.value.commits.has(C[3])).toBe(false)
      expect(viewedWhole.value.commits.has(C[4])).toBe(true)

      // Must run concurrently up to COMMIT_CONCURRENCY (4), never serial (1) and never unbounded (>4)!
      expect(maxInFlightRanges).toBe(4)
      expect(startedRanges.length).toBe(10)
      // Intermediate blob `C[2]:shared.ts` (even though C[3] resolved BEFORE C[2]!) MUST NOT be queried via GraphQL!
      expect(versionQueries).not.toContain(`${C[2]}:shared.ts`)
      // Untouched-earlier file `C[4]:late.ts` (never touched in C[0..4]) MUST still be queried accurately!
      expect(versionQueries).toContain(`${C[4]}:late.ts`)
      // Ticking C[3] directly succeeds with ZERO extra readVersions calls because C[2]:shared.ts is already known!
      const vCountBefore = versionQueries.length
      expect(await commitTick(C[3])).toBe(true)
      expect(viewedWhole.value.commits.has(C[3])).toBe(true)
      expect(versionQueries.length).toBe(vCountBefore)

      // 2. Post-rebase reload on a fresh client + WarmCache handle -> 0 GitHub requests for all 10 commits!
      openPull.value = null
      commitsOnScreen.value = false
      await flushPromises()
      startedRanges.length = 0
      versionQueries.length = 0
      const wReload = openWarm(id, 'tok')
      try {
        client.value = createGitHub('tok', { warm: wReload })
        openPull.value = { repo: 'acme/web', number: 91 }
        await vi.waitFor(() => expect(pull.value?.ref.number).toBe(91))
        commitsOnScreen.value = true
        await vi.waitFor(() => expect(viewedWhole.value.commits.size).toBe(9), { timeout: 10_000 })
        expect(startedRanges).toEqual([])
        expect(versionQueries).toEqual([])
      } finally {
        openPull.value = null
        commitsOnScreen.value = false
        await flushPromises()
        wReload.close()
      }

      // 3. Partial 502 failure: C2[1] fails while other commits succeed; healthy 7 still show viewed,
      //    and next refresh retries ONLY C2[1] (1 REST call, not all 10)!
      const C2 = Array.from({ length: 10 }, (_, i) => hex40('c200', i + 1))
      prCommits = C2
      const failKey = `${C2[0]}..${C2[1]}`
      failRange = failKey
      startedRanges.length = 0
      rangeDelays.clear()
      client.value = createGitHub('tok', { warm: wA })
      openPull.value = { repo: 'acme/web', number: 92 }
      await vi.waitFor(() => expect(pull.value?.ref.number).toBe(92))
      commitsOnScreen.value = true
      await vi.waitFor(() => expect(viewedWhole.value.commits.size).toBe(7), { timeout: 10_000 })
      expect(viewedWhole.value.commits.has(C2[1])).toBe(false)
      // Recover on next refresh: ONLY the failed commit is requested again!
      failRange = null
      startedRanges.length = 0
      await refreshPull()
      await vi.waitFor(() => expect(viewedWhole.value.commits.size).toBe(8), { timeout: 10_000 })
      expect(startedRanges).toEqual([failKey])
      openPull.value = null
      commitsOnScreen.value = false
      await flushPromises()

      // 4. Scroll cancellation + peer purge cancellation + commitTick priority jump!
      const C3 = Array.from({ length: 10 }, (_, i) => hex40('c300', i + 1))
      prCommits = C3
      startedRanges.length = 0
      const g0 = held()
      const g1 = held()
      const g2 = held()
      const g3 = held()
      rangeGates.set(`${BASE}..${C3[0]}`, g0)
      rangeGates.set(`${C3[0]}..${C3[1]}`, g1)
      rangeGates.set(`${C3[1]}..${C3[2]}`, g2)
      rangeGates.set(`${C3[2]}..${C3[3]}`, g3)

      client.value = createGitHub('tok', { warm: wA })
      commitsInSight.value = new Set(C3.slice(0, 8))
      openPull.value = { repo: 'acme/web', number: 93 }
      await vi.waitFor(() => expect(pull.value?.ref.number).toBe(93))
      // Clear GitHub VIEWED so we can also test commitTick priority jump, then mark 1 file viewed so readCommits runs.
      setViewed(listedFiles.value, true)
      commitsOnScreen.value = true
      // Wait until the first 4 workers are in flight.
      await vi.waitFor(() => expect(startedRanges.length).toBe(4))
      // Click commitTick on C3[9] (not in sight!) while slots 0..3 are full -> enters gh.first() priority queue!
      const tickPromise = commitTick(C3[9])
      // Scroll sight to C3[8..9] (dropping C3[4..7] before they ever start!).
      commitsInSight.value = new Set([C3[8], C3[9]])
      g0.open()
      g1.open()
      g2.open()
      g3.open()
      await tickPromise
      await vi.waitFor(() => expect(startedRanges).toContain(`${C3[8]}..${C3[9]}`))
      await vi.waitFor(() => expect(startedRanges).toContain(`${C3[7]}..${C3[8]}`))
      // C3[4..7] MUST NEVER have been requested because scroll cancelled them before workers picked them up!
      expect(startedRanges).not.toContain(`${C3[3]}..${C3[4]}`)
      expect(startedRanges).not.toContain(`${C3[4]}..${C3[5]}`)
      expect(startedRanges).not.toContain(`${C3[5]}..${C3[6]}`)
      expect(startedRanges).not.toContain(`${C3[6]}..${C3[7]}`)
      // And C3[9] (clicked via gh.first()) jumped ahead of C3[8]!
      expect(startedRanges.indexOf(`${C3[8]}..${C3[9]}`)).toBeLessThan(startedRanges.indexOf(`${C3[7]}..${C3[8]}`))
      openPull.value = null
      commitsOnScreen.value = false
      await flushPromises()

      // 5. Peer purge mid-flight stops remaining workers immediately!
      const C4 = Array.from({ length: 10 }, (_, i) => hex40('c400', i + 1))
      prCommits = C4
      startedRanges.length = 0
      rangeGates.clear()
      const p0 = held()
      const p1 = held()
      const p2 = held()
      const p3 = held()
      rangeGates.set(`${BASE}..${C4[0]}`, p0)
      rangeGates.set(`${C4[0]}..${C4[1]}`, p1)
      rangeGates.set(`${C4[1]}..${C4[2]}`, p2)
      rangeGates.set(`${C4[2]}..${C4[3]}`, p3)
      commitsInSight.value = null
      openPull.value = { repo: 'acme/web', number: 94 }
      await vi.waitFor(() => expect(pull.value?.ref.number).toBe(94))
      commitsOnScreen.value = true
      await vi.waitFor(() => expect(startedRanges.length).toBe(4))
      await wB.remove('view', 'pull:acme/web#94')
      p0.open()
      p1.open()
      p2.open()
      p3.open()
      await flushPromises()
      await new Promise((r) => setTimeout(r, 30))
      // Remaining 6 commits C4[4..9] MUST NEVER have been requested after peer purge!
      expect(startedRanges.length).toBe(4)
      openPull.value = null
      commitsOnScreen.value = false
      await flushPromises()

      // 6. Overlapping scroll deduplication (`C5[0..5]` -> `C5[2..7]` while `C5[0..3]` are in flight):
      //    C5[2] and C5[3] MUST be deduplicated (requested once, never twice!).
      const C5 = Array.from({ length: 10 }, (_, i) => hex40('c500', i + 1))
      prCommits = C5
      startedRanges.length = 0
      rangeGates.clear()
      const s0 = held()
      const s1 = held()
      const s2 = held()
      const s3 = held()
      rangeGates.set(`${BASE}..${C5[0]}`, s0)
      rangeGates.set(`${C5[0]}..${C5[1]}`, s1)
      rangeGates.set(`${C5[1]}..${C5[2]}`, s2)
      rangeGates.set(`${C5[2]}..${C5[3]}`, s3)
      commitsInSight.value = new Set(C5.slice(0, 6))
      openPull.value = { repo: 'acme/web', number: 95 }
      await vi.waitFor(() => expect(pull.value?.ref.number).toBe(95))
      commitsOnScreen.value = true
      await vi.waitFor(() => expect(startedRanges.length).toBe(4))
      // Scroll overlapping window while C5[2..3] are still in flight.
      commitsInSight.value = new Set(C5.slice(2, 8))
      s0.open()
      s1.open()
      s2.open()
      s3.open()
      await vi.waitFor(() => expect(startedRanges).toContain(`${C5[6]}..${C5[7]}`), { timeout: 10_000 })
      await flushPromises()
      expect(startedRanges.filter((k) => k === `${C5[1]}..${C5[2]}`).length).toBe(1)
      expect(startedRanges.filter((k) => k === `${C5[2]}..${C5[3]}`).length).toBe(1)
      openPull.value = null
      commitsOnScreen.value = false
      await flushPromises()

      // 7. Navigating away to another PR mid-flight stops remaining workers and skips readVersions for the old PR!
      const C6 = Array.from({ length: 10 }, (_, i) => hex40('c600', i + 1))
      prCommits = C6
      startedRanges.length = 0
      versionQueries.length = 0
      rangeGates.clear()
      const n0 = held()
      const n1 = held()
      const n2 = held()
      const n3 = held()
      rangeGates.set(`${BASE}..${C6[0]}`, n0)
      rangeGates.set(`${C6[0]}..${C6[1]}`, n1)
      rangeGates.set(`${C6[1]}..${C6[2]}`, n2)
      rangeGates.set(`${C6[2]}..${C6[3]}`, n3)
      commitsInSight.value = null
      openPull.value = { repo: 'acme/web', number: 96 }
      await vi.waitFor(() => expect(pull.value?.ref.number).toBe(96))
      commitsOnScreen.value = true
      await vi.waitFor(() => expect(startedRanges.length).toBe(4))
      openPull.value = null
      commitsOnScreen.value = false
      n0.open()
      n1.open()
      n2.open()
      n3.open()
      await flushPromises()
      await new Promise((r) => setTimeout(r, 30))
      expect(startedRanges.length).toBe(4)
      expect(versionQueries).toEqual([])

      // 8. Workspace reset (`wA.clear()`) mid-flight halts remaining workers immediately!
      const C7 = Array.from({ length: 10 }, (_, i) => hex40('c700', i + 1))
      prCommits = C7
      startedRanges.length = 0
      rangeGates.clear()
      const r0 = held()
      const r1 = held()
      const r2 = held()
      const r3 = held()
      rangeGates.set(`${BASE}..${C7[0]}`, r0)
      rangeGates.set(`${C7[0]}..${C7[1]}`, r1)
      rangeGates.set(`${C7[1]}..${C7[2]}`, r2)
      rangeGates.set(`${C7[2]}..${C7[3]}`, r3)
      openPull.value = { repo: 'acme/web', number: 97 }
      await vi.waitFor(() => expect(pull.value?.ref.number).toBe(97))
      commitsOnScreen.value = true
      await vi.waitFor(() => expect(startedRanges.length).toBe(4))
      await deleteWarm(id)
      r0.open()
      r1.open()
      r2.open()
      r3.open()
      await flushPromises()
      await new Promise((r) => setTimeout(r, 30))
      expect(startedRanges.length).toBe(4)
    } finally {
      globalThis.fetch = origFetch
      commitsOnScreen.value = false
      commitsInSight.value = null
      openPull.value = null
      client.value = null
      await flushPromises()
      wA.close()
      wB.close()
      await deleteWarm(id)
    }
  }, 15_000)
})
