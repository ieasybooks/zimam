import { IDBKeyRange, indexedDB } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { readOwnBranches } from '@/lib/branches'
import { cachedChanges, readAllTexts, readFiles, readListings, readRange, readTexts, readVersions } from '@/lib/changes'
import { peekCheckRuns, peekCheckRunsSync, peekCommitRuns, readCheckRuns, readCommitRuns } from '@/lib/checks'
import { readComparison } from '@/lib/compare'
import {
  commitProbes,
  createGitHub,
  discardProbes,
  ForbiddenError,
  GitHubError,
  NotFoundError,
  type GitHub,
} from '@/lib/github'
import { peekIssue, peekIssueSync, readIssue, readMoreComments } from '@/lib/issue'
import { readBlob, readFileAt } from '@/lib/media'
import { peekProfile, readProfile } from '@/lib/people'
import { readPull } from '@/lib/pull'
import { drawMarkdown, hasSignedUpload } from '@/lib/rendered'
import { contributionsOf } from '@/lib/sources'
import { attachWarm, deleteWarm, evictWarm, isImmutableOid, openWarm, resetWarmDb, tokenFingerprint } from '@/lib/warm'
import type { Item, Repo } from '@/types'

// jsdom has no IndexedDB.
Object.assign(globalThis, { indexedDB, IDBKeyRange })

const makeRawIssue = (state: string, title = 'Same title') => ({
  id: 'I8',
  url: 'https://github.com/acme/web/issues/8',
  title,
  state,
  stateReason: null,
  createdAt: '2026-11-01T00:00:00Z',
  lastEditedAt: null,
  authorAssociation: 'NONE',
  bodyHTML: '<p>same body</p>',
  author: null,
  labels: { nodes: [] },
  assignees: { nodes: [] },
  comments: {
    totalCount: 2,
    pageInfo: { hasNextPage: true, endCursor: 'cur1' },
    nodes: [
      {
        id: 'c1',
        url: '',
        createdAt: '2026-11-02T00:00:00Z',
        lastEditedAt: null,
        isMinimized: false,
        minimizedReason: null,
        authorAssociation: 'NONE',
        bodyHTML: '<p>c1</p>',
        author: null,
      },
    ],
  },
})

const makeCommit = (n: number, state: string | null) => ({
  oid: `c${n}`,
  abbreviatedOid: `c${n}`,
  messageHeadline: `Commit ${n}`,
  messageBody: '',
  committedDate: '2026-11-25T09:00:00Z',
  author: { name: 'Ali', avatarUrl: '', user: { login: 'ali' } },
  statusCheckRollup: state ? { state } : null,
  parents: { nodes: [{ oid: `c${n - 1}` }] },
})

const OID_A = 'a'.repeat(40)
const OID_B = 'b'.repeat(40)
const BLOB_1 = '1'.repeat(40)
const BLOB_2 = '2'.repeat(40)
const BLOB_3 = '3'.repeat(40)

const commitRunsAnswer = (conclusion: string) => ({
  data: {
    repository: {
      object: {
        id: 'C1',
        statusCheckRollup: {
          contexts: {
            totalCount: 1,
            nodes: [{ kind: 'CheckRun', name: 'ci', status: 'COMPLETED', conclusion, detailsUrl: null }],
          },
        },
      },
    },
  },
  errors: [],
})

const prRunsAnswer = (conclusion: string) => ({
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
})

const pagedTimelineNodes = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, i) =>
    from + i === 0
      ? {
          kind: 'PullRequestReview',
          id: 'REV1',
          url: '',
          author: null,
          authorAssociation: 'MEMBER',
          createdAt: '2026-11-25T09:00:00Z',
          submittedAt: '2026-11-25T09:00:00Z',
          lastEditedAt: null,
          bodyHTML: '<p>LGTM</p>',
          state: 'COMMENTED',
          isMinimized: false,
          minimizedReason: null,
        }
      : {
          kind: 'IssueComment',
          id: `CM${from + i}`,
          url: '',
          author: null,
          authorAssociation: 'NONE',
          createdAt: '2026-11-25T09:00:00Z',
          lastEditedAt: null,
          bodyHTML: '<p>c</p>',
          isMinimized: false,
          minimizedReason: null,
        },
  )

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } })

let seq = 0
const wsId = (label: string) => `warm-${label}-${++seq}`

beforeEach(() => {
  resetWarmDb()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('WarmCache primitives, isolation and eviction', () => {
  it('fingerprints tokens deterministically without exposing the raw token, and accepts only full Git OIDs', () => {
    const fp = tokenFingerprint('ghp_superSecretToken123456')
    expect(fp).toBe(tokenFingerprint('ghp_superSecretToken123456'))
    expect(fp).not.toBe(tokenFingerprint('ghp_differentToken123456'))
    expect(fp).not.toContain('superSecret')
    expect(isImmutableOid(OID_A)).toBe(true)
    expect(isImmutableOid('f'.repeat(64))).toBe(true)
    expect(isImmutableOid('main')).toBe(false)
    expect(isImmutableOid('abc1234')).toBe(false)
    expect(isImmutableOid('')).toBe(false)
  })

  it('persists entries across reloads, isolates workspaces and tokens, and clears on deleteWarm', async () => {
    const ws1 = wsId('iso1')
    const ws2 = wsId('iso2')

    const w1 = openWarm(ws1, 'token-alpha')
    await w1.set('git', 'k', { text: 'secret-a' })
    w1.close()

    // Simulated reload with same workspace and same token hits L2 IndexedDB.
    const w1Reload = openWarm(ws1, 'token-alpha')
    expect(await w1Reload.get('git', 'k')).toEqual({ text: 'secret-a' })

    // Different workspace cannot see it.
    const w2 = openWarm(ws2, 'token-alpha')
    expect(await w2.get('git', 'k')).toBeUndefined()

    // Same workspace with a rotated token cannot see old token's data and prunes it.
    const w1Rotated = openWarm(ws1, 'token-beta')
    expect(await w1Rotated.get('git', 'k')).toBeUndefined()
    await w1Rotated.set('git', 'k2', { text: 'secret-b' })

    // deleteWarm clears all data for ws1 and notifies open tabs via BroadcastChannel.
    const tab = openWarm(ws1, 'token-beta')
    expect(await tab.get('git', 'k2')).toEqual({ text: 'secret-b' })
    expect(tab.peek('git', 'k2')).toEqual({ text: 'secret-b' })
    await deleteWarm(ws1)
    await vi.waitFor(() => expect(tab.peek('git', 'k2')).toBeUndefined())

    const afterDelete = openWarm(ws1, 'token-beta')
    expect(await afterDelete.get('git', 'k2')).toBeUndefined()

    w1Reload.close()
    w2.close()
    w1Rotated.close()
    tab.close()
    afterDelete.close()
  })

  it('evicts oldest entries first by entry count and byte budget', async () => {
    const ws = wsId('evict')
    let now = 1_000_000
    vi.spyOn(Date, 'now').mockImplementation(() => (now += 1000))

    const w = openWarm(ws, 'tok')
    await w.set('view', 'old', 'x'.repeat(200), 1000)
    await w.set('view', 'mid', 'y'.repeat(200), 1000)
    await w.set('view', 'new', 'z'.repeat(200), 1000)
    w.close()

    // Cap at 2 entries: oldest ('old') is dropped, 'mid' and 'new' stay.
    await evictWarm('view', { entries: 2, bytes: 10_000 })
    const w2 = openWarm(ws, 'tok')
    expect(await w2.get('view', 'old')).toBeUndefined()
    expect(await w2.get('view', 'mid')).toBe('y'.repeat(200))
    expect(await w2.get('view', 'new')).toBe('z'.repeat(200))
    w2.close()

    // Cap at 1500 bytes: only the newest 1000-byte entry fits.
    await evictWarm('view', { entries: 10, bytes: 1500 })
    const w3 = openWarm(ws, 'tok')
    expect(await w3.get('view', 'mid')).toBeUndefined()
    expect(await w3.get('view', 'new')).toBe('z'.repeat(200))
    w3.close()
    await deleteWarm(ws)
  })

  it('stores metadata separately from payloads, detaches L1 values with plain(), and removes evicted payloads', async () => {
    const ws = wsId('split')
    const w = openWarm(ws, 'tok')
    const input = { nested: { count: 1 } }
    await w.set('view', 'item', input, 1000)
    // Mutating the caller's object must not corrupt L1 cache.
    input.nested.count = 99
    expect(w.peek('view', 'item')).toEqual({ nested: { count: 1 } })

    // Verify IndexedDB uses split `meta` and `values` stores so scans never deserialize payloads.
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('zimam-warm', 2)
      req.addEventListener('success', () => resolve(req.result))
      req.addEventListener('error', () => reject(req.error))
    })
    expect([...db.objectStoreNames].toSorted()).toEqual(['meta', 'values'])
    const key = `${w.scope}\0view\0item`
    const metaRow = await new Promise<Record<string, unknown> | undefined>((resolve) => {
      const tx = db.transaction('meta', 'readonly')
      const req = tx.objectStore('meta').get(key)
      tx.addEventListener('complete', () => resolve(req.result as Record<string, unknown> | undefined))
    })
    expect(metaRow).toBeDefined()
    expect('value' in metaRow!).toBe(false)

    // Evicting removes the entry from BOTH `meta` and `values`.
    await evictWarm('view', { entries: 0, bytes: 0 })
    const valRow = await new Promise<unknown>((resolve) => {
      const tx = db.transaction('values', 'readonly')
      const req = tx.objectStore('values').get(key)
      tx.addEventListener('complete', () => resolve(req.result))
    })
    expect(valRow).toBeUndefined()
    db.close()
    w.close()
    await deleteWarm(ws)
  })
})

describe('persistent HTTP conditional cache in createGitHub', () => {
  it('stages probe ETags until commitProbes, reverts on discardProbes, and persists after commit for free 304s', async () => {
    const ws = wsId('probe')
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response('[]', { status: 200, headers: { etag: '"e1"' } }))
      .mockResolvedValueOnce(new Response('[1]', { status: 200, headers: { etag: '"e2"' } }))
      .mockResolvedValueOnce(new Response('[1]', { status: 200, headers: { etag: '"e2"' } }))
      .mockResolvedValueOnce(new Response(null, { status: 304 }))
      .mockResolvedValueOnce(new Response('[2]', { status: 200, headers: { etag: '"e3"' } }))
    vi.stubGlobal('fetch', fetch)

    const w1 = openWarm(ws, 'tok')
    const gh1 = createGitHub('tok', { warm: w1 })
    expect(await gh1.probe('/orgs/acme/issues')).toBe('new')
    // Uncommitted probe ETag is NOT yet persisted to IndexedDB.
    expect(await w1.get('http', 'etag:/orgs/acme/issues')).toBeUndefined()
    await commitProbes(gh1)
    expect(await w1.get('http', 'etag:/orgs/acme/issues')).toBe('"e1"')

    // A changed probe that is discarded (e.g. search failed) reverts in-memory ETag and never persists `"e2"`.
    expect(await gh1.probe('/orgs/acme/issues')).toBe('changed')
    discardProbes(gh1)
    expect(await w1.get('http', 'etag:/orgs/acme/issues')).toBe('"e1"')
    // Next probe on same client sends `"e1"` again (not `"e2"`), then commits `"e2"`.
    expect(await gh1.probe('/orgs/acme/issues')).toBe('changed')
    await commitProbes(gh1)
    w1.close()

    // Fresh client after page reload immediately sends If-None-Match: "e2" and gets 304 'same'.
    const w2 = openWarm(ws, 'tok')
    const gh2 = createGitHub('tok', { warm: w2 })
    expect(await gh2.probe('/orgs/acme/issues')).toBe('same')
    expect(await gh2.probe('/orgs/acme/issues')).toBe('changed')
    expect(
      fetch.mock.calls.map(([, init]) => (init?.headers as Record<string, string> | undefined)?.['If-None-Match']),
    ).toEqual([undefined, '"e1"', '"e1"', '"e2"', '"e2"'])
    w2.close()
    await deleteWarm(ws)
  })

  it('persists restKept bodies and ETags across reloads and skips pagination on 304', async () => {
    const ws = wsId('restkept')
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(
        json([1, 2], 200, {
          etag: '"a1"',
          link: '<https://api.github.com/repos/acme/web/activity?page=2>; rel="next"',
        }),
      )
      .mockResolvedValueOnce(json([3], 200))
      .mockResolvedValueOnce(new Response(null, { status: 304 }))
    vi.stubGlobal('fetch', fetch)

    const w1 = openWarm(ws, 'tok')
    const gh1 = createGitHub('tok', { warm: w1 })
    expect(await gh1.restKept('/repos/acme/web/activity', Infinity)).toEqual([1, 2, 3])
    await new Promise((resolve) => setTimeout(resolve, 20))
    w1.close()

    // After reload: 1 conditional request gets 304 and returns all 3 items across both pages.
    const w2 = openWarm(ws, 'tok')
    const gh2 = createGitHub('tok', { warm: w2 })
    expect(await gh2.restKept('/repos/acme/web/activity', Infinity)).toEqual([1, 2, 3])
    expect(fetch).toHaveBeenCalledTimes(3)
    expect((fetch.mock.calls[2][1]?.headers as Record<string, string> | undefined)?.['If-None-Match']).toBe('"a1"')
    w2.close()
    await deleteWarm(ws)
  })
})

describe('immutable Git object caching', () => {
  it('caches readRange and readFiles across reloads for full OIDs, never for branch names', async () => {
    const ws = wsId('changes')
    const rest = vi.fn(async () => ({
      merge_base_commit: { sha: OID_A },
      files: [{ filename: 'a.ts', status: 'modified', additions: 2, deletions: 1, sha: BLOB_1 }],
    }))

    const w1 = openWarm(ws, 'tok')
    const gh1 = { rest } as unknown as GitHub
    attachWarm(gh1, w1)
    const first = await readFiles(gh1, {
      repo: 'acme/web',
      baseOid: OID_A,
      headOid: OID_B,
      pull: { number: 1, changedFiles: 1 },
    })
    expect(first.files).toHaveLength(1)
    expect(rest).toHaveBeenCalledTimes(1)
    await new Promise((resolve) => setTimeout(resolve, 20))
    w1.close()

    // After reload: 0 REST calls for the same immutable commit pair.
    const w2 = openWarm(ws, 'tok')
    const gh2 = { rest } as unknown as GitHub
    attachWarm(gh2, w2)
    const reloaded = await readRange(gh2, 'acme/web', OID_A, OID_B)
    expect(reloaded).toEqual(first)
    expect(rest).toHaveBeenCalledTimes(1)

    // Mutable branch names are NEVER cached as immutable.
    await readRange(gh2, 'acme/web', 'main', 'feat')
    await readRange(gh2, 'acme/web', 'main', 'feat')
    expect(rest).toHaveBeenCalledTimes(3)

    w2.close()
    await deleteWarm(ws)
  })

  it('deduplicates readTexts by content-addressed blob SHA across pushes, feeds readVersions, and caches listings', async () => {
    const ws = wsId('blobs')
    const askedTexts: string[][] = []
    const askedListings: string[][] = []
    const request = vi.fn(async (query: string, variables: Record<string, string>) => {
      const exprs = Object.entries(variables)
        .filter(([k]) => k.startsWith('e'))
        .map(([, v]) => v)
      if (query.includes('... on Tree')) {
        askedListings.push(exprs)
        return {
          data: {
            repository: Object.fromEntries(
              exprs.map((expr, i) => [
                `f${i}`,
                expr.endsWith('missing/') ? null : { entries: [{ name: 'package.json', type: 'blob' }] },
              ]),
            ),
          },
          errors: [],
        }
      }
      askedTexts.push(exprs)
      const data: Record<string, unknown> = {}
      exprs.forEach((expr, i) => {
        if (expr.endsWith('a.ts'))
          data[`f${i}`] = { oid: BLOB_1, text: 'const a = 1', isBinary: false, isTruncated: false, byteSize: 11 }
        else if (expr.endsWith('b.ts'))
          data[`f${i}`] = { oid: BLOB_2, text: 'const b = 2', isBinary: false, isTruncated: false, byteSize: 11 }
        else if (expr.endsWith('c.ts'))
          data[`f${i}`] = { oid: BLOB_3, text: 'const c = 3', isBinary: false, isTruncated: false, byteSize: 11 }
        else data[`f${i}`] = null
      })
      return { data: { repository: data }, errors: [] }
    })

    const w1 = openWarm(ws, 'tok')
    const gh1 = { request } as unknown as GitHub
    attachWarm(gh1, w1)

    // Initial read at OID_A: fetches a.ts, b.ts, gone.ts, and two folder listings.
    const initial = await readTexts(gh1, 'acme/web', [`${OID_A}:a.ts`, `${OID_A}:b.ts`, `${OID_A}:gone.ts`])
    expect(initial.map((f) => f.version)).toEqual([BLOB_1, BLOB_2, ''])
    const listings1 = await readListings(gh1, 'acme/web', [`${OID_A}:`, `${OID_A}:missing/`])
    expect(listings1.get(`${OID_A}:`)).toEqual({ files: ['package.json'], folders: [] })
    expect(listings1.get(`${OID_A}:missing/`)).toBeNull()
    await new Promise((resolve) => setTimeout(resolve, 20))
    w1.close()

    // Simulated reload + push to OID_B where a.ts and b.ts kept their exact blobs (BLOB_1, BLOB_2) and c.ts changed (BLOB_3).
    const w2 = openWarm(ws, 'tok')
    const gh2 = { request } as unknown as GitHub
    attachWarm(gh2, w2)
    const hints = new Map([
      [`${OID_B}:a.ts`, BLOB_1],
      [`${OID_B}:b.ts`, BLOB_2],
      [`${OID_B}:c.ts`, BLOB_3],
    ])
    const afterPush = await readTexts(gh2, 'acme/web', [`${OID_B}:a.ts`, `${OID_B}:b.ts`, `${OID_B}:c.ts`], hints)
    expect(afterPush).toEqual([
      { content: { text: 'const a = 1' }, version: BLOB_1 },
      { content: { text: 'const b = 2' }, version: BLOB_2 },
      { content: { text: 'const c = 3' }, version: BLOB_3 },
    ])
    // Only c.ts was asked of GitHub! a.ts and b.ts hit the content-addressed blob cache.
    expect(askedTexts).toEqual([[`${OID_A}:a.ts`, `${OID_A}:b.ts`, `${OID_A}:gone.ts`], [`${OID_B}:c.ts`]])

    // readVersions for already-read texts costs 0 GraphQL queries.
    const countBefore = request.mock.calls.length
    const vers = await readVersions(gh2, 'acme/web', [`${OID_A}:a.ts`, `${OID_A}:gone.ts`, `${OID_B}:a.ts`])
    expect(vers).toEqual(
      new Map([
        [`${OID_A}:a.ts`, BLOB_1],
        [`${OID_A}:gone.ts`, ''],
        [`${OID_B}:a.ts`, BLOB_1],
      ]),
    )
    // Cached listings (including null for missing folder) also cost 0 queries.
    const listings2 = await readListings(gh2, 'acme/web', [`${OID_A}:`, `${OID_A}:missing/`])
    expect(listings2.get(`${OID_A}:`)).toEqual({ files: ['package.json'], folders: [] })
    expect(listings2.get(`${OID_A}:missing/`)).toBeNull()
    expect(request).toHaveBeenCalledTimes(countBefore)
    expect(askedListings).toHaveLength(1)

    w2.close()
    await deleteWarm(ws)
  })
})

describe('media, markdown, profiles, check runs and contributions caching', () => {
  it('caches immutable images across reloads, never videos, and skips signed URLs in markdown', async () => {
    const ws = wsId('media-md')
    const raw = vi.fn(async () => new Blob([new Uint8Array([1, 2, 3, 4])]))
    const markdown = vi.fn(async (text: string) =>
      text.includes('signed')
        ? '<p><img src="https://private-user-images.githubusercontent.com/1/a.png?jwt=abc"></p>'
        : '<p>Hello</p>',
    )

    const w1 = openWarm(ws, 'tok')
    const gh1 = { raw, markdown } as unknown as GitHub
    attachWarm(gh1, w1)

    await readBlob(gh1, 'acme/web', BLOB_1, 'image/png')
    await readFileAt(gh1, 'acme/web', OID_A, 'docs/shot.png', 'image/png')
    await readBlob(gh1, 'acme/web', BLOB_2, 'video/mp4')
    await drawMarkdown(gh1, 'acme/web', '# Hello', BLOB_1)
    await drawMarkdown(gh1, 'acme/web', '# signed', BLOB_2)
    await new Promise((resolve) => setTimeout(resolve, 20))
    w1.close()

    const w2 = openWarm(ws, 'tok')
    const gh2 = { raw, markdown } as unknown as GitHub
    attachWarm(gh2, w2)

    // Images hit cache (0 raw calls); video is fetched again.
    const img1 = await readBlob(gh2, 'acme/web', BLOB_1, 'image/png')
    const img2 = await readFileAt(gh2, 'acme/web', OID_A, 'docs/shot.png', 'image/png')
    expect([img1.type, img1.size, img2.type, img2.size]).toEqual(['image/png', 4, 'image/png', 4])
    expect(raw).toHaveBeenCalledTimes(3)
    await readBlob(gh2, 'acme/web', BLOB_2, 'video/mp4')
    expect(raw).toHaveBeenCalledTimes(4)

    // Plain markdown hits cache; markdown containing a signed JWT URL is NOT persisted and re-renders fresh.
    expect(await drawMarkdown(gh2, 'acme/web', '# Hello', BLOB_1)).toEqual({ html: '<p>Hello</p>', front: null })
    expect(markdown).toHaveBeenCalledTimes(2)
    await drawMarkdown(gh2, 'acme/web', '# signed', BLOB_2)
    expect(markdown).toHaveBeenCalledTimes(3)

    w2.close()
    await deleteWarm(ws)
  })

  it('persists profiles across reloads and quietly revalidates stale entries in the background', async () => {
    const ws = wsId('profile')
    let now = Date.parse('2026-11-25T12:00:00Z')
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    const query = vi
      .fn()
      .mockResolvedValueOnce({
        repositoryOwner: {
          kind: 'User',
          name: 'Ali v1',
          bio: null,
          company: null,
          location: null,
          pronouns: null,
          createdAt: '2020-01-01T00:00:00Z',
          followers: { totalCount: 1 },
          status: null,
        },
      })
      .mockResolvedValueOnce({
        repositoryOwner: {
          kind: 'User',
          name: 'Ali v2',
          bio: null,
          company: null,
          location: null,
          pronouns: null,
          createdAt: '2020-01-01T00:00:00Z',
          followers: { totalCount: 2 },
          status: null,
        },
      })

    const w1 = openWarm(ws, 'tok')
    const gh1 = { query } as unknown as GitHub
    attachWarm(gh1, w1)
    expect((await readProfile(gh1, 'ali'))?.name).toBe('Ali v1')
    expect(peekProfile(gh1, 'ali')?.name).toBe('Ali v1')
    await new Promise((resolve) => setTimeout(resolve, 20))
    w1.close()

    // Reload within 30 min: hits IDB with 0 queries.
    const w2 = openWarm(ws, 'tok')
    const gh2 = { query } as unknown as GitHub
    attachWarm(gh2, w2)
    expect((await readProfile(gh2, 'ali'))?.name).toBe('Ali v1')
    expect(query).toHaveBeenCalledTimes(1)
    w2.close()

    // Reload after 31 min: returns warm v1 immediately and revalidates v2 in the background.
    now += 31 * 60_000
    const w3 = openWarm(ws, 'tok')
    const gh3 = { query } as unknown as GitHub
    attachWarm(gh3, w3)
    expect((await readProfile(gh3, 'ali'))?.name).toBe('Ali v1')
    await vi.waitFor(() => expect(peekProfile(gh3, 'ali')?.name).toBe('Ali v2'))
    expect(query).toHaveBeenCalledTimes(2)

    w3.close()
    await deleteWarm(ws)
  })

  it('caches readCommitRuns within a minute and bypasses cache on force refresh for both PRs and commits', async () => {
    const request = vi
      .fn()
      .mockResolvedValueOnce(commitRunsAnswer('FAILURE'))
      .mockResolvedValueOnce(commitRunsAnswer('SUCCESS'))
      .mockResolvedValueOnce(prRunsAnswer('FAILURE'))
      .mockResolvedValueOnce(prRunsAnswer('SUCCESS'))
    const gh = { request } as unknown as GitHub

    expect((await readCommitRuns(gh, 'acme/web', OID_A, 'k1')).runs[0].state).toBe('failure')
    // Same commit + key within 60s reuses cached result (0 calls).
    expect((await readCommitRuns(gh, 'acme/web', OID_A, 'k1')).runs[0].state).toBe('failure')
    expect(request).toHaveBeenCalledTimes(1)
    // Forced refresh bypasses 60s window and fetches fresh result.
    expect((await readCommitRuns(gh, 'acme/web', OID_A, 'k1', true)).runs[0].state).toBe('success')
    expect(request).toHaveBeenCalledTimes(2)

    const pr = { id: 'P1', updatedAt: '2026-11-25T10:00:00Z', checks: 'failure' } as Item
    expect((await readCheckRuns(gh, pr)).runs[0].state).toBe('failure')
    expect((await readCheckRuns(gh, pr)).runs[0].state).toBe('failure')
    expect(request).toHaveBeenCalledTimes(3)
    expect((await readCheckRuns(gh, pr, true)).runs[0].state).toBe('success')
    expect(request).toHaveBeenCalledTimes(4)
  })

  it('caches resolved contributionsOf per client without caching failures', async () => {
    const emptyList = { totalCount: 0, nodes: [] }
    const emptyPage = { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] }
    const request = vi
      .fn()
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce({
        data: { user: { commit: emptyList, pr: emptyList, issue: emptyList, review: emptyList } },
        errors: [],
      })
      .mockResolvedValueOnce({ data: { user: { list: emptyPage } }, errors: [] })
      .mockResolvedValueOnce({ data: { user: { list: emptyPage } }, errors: [] })
    const gh = { request } as unknown as GitHub

    await expect(contributionsOf(gh, 'ali')).rejects.toThrow('network')
    const first = await contributionsOf(gh, 'ali')
    expect(first.contributions).toEqual([])
    expect(request).toHaveBeenCalledTimes(4)
    // Second call on same client hits memory cache (0 GraphQL queries).
    expect(await contributionsOf(gh, 'ALI')).toBe(first)
    expect(request).toHaveBeenCalledTimes(4)
  })

  it('reads persisted check runs from IndexedDB across reloads within remaining TTL and supports peek helpers', async () => {
    const ws = wsId('checks-l2')
    let now = Date.parse('2026-11-25T12:00:00Z')
    vi.spyOn(Date, 'now').mockImplementation(() => now)

    const request = vi
      .fn()
      .mockResolvedValueOnce(prRunsAnswer('FAILURE'))
      .mockResolvedValueOnce(commitRunsAnswer('FAILURE'))
      .mockResolvedValueOnce(prRunsAnswer('SUCCESS'))
      .mockResolvedValueOnce(commitRunsAnswer('SUCCESS'))

    const pr = { id: 'P1', updatedAt: '2026-11-25T10:00:00Z', checks: 'failure' } as Item
    const w1 = openWarm(ws, 'tok')
    const gh1 = { request } as unknown as GitHub
    attachWarm(gh1, w1)
    expect((await readCheckRuns(gh1, pr)).runs[0].state).toBe('failure')
    expect((await readCommitRuns(gh1, 'acme/web', OID_A, 'k1')).runs[0].state).toBe('failure')
    await new Promise((resolve) => setTimeout(resolve, 20))
    w1.close()

    // Reload 40s later: both PR checks and commit checks hit IndexedDB with 0 GraphQL calls!
    now += 40_000
    const w2 = openWarm(ws, 'tok')
    const gh2 = { request } as unknown as GitHub
    attachWarm(gh2, w2)
    expect((await peekCheckRuns(gh2, pr))?.fresh).toBe(true)
    expect((await peekCommitRuns(gh2, 'acme/web', OID_A, 'k1'))?.fresh).toBe(true)
    expect((await readCheckRuns(gh2, pr)).runs[0].state).toBe('failure')
    expect((await readCommitRuns(gh2, 'acme/web', OID_A, 'k1')).runs[0].state).toBe('failure')
    expect(request).toHaveBeenCalledTimes(2)

    // 25s later (total 65s since original save, NOT extended by reload): both expire and fetch live!
    now += 25_000
    expect((await readCheckRuns(gh2, pr)).runs[0].state).toBe('success')
    expect((await readCommitRuns(gh2, 'acme/web', OID_A, 'k1')).runs[0].state).toBe('success')
    expect(request).toHaveBeenCalledTimes(4)

    w2.close()
    await deleteWarm(ws)
  })

  it('clears all derived L1 client caches across tabs when deleteWarm runs', async () => {
    const ws = wsId('xtab-clear')
    const wTab = openWarm(ws, 'tok')
    const emptyList = { totalCount: 0, nodes: [] }
    const emptyPage = { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] }
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response('[]', { status: 200, headers: { etag: '"e1"' } }))
      .mockResolvedValueOnce(new Response('[]', { status: 200, headers: { etag: '"e1"' } }))
    vi.stubGlobal('fetch', fetch)

    const gh = createGitHub('tok', { warm: wTab })
    expect(await gh.probe('/orgs/acme/issues')).toBe('new')
    await commitProbes(gh)

    const request = vi.fn(async (query: string) => {
      if (query.includes('issue(number:')) {
        return {
          data: {
            repository: {
              issue: {
                id: 'I1',
                url: '',
                title: 'Hi',
                state: 'OPEN',
                stateReason: null,
                createdAt: '2026-01-01T00:00:00Z',
                lastEditedAt: null,
                authorAssociation: 'NONE',
                bodyHTML: '',
                author: null,
                labels: { nodes: [] },
                assignees: { nodes: [] },
                comments: { totalCount: 0, pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
              },
            },
          },
          errors: [],
        }
      }
      if (query.includes('repositoryOwner')) {
        return {
          data: {
            repositoryOwner: {
              kind: 'User',
              name: 'Ali',
              bio: null,
              company: null,
              location: null,
              pronouns: null,
              createdAt: '2020-01-01T00:00:00Z',
              followers: { totalCount: 1 },
              status: null,
            },
          },
          errors: [],
        }
      }
      if (query.includes('statusCheckRollup')) return prRunsAnswer('SUCCESS')
      if (query.includes('repositoriesContributedTo'))
        return { data: { user: { commit: emptyList, pr: emptyList, issue: emptyList, review: emptyList } }, errors: [] }
      return { data: { user: { list: emptyPage } }, errors: [] }
    })
    const mockedGh = {
      request,
      query: async <T>(text: string) => (await request(text)).data as T,
    } as unknown as GitHub
    attachWarm(mockedGh, wTab)

    const ref = { repo: 'acme/web', number: 1 }
    const pr = { id: 'P1', updatedAt: '2026-11-25T10:00:00Z', checks: 'success' } as Item
    await readIssue(mockedGh, ref, 'v1')
    await readProfile(mockedGh, 'ali')
    await readCheckRuns(mockedGh, pr)
    await contributionsOf(mockedGh, 'ali')
    expect(peekIssueSync(mockedGh, ref)).not.toBeNull()
    expect(peekProfile(mockedGh, 'ali')?.name).toBe('Ali')

    // Another tab resets/deletes the workspace -> BroadcastChannel clears EVERY derived L1 cache!
    await deleteWarm(ws)
    await vi.waitFor(() => {
      expect(peekIssueSync(mockedGh, ref)).toBeNull()
      expect(peekProfile(mockedGh, 'ali')).toBeUndefined()
    })
    // Probe in-memory ETag was also wiped (next probe sends no If-None-Match).
    expect(await gh.probe('/orgs/acme/issues')).toBe('new')
    expect((fetch.mock.calls[1][1]?.headers as Record<string, string> | undefined)?.['If-None-Match']).toBeUndefined()

    // Re-reading issue/checks/contributions hits GitHub again instead of stale L1 maps.
    const beforeCalls = request.mock.calls.length
    await readIssue(mockedGh, ref, 'v1')
    await readCheckRuns(mockedGh, pr)
    await contributionsOf(mockedGh, 'ali')
    expect(request.mock.calls.length).toBeGreaterThan(beforeCalls + 4)

    wTab.close()
  })

  it('reuses unchanged manifests across commits via tree entry OIDs in readListings + readAllTexts', async () => {
    const ws = wsId('manifest-oid')
    const w = openWarm(ws, 'tok')
    const request = vi.fn(async (query: string, vars: Record<string, string>) => {
      if (query.includes('... on Tree')) {
        return {
          data: {
            repository: {
              f0: { entries: [{ name: 'package.json', type: 'blob', oid: BLOB_1 }] },
            },
          },
          errors: [],
        }
      }
      const exprs = Object.entries(vars).filter(([k]) => k.startsWith('e'))
      return {
        data: {
          repository: Object.fromEntries(
            exprs.map(([k]) => [
              `f${k.slice(1)}`,
              { oid: BLOB_1, text: '{"dependencies":{"vue":"3"}}', isBinary: false, isTruncated: false, byteSize: 28 },
            ]),
          ),
        },
        errors: [],
      }
    })
    const gh = { request } as unknown as GitHub
    attachWarm(gh, w)

    // PR 1 at OID_A reads root listing (with oid) and package.json.
    const listA = await readListings(gh, 'acme/web', [`${OID_A}:`])
    expect(listA.get(`${OID_A}:`)?.oids).toEqual({ 'package.json': BLOB_1 })
    const mA = await readAllTexts(
      gh,
      'acme/web',
      [`${OID_A}:package.json`],
      new Map([[`${OID_A}:package.json`, BLOB_1]]),
    )
    expect(mA.get(`${OID_A}:package.json`)).toBe('{"dependencies":{"vue":"3"}}')
    expect(request).toHaveBeenCalledTimes(2)

    // PR 2 at brand-new commit OID_B has the same package.json blob OID -> 0 manifest blob queries!
    const listB = await readListings(gh, 'acme/web', [`${OID_B}:`])
    const oidB = listB.get(`${OID_B}:`)?.oids?.['package.json']
    expect(oidB).toBe(BLOB_1)
    const mB = await readAllTexts(
      gh,
      'acme/web',
      [`${OID_B}:package.json`],
      new Map([[`${OID_B}:package.json`, oidB!]]),
    )
    expect(mB.get(`${OID_B}:package.json`)).toBe('{"dependencies":{"vue":"3"}}')
    // Only the new tree listing ran; zero blob queries for package.json!
    expect(request).toHaveBeenCalledTimes(3)

    w.close()
    await deleteWarm(ws)
  })

  it('skips paginated commits and timelineItems on unchanged readPull refreshes while updating head checks and review threads', async () => {
    let headCheckState = 'PENDING'
    let threadResolved = false
    let updatedAt = '2026-11-25T10:00:00Z'
    let timelineTotal = 150

    const commitNodes = (from: number, to: number) =>
      Array.from({ length: to - from }, (_, i) => ({
        commit: {
          oid: `c${from + i + 1}`,
          abbreviatedOid: `c${from + i + 1}`,
          messageHeadline: `Commit ${from + i + 1}`,
          messageBody: '',
          committedDate: '2026-11-25T09:00:00Z',
          author: { name: 'Ali', avatarUrl: '', user: { login: 'ali' } },
          statusCheckRollup: from + i + 1 === 150 ? { state: headCheckState } : null,
          parents: { nodes: [{ oid: `c${from + i}` }] },
        },
      }))

    const pageQueries: string[] = []
    const gh = {
      request: vi.fn(async (q: string) => {
        if (q.includes('commits(first: 100, after: $after)')) {
          pageQueries.push('commits')
          return {
            data: {
              node: {
                headRefOid: OID_B,
                commits: {
                  totalCount: 150,
                  pageInfo: { hasNextPage: false, endCursor: null },
                  nodes: commitNodes(100, 150),
                },
              },
            },
            errors: [],
          }
        }
        if (q.includes('node(id: $id)') && q.includes('timelineItems')) {
          pageQueries.push('timeline')
          return {
            data: {
              node: {
                timelineItems: {
                  pageInfo: { hasNextPage: false, endCursor: null },
                  nodes: pagedTimelineNodes(100, 150),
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
                id: 'P10',
                url: 'https://github.com/acme/web/pull/10',
                title: 'Big PR',
                number: 10,
                state: 'OPEN',
                isDraft: false,
                author: null,
                authorAssociation: 'MEMBER',
                createdAt: '2026-11-20T00:00:00Z',
                lastEditedAt: null,
                bodyHTML: '',
                mergedBy: null,
                mergedAt: null,
                updatedAt,
                baseRefName: 'main',
                headRefName: 'big',
                baseRefOid: OID_A,
                headRefOid: OID_B,
                headRepositoryOwner: { login: 'acme' },
                isCrossRepository: false,
                additions: 10,
                deletions: 2,
                changedFiles: 1,
                reviewDecision: null,
                mergeable: 'MERGEABLE',
                mergeStateStatus: 'CLEAN',
                labels: { nodes: [] },
                assignees: { nodes: [] },
                reviewRequests: { nodes: [] },
                latestOpinionatedReviews: { nodes: [] },
                headCommit: { nodes: [{ commit: { oid: 'c150', statusCheckRollup: { state: headCheckState } } }] },
                commits: {
                  totalCount: 150,
                  pageInfo: { hasNextPage: true, endCursor: 'c100' },
                  nodes: commitNodes(0, 100),
                },
                files: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
                timelineItems: {
                  totalCount: timelineTotal,
                  pageInfo: { hasNextPage: true, endCursor: 't100' },
                  nodes: pagedTimelineNodes(0, 100),
                },
                reviewThreads: {
                  pageInfo: { hasNextPage: false, endCursor: null },
                  nodes: [
                    {
                      id: 'T1',
                      path: 'a.ts',
                      line: 1,
                      originalLine: 1,
                      diffSide: 'RIGHT',
                      isResolved: threadResolved,
                      isOutdated: false,
                      subjectType: 'LINE',
                      resolvedBy: threadResolved ? { login: 'ali' } : null,
                      comments: {
                        totalCount: 1,
                        nodes: [
                          {
                            id: 'TC1',
                            url: '',
                            author: null,
                            authorAssociation: 'MEMBER',
                            createdAt: '2026-11-25T09:00:00Z',
                            lastEditedAt: null,
                            bodyHTML: '<p>nit</p>',
                            isMinimized: false,
                            minimizedReason: null,
                            diffHunk: '@@',
                            pullRequestReview: { id: 'REV1' },
                          },
                        ],
                      },
                    },
                  ],
                },
                stack: null,
              },
            },
          },
          errors: [],
        }
      }),
    } as unknown as GitHub

    // Initial read paginates both commits and timelineItems.
    const first = await readPull(gh, { repo: 'acme/web', number: 10 })
    expect(first.commits).toHaveLength(150)
    expect(first.entries).toHaveLength(150)
    expect(first.checks).toBe('pending')
    expect(first.entries[0].kind === 'review' && first.entries[0].threads[0].resolved).toBe(false)
    expect(pageQueries.toSorted()).toEqual(['commits', 'timeline'])

    // Refresh with unchanged updatedAt/headOid, while CI passed and review thread was resolved:
    // 0 pagination queries for commits or timelineItems, yet BOTH head checks AND thread resolution are fresh!
    pageQueries.length = 0
    headCheckState = 'SUCCESS'
    threadResolved = true
    const second = await readPull(gh, { repo: 'acme/web', number: 10 }, undefined, first)
    expect(pageQueries).toEqual([])
    expect(second.commits).toHaveLength(150)
    expect(second.checks).toBe('success')
    expect(second.commits.at(-1)?.checks).toBe('success')
    expect(second.entries).toHaveLength(150)
    expect(second.entries[0].kind === 'review' && second.entries[0].threads[0].resolved).toBe(true)

    // Once updatedAt changes (e.g. a new comment arrived), timelineItems paginates freshly while commits still reuse!
    pageQueries.length = 0
    updatedAt = '2026-11-25T10:05:00Z'
    timelineTotal = 151
    await readPull(gh, { repo: 'acme/web', number: 10 }, undefined, second)
    expect(pageQueries).toEqual(['timeline'])
  })

  it('retries readEarlier on >250-commit PRs when a previous load only retrieved 250 commits', async () => {
    const total = 300
    const makePage = (from: number) => {
      const to = Math.min(from + 100, total)
      return {
        totalCount: total,
        pageInfo: { hasNextPage: to < total, endCursor: `w${to}` },
        nodes: Array.from({ length: to - from }, (_, i) => ({
          commit: {
            oid: `c${from + i + 1}`,
            abbreviatedOid: `c${from + i + 1}`,
            messageHeadline: `Commit ${from + i + 1}`,
            messageBody: '',
            committedDate: '2026-11-25T09:00:00Z',
            author: { name: 'Ali', avatarUrl: '', user: { login: 'ali' } },
            statusCheckRollup: null,
            parents: { nodes: [{ oid: `c${from + i}` }] },
          },
        })),
      }
    }
    let failCompare = true
    let compareCalls = 0
    let commitPageRequests = 0
    const query = vi.fn(async (q: string, vars: Record<string, unknown>) => {
      if (q.includes('nodes(ids:')) {
        const ids = vars.ids as string[]
        return {
          nodes: ids.map((id) => ({
            oid: id.slice(2),
            abbreviatedOid: id.slice(2),
            messageHeadline: id,
            messageBody: '',
            committedDate: '2026-11-25T09:00:00Z',
            author: { name: 'Ali', avatarUrl: '', user: { login: 'ali' } },
            statusCheckRollup: null,
            parents: { nodes: [] },
          })),
        }
      }
      throw new Error(`unexpected query: ${q}`)
    })
    const gh = {
      request: vi.fn(async (q: string, vars: Record<string, unknown> = {}) => {
        if (q.includes('commits(first: 100, after: $after)')) {
          commitPageRequests++
          const from = Number((vars.after as string).slice(1))
          return { data: { node: { headRefOid: OID_B, commits: makePage(from) } }, errors: [] }
        }
        return {
          data: {
            repository: {
              pullRequest: {
                id: 'P300',
                url: 'https://github.com/acme/web/pull/300',
                title: '300 commits',
                number: 300,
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
                headRefName: 'huge',
                baseRefOid: OID_A,
                headRefOid: OID_B,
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
                headCommit: { nodes: [{ commit: { oid: 'c300', statusCheckRollup: null } }] },
                commits: makePage(50),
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
      query,
      rest: vi.fn(async () => {
        compareCalls++
        if (failCompare) throw new Error('500')
        return {
          total_commits: total,
          commits: Array.from({ length: 100 }, (_, i) => ({ sha: `c${i + 1}`, node_id: `N_c${i + 1}` })),
        }
      }),
    } as unknown as GitHub

    // First read: compare fails transiently, leaving only the newest 250 commits.
    const first = await readPull(gh, { repo: 'acme/web', number: 300 })
    expect(first.commits).toHaveLength(250)
    expect(compareCalls).toBe(1)

    // Refresh: because 250 !== 300 and not > 250, retries readEarlier and recovers all 300 commits!
    failCompare = false
    const second = await readPull(gh, { repo: 'acme/web', number: 300 }, undefined, first)
    expect(second.commits).toHaveLength(300)
    expect(compareCalls).toBe(2)

    // Third read: all 300 commits (> 250) are loaded, so pagination and compare are skipped!
    const third = await readPull(gh, { repo: 'acme/web', number: 300 }, undefined, second)
    expect(third.commits).toHaveLength(300)
    expect(compareCalls).toBe(2)

    // Forced refresh (`force = true`) bypasses pagination reuse even when all 300 commits are cached!
    const beforeForcePages = commitPageRequests
    await readPull(gh, { repo: 'acme/web', number: 300 }, undefined, third, true)
    expect(commitPageRequests).toBeGreaterThan(beforeForcePages)
  })

  it('merges page-1 commit checks into reused paginated commits & timeline, paginates when an unreturned commit is pending, and throws GitHubError on FORBIDDEN/NOT_FOUND', async () => {
    let page1CommitState: string | null = 'PENDING'
    let hiddenCommitState: string | null = 'PENDING'
    let headState: string | null = 'PENDING'

    const commitNodes = (from: number, to: number) =>
      Array.from({ length: to - from }, (_, i) => {
        const n = from + i + 1
        const state = n === 1 ? page1CommitState : n === 120 ? hiddenCommitState : n === 150 ? headState : null
        return {
          commit: {
            oid: `c${n}`,
            abbreviatedOid: `c${n}`,
            messageHeadline: `Commit ${n}`,
            messageBody: '',
            committedDate: '2026-11-25T09:00:00Z',
            author: { name: 'Ali', avatarUrl: '', user: { login: 'ali' } },
            statusCheckRollup: state ? { state } : null,
            parents: { nodes: [{ oid: `c${n - 1}` }] },
          },
        }
      })

    const timelineNodes = (from: number, to: number) =>
      Array.from({ length: to - from }, (_, i) => {
        const n = from + i + 1
        return {
          kind: 'PullRequestCommit',
          id: `TC${n}`,
          commit: {
            oid: `c${n}`,
            abbreviatedOid: `c${n}`,
            messageHeadline: `Commit ${n}`,
            committedDate: '2026-11-25T09:00:00Z',
            author: { name: 'Ali', avatarUrl: '', user: { login: 'ali' } },
            statusCheckRollup:
              n === 1 && page1CommitState
                ? { state: page1CommitState }
                : n === 120 && hiddenCommitState
                  ? { state: hiddenCommitState }
                  : n === 150 && headState
                    ? { state: headState }
                    : null,
          },
        }
      })

    const pageQueries: string[] = []
    const gh = {
      request: vi.fn(async (q: string) => {
        if (q.includes('commits(first: 100, after: $after)')) {
          pageQueries.push('commits')
          return {
            data: {
              node: {
                headRefOid: OID_B,
                commits: {
                  totalCount: 150,
                  pageInfo: { hasNextPage: false, endCursor: null },
                  nodes: commitNodes(100, 150),
                },
              },
            },
            errors: [],
          }
        }
        if (q.includes('node(id: $id)') && q.includes('timelineItems')) {
          pageQueries.push('timeline')
          return {
            data: {
              node: {
                timelineItems: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: timelineNodes(100, 150) },
              },
            },
            errors: [],
          }
        }
        return {
          data: {
            repository: {
              pullRequest: {
                id: 'P150',
                url: 'https://github.com/acme/web/pull/150',
                title: 'Checks PR',
                number: 150,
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
                headRefName: 'checks',
                baseRefOid: OID_A,
                headRefOid: OID_B,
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
                headCommit: {
                  nodes: [{ commit: { oid: 'c150', statusCheckRollup: headState ? { state: headState } : null } }],
                },
                commits: {
                  totalCount: 150,
                  pageInfo: { hasNextPage: true, endCursor: 'c100' },
                  nodes: commitNodes(0, 100),
                },
                files: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
                timelineItems: {
                  totalCount: 150,
                  pageInfo: { hasNextPage: true, endCursor: 't100' },
                  nodes: timelineNodes(0, 100),
                },
                reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
                stack: null,
              },
            },
          },
          errors: [],
        }
      }),
    } as unknown as GitHub

    const first = await readPull(gh, { repo: 'acme/web', number: 150 })
    expect(first.commits[119].checks).toBe('pending')

    // Because hidden commit #120 (past page 1, not head) is pending, refresh MUST paginate commits to update it!
    pageQueries.length = 0
    hiddenCommitState = 'SUCCESS'
    const second = await readPull(gh, { repo: 'acme/web', number: 150 }, undefined, first)
    expect(pageQueries).toEqual(['commits'])
    expect(second.commits[119].checks).toBe('success')
    // Timeline entry also got commit #120's fresh check state merged in!
    const timelineCommits = second.entries[0].kind === 'commits' ? second.entries[0].commits : []
    expect(timelineCommits[119].checks).toBe('success')

    // Now no hidden commit is pending. Page-1 commit #1 and head #150 finish: 0 pagination queries AND fresh checks!
    pageQueries.length = 0
    page1CommitState = 'SUCCESS'
    headState = 'FAILURE'
    const third = await readPull(gh, { repo: 'acme/web', number: 150 }, undefined, second)
    expect(pageQueries).toEqual([])
    expect(third.commits[0].checks).toBe('success')
    expect(third.commits[149].checks).toBe('failure')
    const thirdTimeline = third.entries[0].kind === 'commits' ? third.entries[0].commits : []
    expect(thirdTimeline[0].checks).toBe('success')
    expect(thirdTimeline[149].checks).toBe('failure')

    // FORBIDDEN / NOT_FOUND throws typed ForbiddenError / NotFoundError (preserving kind 'query' for multi-source sync).
    const forbiddenGh = {
      request: vi.fn().mockResolvedValue({
        data: { repository: { pullRequest: null } },
        errors: [{ type: 'FORBIDDEN', message: 'Denied' }],
      }),
    } as unknown as GitHub
    await expect(readPull(forbiddenGh, { repo: 'acme/web', number: 150 })).rejects.toSatisfy(
      (err: unknown) => err instanceof ForbiddenError && err.kind === 'query',
    )
    const missingGh = {
      request: vi.fn().mockResolvedValue({
        data: { repository: { pullRequest: null } },
        errors: [{ type: 'NOT_FOUND', message: 'Gone' }],
      }),
    } as unknown as GitHub
    await expect(readPull(missingGh, { repo: 'acme/web', number: 150 })).rejects.toSatisfy(
      (err: unknown) => err instanceof NotFoundError && err.kind === 'query',
    )
  })

  it('normalizes capped: false for a 300-file PR in cachedChanges, detects signed uploads, and drops stale in-flight writes after cross-tab reset', async () => {
    const ws = wsId('edge-guards')
    const w = openWarm(ws, 'tok')

    // Fix 11: 300-file PR cached via rangeKey (capped: true) normalizes to capped: false.
    const files300 = Array.from({ length: 300 }, (_, i) => ({
      path: `f${i}.ts`,
      oldPath: null,
      status: 'added' as const,
      additions: 1,
      deletions: 0,
      blob: BLOB_1,
      patchId: null,
    }))
    await w.set('git', `range:acme/web:${OID_A}...${OID_B}`, { mergeBase: OID_A, files: files300, capped: true })
    await w.set('git', `at:acme/web:${OID_B}:.gitattributes`, { missing: true })
    const hydrated = await cachedChanges(w, {
      repo: 'acme/web',
      baseOid: OID_A,
      headOid: OID_B,
      pull: { number: 1, changedFiles: 300 },
    })
    expect(hydrated?.changes.files).toHaveLength(300)
    expect(hydrated?.changes.capped).toBe(false)

    // Fix 6: hasSignedUpload helper.
    expect(hasSignedUpload('<img src="https://private-user-images.githubusercontent.com/1/a.png?jwt=abc">')).toBe(true)
    expect(hasSignedUpload('<img src="https://example.com/a.png">')).toBe(false)

    // Fix 14: in-flight readIssue / readCheckRuns / readProfile resolving AFTER deleteWarm(ws) must NOT repopulate cache.
    let releaseIssue!: () => void
    const issueGate = new Promise<void>((resolve) => (releaseIssue = resolve))
    const gh = {
      request: vi.fn(async () => {
        await issueGate
        return {
          data: {
            repository: {
              issue: {
                id: 'I5',
                url: '',
                title: 'Pre-reset secret',
                state: 'OPEN',
                stateReason: null,
                createdAt: '2026-01-01T00:00:00Z',
                lastEditedAt: null,
                authorAssociation: 'NONE',
                bodyHTML: '',
                author: null,
                labels: { nodes: [] },
                assignees: { nodes: [] },
                comments: { totalCount: 0, pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
              },
            },
          },
          errors: [],
        }
      }),
    } as unknown as GitHub
    attachWarm(gh, w)

    const genBefore = w.generation()
    const inflight = readIssue(gh, { repo: 'acme/web', number: 5 }, 'v1')
    await deleteWarm(ws)
    await vi.waitFor(() => expect(w.generation()).toBeGreaterThan(genBefore))
    releaseIssue()
    await inflight
    await new Promise((resolve) => setTimeout(resolve, 20))

    // Neither L1 nor L2 was repopulated by the pre-reset in-flight fetch!
    expect(peekIssueSync(gh, { repo: 'acme/web', number: 5 })).toBeNull()
    expect(await w.get('view', 'issue:acme/web#5')).toBeUndefined()

    w.close()
    await deleteWarm(ws)
  })

  it('enforces L1 byte budgets and prevents slow get() from overwriting concurrent set()/remove()', async () => {
    const ws = wsId('mem-budget-order')
    const w = openWarm(ws, 'tok')

    // L1 byte cap for `git` is 16 MiB: inserting twenty 1 MiB payloads evicts oldest from L1 while staying in IDB.
    const oneMb = new Uint8Array(1024 * 1024)
    for (let i = 0; i < 20; i++) await w.set('git', `img-${i}`, { bytes: oneMb }, 1024 * 1024)
    expect(w.peek('git', 'img-0')).toBeUndefined()
    expect(w.peek('git', 'img-19')).toBeDefined()

    // Slow get() of persisted v1 must not overwrite a concurrent set(v2) or resurrect a remove().
    await w.set('view', 'race-set', 'v1')
    await w.set('view', 'race-del', 'v1')
    w.close()

    const w2 = openWarm(ws, 'tok')
    const gSet = w2.get<string>('view', 'race-set')
    const sSet = w2.set('view', 'race-set', 'v2')
    const [gotSet] = await Promise.all([gSet, sSet])
    expect(gotSet).toBe('v2')
    expect(w2.peek('view', 'race-set')).toBe('v2')

    const gDel = w2.get<string>('view', 'race-del')
    const rDel = w2.remove('view', 'race-del')
    const [gotDel] = await Promise.all([gDel, rDel])
    expect(gotDel).toBeUndefined()
    expect(w2.peek('view', 'race-del')).toBeUndefined()

    w2.close()
    await deleteWarm(ws)
  })

  it('binds readCheckRuns to headOid, detects mismatched commit OIDs, and shares bounded L1 with warm', async () => {
    const ws = wsId('checks-head-oid')
    const w = openWarm(ws, 'tok')
    let returnedOid = OID_A
    let prConclusion = 'SUCCESS'
    const request = vi.fn(async (query: string) => {
      if (query.includes('object(oid: $oid)')) return commitRunsAnswer('FAILURE')
      return {
        data: {
          node: {
            commits: {
              nodes: [
                {
                  commit: {
                    id: 'C1',
                    oid: returnedOid,
                    statusCheckRollup: {
                      contexts: {
                        totalCount: 1,
                        nodes: [
                          {
                            kind: 'CheckRun',
                            name: 'ci',
                            status: 'COMPLETED',
                            conclusion: prConclusion,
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
    })
    const gh = { request } as unknown as GitHub
    attachWarm(gh, w)

    // Same updatedAt + aggregate checks, different headOid => must NOT reuse head A's cached runs.
    const a = await readCheckRuns(gh, {
      id: 'PR1',
      updatedAt: '2026-11-25T10:00:00Z',
      checks: 'success',
      headOid: OID_A,
      ref: { repo: 'acme/web' },
    })
    expect(a.runs[0].state).toBe('success')
    expect(request).toHaveBeenCalledTimes(1)

    returnedOid = OID_B
    prConclusion = 'FAILURE'
    const b = await readCheckRuns(gh, {
      id: 'PR1',
      updatedAt: '2026-11-25T10:00:00Z',
      checks: 'success',
      headOid: OID_B,
      ref: { repo: 'acme/web' },
    })
    expect(b.runs[0].state).toBe('failure')
    expect(request).toHaveBeenCalledTimes(2)

    // Push race: asking for OID_A while GitHub's last commit already moved to OID_B falls back to readCommitRuns(OID_A).
    const beforeRace = request.mock.calls.length
    const exactA = await readCheckRuns(
      gh,
      {
        id: 'PR1',
        updatedAt: '2026-11-25T10:00:00Z',
        checks: 'failure',
        headOid: OID_A,
        ref: { repo: 'acme/web' },
      },
      true,
    )
    expect(exactA.runs[0].state).toBe('failure')
    expect(request.mock.calls.length).toBe(beforeRace + 2)

    // Bounded L1: removing from warm clears peekCheckRunsSync immediately (no unbounded separate mirror).
    await w.remove('view', 'checks:PR1')
    expect(peekCheckRunsSync(gh, { id: 'PR1', updatedAt: '2026-11-25T10:00:00Z', checks: 'failure' })).toBeNull()

    w.close()
    await deleteWarm(ws)
  })

  it('prevents delayed V1 readIssue and same-title V1 readMoreComments from overwriting V2, and purges FORBIDDEN issues', async () => {
    const ws = wsId('issue-races-auth')
    const w = openWarm(ws, 'tok')
    const ref = { repo: 'acme/web', number: 8 }
    let releaseV1!: () => void
    const v1Gate = new Promise<void>((resolve) => (releaseV1 = resolve))
    let releaseMore!: () => void
    const moreGate = new Promise<void>((resolve) => (releaseMore = resolve))
    let issueCalls = 0
    const request = vi.fn(async (query: string) => {
      if (query.includes('comments(first: 100, after:')) {
        await moreGate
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
                    createdAt: '2026-11-03T00:00:00Z',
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
      issueCalls++
      if (issueCalls === 1) {
        await v1Gate
        return { data: { repository: { issue: makeRawIssue('OPEN', 'Delayed V1') } }, errors: [] }
      }
      if (issueCalls === 2) return { data: { repository: { issue: makeRawIssue('OPEN', 'Same title') } }, errors: [] }
      if (issueCalls === 3) return { data: { repository: { issue: makeRawIssue('CLOSED', 'Same title') } }, errors: [] }
      return { data: { repository: { issue: null } }, errors: [{ type: 'FORBIDDEN', message: 'Denied' }] }
    })
    const gh = { request } as unknown as GitHub
    attachWarm(gh, w)

    // Delayed V1 readIssue must not overwrite forced V2.
    const slowV1 = readIssue(gh, ref, 'v1')
    const fastV2 = await readIssue(gh, ref, 'v2', true)
    expect(fastV2.title).toBe('Same title')
    releaseV1()
    await slowV1
    expect(peekIssueSync(gh, ref)?.thread.title).toBe('Same title')

    // V1 readMoreComments must not overwrite V3 even when title & body are identical (state changed OPEN -> CLOSED).
    const morePromise = readMoreComments(gh, fastV2)
    const closedV3 = await readIssue(gh, ref, 'v3', true)
    expect(closedV3.state).toBe('completed')
    releaseMore()
    await morePromise
    expect(peekIssueSync(gh, ref)?.thread.state).toBe('completed')

    // FORBIDDEN purges warm issue and throws ForbiddenError.
    await expect(readIssue(gh, ref, 'v4', true)).rejects.toSatisfy(
      (err: unknown) => err instanceof ForbiddenError && err.kind === 'query',
    )
    expect(peekIssueSync(gh, ref)).toBeNull()
    expect(await w.get('view', 'issue:acme/web#8')).toBeUndefined()

    w.close()
    await deleteWarm(ws)
  })

  it('refreshes pending prefix commits on >100-commit comparisons and supports force bypass', async () => {
    let earlierState: string | null = 'PENDING'
    let earlierCalls = 0
    const request = vi.fn(async (query: string) => {
      if (query.includes('before: $before')) {
        earlierCalls++
        return {
          data: {
            repository: {
              ref: {
                target: { oid: OID_A },
                compare: {
                  headTarget: { oid: OID_B },
                  commits: {
                    pageInfo: { hasPreviousPage: false, startCursor: null },
                    nodes: [makeCommit(1, earlierState)],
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
            ref: {
              target: { oid: OID_A },
              compare: {
                behindBy: 0,
                status: 'AHEAD',
                headTarget: { oid: OID_B },
                commits: {
                  totalCount: 101,
                  pageInfo: { hasPreviousPage: true, startCursor: 'cur' },
                  nodes: Array.from({ length: 100 }, (_, i) => makeCommit(i + 2, null)),
                },
              },
            },
            pullRequests: { nodes: [] },
          },
        },
        errors: [],
      }
    })
    const gh = { request } as unknown as GitHub
    const ref = { repo: 'acme/web', base: 'main', head: 'feat' }

    const first = await readComparison(gh, ref)
    expect(first.commits[0].checks).toBe('pending')
    expect(earlierCalls).toBe(1)

    // Because prefix commit #1 was pending, refresh re-fetches earlier commits and sees SUCCESS.
    earlierState = 'SUCCESS'
    const second = await readComparison(gh, ref, first)
    expect(second.commits[0].checks).toBe('success')
    expect(earlierCalls).toBe(2)

    // Now settled: normal refresh skips earlier page.
    await readComparison(gh, ref, second)
    expect(earlierCalls).toBe(2)

    // Forced refresh (`force = true`) re-reads earlier page.
    await readComparison(gh, ref, second, true)
    expect(earlierCalls).toBe(3)
  })

  it('reconsiders recreated branches excluded in opened when pushed anew or forced, and notifies profile onUpdate', async () => {
    const ws = wsId('branches-recreate-profile')
    const w = openWarm(ws, 'tok')
    const now = Date.parse('2026-11-29T12:00:00Z')
    const repo = { id: 'R1', fullName: 'acme/web', isArchived: false, pushedAt: '2026-11-29T11:00:00Z' } as Repo
    let pushTime = '2026-11-29T09:00:00Z'
    let pulls = 1
    const gh = {
      restKept: vi.fn(async () => [
        {
          ref: 'refs/heads/topic',
          activity_type: 'push',
          timestamp: pushTime,
          actor: { login: 'ali', avatar_url: '' },
        },
      ]),
      request: vi.fn(async () => ({
        data: {
          b0: {
            defaultBranchRef: { compare: { aheadBy: 1 } },
            ref: {
              associatedPullRequests: { totalCount: pulls },
              target: { oid: OID_A, statusCheckRollup: null },
            },
          },
        },
        errors: [],
      })),
    } as unknown as GitHub

    const first = await readOwnBranches(gh, 'ali', [repo], now, new Set())
    expect(first.opened).toEqual(['branch acme/web topic'])
    expect(first.openedTimes.get('branch acme/web topic')).toBe('2026-11-29T09:00:00Z')

    // Recreated branch pushed at a newer timestamp with pulls=0 is reconsidered automatically!
    pushTime = '2026-11-29T11:00:00Z'
    pulls = 0
    const next = await readOwnBranches(gh, 'ali', [repo], now, new Set(first.opened), {
      openedAt: first.openedTimes,
    })
    expect(next.branches.map((b) => b.branch)).toEqual(['topic'])

    // Stale profile triggers onUpdate callback once background refresh resolves.
    await w.set('view', 'profile:octo', {
      profile: {
        name: 'Old Name',
        bio: null,
        company: null,
        location: null,
        pronouns: null,
        followers: 1,
        joined: '2020-01-01T00:00:00Z',
        status: null,
        org: false,
      },
      savedAt: Date.now() - 31 * 60_000,
    })
    const profGh = {
      query: vi.fn().mockResolvedValue({
        repositoryOwner: {
          kind: 'User',
          name: 'New Name',
          bio: null,
          company: null,
          location: null,
          pronouns: null,
          createdAt: '2020-01-01T00:00:00Z',
          followers: { totalCount: 2 },
          status: null,
        },
      }),
    } as unknown as GitHub
    attachWarm(profGh, w)

    let updatedName: string | null = null
    const initial = await readProfile(profGh, 'octo', (fresh) => {
      updatedName = fresh?.name ?? null
    })
    expect(initial?.name).toBe('Old Name')
    await vi.waitFor(() => expect(updatedName).toBe('New Name'))
    expect(peekProfile(profGh, 'octo')?.name).toBe('New Name')

    w.close()
    await deleteWarm(ws)
  })

  it('prevents concurrent deleteWarm() read resurrection and removes stale IDB values on oversized replacement', async () => {
    const ws = wsId('signoff-warm-delete-oversize')
    const w = openWarm(ws, 'tok')
    await w.set('view', 'k1', { title: 'small' })
    // Oversized replacement in set() removes old persisted IDB value instead of leaving it behind.
    await w.set('view', 'k1', { title: 'huge' }, 20 * 1024 * 1024)
    expect(await w.get('view', 'k1')).toBeUndefined()

    // Same for setMany().
    await w.set('view', 'k2', { title: 'small-2' })
    await w.setMany('view', [{ name: 'k2', value: { title: 'huge-2' }, bytes: 20 * 1024 * 1024 }])
    expect(await w.get('view', 'k2')).toBeUndefined()

    // Concurrent get() started while deleteWarm() is mid-flight never repopulates L1 with pre-delete data.
    await w.set('view', 'k3', { title: 'prior' })
    const w2 = openWarm(ws, 'tok')
    const deleting = deleteWarm(ws)
    const during = await w2.get('view', 'k3')
    await deleting
    expect(during).toBeUndefined()
    expect(w2.peek('view', 'k3')).toBeUndefined()

    w.close()
    w2.close()
    await deleteWarm(ws)
  })

  it('preserves GraphQL FORBIDDEN/NOT_FOUND on null data, purges issue pagination refusals, and keeps hydrated expanded comments', async () => {
    const ws = wsId('signoff-issue-graphql')
    let graphqlBody: unknown = { data: null, errors: [{ type: 'FORBIDDEN', message: 'SAML denied' }] }
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json(graphqlBody)),
    )
    const ghTransport = createGitHub('tok')
    await expect(ghTransport.request('query { viewer { login } }')).rejects.toSatisfy(
      (err: unknown) => err instanceof ForbiddenError && err.kind === 'query' && err.message === 'SAML denied',
    )
    graphqlBody = { data: null, errors: [{ type: 'NOT_FOUND', message: 'Missing repo' }] }
    await expect(ghTransport.request('query { viewer { login } }')).rejects.toBeInstanceOf(NotFoundError)

    // Hydrated issue via peekIssue() preserves expanded comments on readMoreComments(), and purges on 403/404.
    const ref = { repo: 'acme/web', number: 8 }
    const w1 = openWarm(ws, 'tok')
    const gh1 = {
      request: vi.fn(async () => ({
        data: { repository: { issue: makeRawIssue('OPEN', 'Hydrated Issue') } },
        errors: [],
      })),
    } as unknown as GitHub
    attachWarm(gh1, w1)
    await readIssue(gh1, ref, 'v1')
    w1.close()

    // Reload: hydrate from IDB without calling readIssue(), then click Show more -> expanded comments persist!
    const w2 = openWarm(ws, 'tok')
    let moreMode: 'ok' | 'forbidden' = 'ok'
    const gh2 = {
      request: vi.fn(async () => {
        if (moreMode === 'forbidden') throw new GitHubError('Forbidden', 'auth')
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
                    createdAt: '2026-11-02T00:00:00Z',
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
      }),
    } as unknown as GitHub
    attachWarm(gh2, w2)
    const hydrated = await peekIssue(gh2, ref)
    expect(hydrated?.thread.comments).toHaveLength(1)
    const expanded = await readMoreComments(gh2, hydrated!.thread)
    expect(expanded.comments).toHaveLength(2)
    expect(peekIssueSync(gh2, ref)?.thread.comments).toHaveLength(2)

    // Definitive auth refusal on readMoreComments purges memory & IDB caches.
    moreMode = 'forbidden'
    const withMore = { ...expanded, after: 'cur2' }
    await expect(readMoreComments(gh2, withMore)).rejects.toMatchObject({ kind: 'auth' })
    expect(peekIssueSync(gh2, ref)).toBeNull()
    expect(await w2.get('view', 'issue:acme/web#8')).toBeUndefined()

    w2.close()
    await deleteWarm(ws)
  })

  it('guards check-run writes against out-of-order forced refreshes, avoids caching pathless null objects, skips unsure branch memos, and revalidates stale profiles on same client', async () => {
    const ws = wsId('signoff-checks-objects-branches-profile')
    const w = openWarm(ws, 'tok')

    // 1. Out-of-order readCheckRuns / readCommitRuns: delayed first read cannot overwrite newer forced refresh.
    let resolveSlow: (() => void) | undefined
    const slowGate = new Promise<void>((resolve) => (resolveSlow = resolve))
    let calls = 0
    const checkGh = {
      request: vi.fn(async () => {
        const mine = ++calls
        if (mine === 1) await slowGate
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
                        name: mine === 1 ? 'old' : 'new',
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
    attachWarm(checkGh, w)
    const slow = readCommitRuns(checkGh, 'acme/web', OID_A, 'k1')
    await vi.waitFor(() => expect(calls).toBe(1))
    const forced = await readCommitRuns(checkGh, 'acme/web', OID_A, 'k1', true)
    expect(forced.runs[0].name).toBe('new')
    resolveSlow?.()
    await slow
    expect((await peekCommitRuns(checkGh, 'acme/web', OID_A, 'k1'))?.runs.runs[0].name).toBe('new')

    // 2. Pathless GraphQL error alongside null object returns 'failed' instead of caching missing file forever.
    const objGh = {
      request: vi.fn().mockResolvedValue({
        data: { repository: { f0: null } },
        errors: [{ message: 'Something went wrong' }],
      }),
    } as unknown as GitHub
    attachWarm(objGh, w)
    const foundTexts = await readTexts(objGh, 'acme/web', [`${OID_A}:src/a.ts`])
    expect(foundTexts[0]?.content).toEqual({ failed: true })
    expect(await w.get('git', `at:acme/web:${OID_A}:src/a.ts`)).toBeUndefined()

    // 3. Unsure null-repo branch error is NOT memoized as item: null; timestamp-less exclusions reconsider when openedAt is given.
    const now = Date.parse('2026-11-30T12:00:00Z')
    const repo = { id: 'R1', fullName: 'acme/web', isArchived: false, pushedAt: '2026-11-29T10:00:00Z' } as Repo
    const branchRequest = vi.fn().mockResolvedValue({
      data: { b0: null },
      errors: [{ path: ['b0'], message: 'Timeout' }],
    })
    const branchGh = {
      restKept: vi.fn().mockResolvedValue([
        {
          ref: 'refs/heads/flaky',
          activity_type: 'push',
          timestamp: '2026-11-29T09:00:00Z',
          actor: { login: 'ali', avatar_url: '' },
        },
      ]),
      request: branchRequest,
    } as unknown as GitHub
    const res = await readOwnBranches(branchGh, 'ali', [repo], now, new Set(['branch acme/web flaky']), {
      openedAt: new Map(),
    })
    expect(branchRequest).toHaveBeenCalledTimes(1)
    expect(res.checked.has('branch acme/web flaky')).toBe(false)

    // 4. Same-client profile revalidates once past 30 minutes and fires onUpdate without leaking callbacks.
    let clock = Date.parse('2026-11-30T12:00:00Z')
    vi.spyOn(Date, 'now').mockImplementation(() => clock)
    let profileName = 'V1'
    const profQuery = vi.fn(async () => ({
      repositoryOwner: {
        kind: 'User',
        name: profileName,
        bio: null,
        company: null,
        location: null,
        pronouns: null,
        createdAt: '2020-01-01T00:00:00Z',
        followers: { totalCount: 1 },
        status: null,
      },
    }))
    const profGh = { query: profQuery } as unknown as GitHub
    attachWarm(profGh, w)
    expect((await readProfile(profGh, 'sameclient'))?.name).toBe('V1')
    expect(profQuery).toHaveBeenCalledTimes(1)
    // Still fresh (<30m): no refetch.
    clock += 10 * 60_000
    expect((await readProfile(profGh, 'sameclient'))?.name).toBe('V1')
    expect(profQuery).toHaveBeenCalledTimes(1)
    // Past 30m: returns cached V1 immediately and refreshes in background to V2.
    profileName = 'V2'
    clock += 25 * 60_000
    let seenUpdate: string | null = null
    expect(
      (
        await readProfile(profGh, 'sameclient', (fresh) => {
          seenUpdate = fresh?.name ?? null
        })
      )?.name,
    ).toBe('V1')
    await vi.waitFor(() => expect(seenUpdate).toBe('V2'))
    expect(profQuery).toHaveBeenCalledTimes(2)

    w.close()
    await deleteWarm(ws)
  })

  it('throws ForbiddenError on paginated PR continuation refusal, keeps issues on transient pagination error, and syncs cross-tab purges/ordering/resets', async () => {
    const ws = wsId('round4-signoff-hardening')

    // 1. Paginated PR continuation (`restOf` via real createGitHub().query) returning `{ node: null, errors: [{ type: 'FORBIDDEN' }] }` throws ForbiddenError.
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof globalThis.fetch>(async (_url, init) => {
        const { query } = JSON.parse(init?.body as string) as { query: string }
        if (query.includes('pullRequest(number: $number)')) {
          return json({
            data: {
              repository: {
                pullRequest: {
                  id: 'PR_PAGED',
                  url: 'https://github.com/acme/web/pull/500',
                  title: 'Paged PR',
                  number: 500,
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
                  baseRefOid: OID_A,
                  headRefOid: OID_B,
                  headRepositoryOwner: { login: 'acme' },
                  isCrossRepository: false,
                  additions: 1,
                  deletions: 0,
                  changedFiles: 120,
                  reviewDecision: null,
                  mergeable: 'MERGEABLE',
                  mergeStateStatus: 'CLEAN',
                  labels: { nodes: [] },
                  assignees: { nodes: [] },
                  reviewRequests: { nodes: [] },
                  latestOpinionatedReviews: { nodes: [] },
                  headCommit: { nodes: [{ commit: { oid: OID_B, statusCheckRollup: null } }] },
                  commits: { totalCount: 1, pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
                  files: {
                    pageInfo: { hasNextPage: true, endCursor: 'file-p1' },
                    nodes: [{ path: 'a.ts', viewerViewedState: 'UNVIEWED', changeType: 'MODIFIED' }],
                  },
                  timelineItems: { totalCount: 0, pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
                  reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
                  stack: null,
                },
              },
            },
            errors: [],
          })
        }
        return json({ data: { node: null }, errors: [{ type: 'FORBIDDEN', path: ['node'], message: 'Denied page 2' }] })
      }),
    )
    await expect(readPull(createGitHub('tok'), { repo: 'acme/web', number: 500 })).rejects.toBeInstanceOf(
      ForbiddenError,
    )

    // 2. Transient INTERNAL pagination error on readMoreComments does NOT purge cached issue; cross-tab remove() DOES invalidate peer L1.
    const wTabA = openWarm(ws, 'tok')
    const wTabB = openWarm(ws, 'tok')
    const ref = { repo: 'acme/web', number: 8 }
    let moreOutcome: 'internal' | 'forbidden' = 'internal'
    const ghA = {
      request: vi.fn(async (query: string) => {
        if (query.includes('comments(first: 100, after:')) {
          if (moreOutcome === 'internal')
            return { data: { node: null }, errors: [{ type: 'INTERNAL', message: 'Backend hiccup' }] }
          return { data: { node: null }, errors: [{ type: 'FORBIDDEN', message: 'Access revoked' }] }
        }
        return { data: { repository: { issue: makeRawIssue('OPEN', 'Private 8') } }, errors: [] }
      }),
    } as unknown as GitHub
    const ghB = {
      request: vi.fn(async () => ({
        data: { node: null },
        errors: [{ type: 'FORBIDDEN', message: 'Access revoked' }],
      })),
    } as unknown as GitHub
    attachWarm(ghA, wTabA)
    attachWarm(ghB, wTabB)

    const loadedA = await readIssue(ghA, ref, 'v1')
    expect(peekIssueSync(ghA, ref)?.thread.title).toBe('Private 8')
    // Transient INTERNAL error keeps cached issue intact.
    await expect(readMoreComments(ghA, loadedA)).rejects.toThrow('Backend hiccup')
    expect(peekIssueSync(ghA, ref)?.thread.title).toBe('Private 8')
    expect(await wTabA.get('view', 'issue:acme/web#8')).toBeDefined()

    // Peer Tab B hydrates and hits FORBIDDEN -> invalidates Tab A's derived warmIssuesFor & L1 immediately!
    const loadedB = await peekIssue(ghB, ref)
    expect(loadedB?.thread.title).toBe('Private 8')
    moreOutcome = 'forbidden'
    await expect(readMoreComments(ghB, loadedB!.thread)).rejects.toBeInstanceOf(ForbiddenError)
    expect(peekIssueSync(ghA, ref)).toBeNull()
    expect(await wTabA.get('view', 'issue:acme/web#8')).toBeUndefined()

    // 3. Cross-client out-of-order check runs: slow Client A cannot overwrite Client B's forced refresh in shared IDB!
    let releaseSlowA: (() => void) | undefined
    const slowAGate = new Promise<void>((resolve) => (releaseSlowA = resolve))
    const checkReqA = vi.fn(async () => {
      await slowAGate
      return {
        data: {
          repository: {
            object: {
              id: 'C1',
              statusCheckRollup: {
                contexts: {
                  totalCount: 1,
                  nodes: [
                    { kind: 'CheckRun', name: 'old', status: 'COMPLETED', conclusion: 'SUCCESS', detailsUrl: null },
                  ],
                },
              },
            },
          },
        },
        errors: [],
      }
    })
    const checkGhA = { request: checkReqA } as unknown as GitHub
    const checkGhB = {
      request: vi.fn(async () => ({
        data: {
          repository: {
            object: {
              id: 'C1',
              statusCheckRollup: {
                contexts: {
                  totalCount: 1,
                  nodes: [
                    { kind: 'CheckRun', name: 'new', status: 'COMPLETED', conclusion: 'SUCCESS', detailsUrl: null },
                  ],
                },
              },
            },
          },
        },
        errors: [],
      })),
    } as unknown as GitHub
    attachWarm(checkGhA, wTabA)
    attachWarm(checkGhB, wTabB)

    const slowA = readCommitRuns(checkGhA, 'acme/web', OID_A, 'k-cross')
    await vi.waitFor(() => expect(checkReqA).toHaveBeenCalledTimes(1))
    await readCommitRuns(checkGhB, 'acme/web', OID_A, 'k-cross', true)
    await new Promise((resolve) => setTimeout(resolve, 20))
    releaseSlowA?.()
    await slowA
    await new Promise((resolve) => setTimeout(resolve, 20))

    const wVerify = openWarm(ws, 'tok')
    const ghVerify = { request: vi.fn() } as unknown as GitHub
    attachWarm(ghVerify, wVerify)
    expect((await peekCommitRuns(ghVerify, 'acme/web', OID_A, 'k-cross'))?.runs.runs[0].name).toBe('new')

    // 4. Mixed L1/L2 getMany() returns empty Map on reset (never returning pre-reset L1 hits).
    await wTabA.set('git', 'in-l1', 'prior-l1')
    const mixedRead = wTabA.getMany<string>('git', ['in-l1', 'not-in-l1'])
    await deleteWarm(ws)
    expect((await mixedRead).size).toBe(0)

    // 5. Persisted workspace epoch rejects stale pre-reset writes even if BroadcastChannel didn't arrive yet.
    const wPre = openWarm(ws, 'tok')
    await wPre.set('view', 'seed', 'v0')
    const preGen = wPre.generation()
    // Simulate another tab incrementing the persisted epoch directly in IDB without notifying wPre in-memory.
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('zimam-warm', 2)
      req.addEventListener('success', () => resolve(req.result))
      req.addEventListener('error', () => reject(req.error))
    })
    await new Promise<void>((resolve) => {
      const tx = db.transaction(['meta', 'values'], 'readwrite')
      const values = tx.objectStore('values')
      const ep = values.get(`__epoch__\0${ws}`)
      ep.addEventListener('success', () => {
        const next = ((ep.result as { value?: number } | undefined)?.value ?? 0) + 1
        values.put({ key: `__epoch__\0${ws}`, value: next })
      })
      tx.addEventListener('complete', () => resolve())
    })
    db.close()
    await wPre.set('view', 'after-peer-reset', 'stale-data', undefined, preGen)
    expect(wPre.peek('view', 'after-peer-reset')).toBeUndefined()
    const wPost = openWarm(ws, 'tok')
    expect(await wPost.get('view', 'after-peer-reset')).toBeUndefined()

    wTabA.close()
    wTabB.close()
    wVerify.close()
    wPre.close()
    wPost.close()
    await deleteWarm(ws)
  })

  it('orders cross-client check runs across changed freshness keys, reconciles losing recentFor, and purges definitively refused check runs', async () => {
    const ws = wsId('round5-checks-ordering-and-purge')
    const wA = openWarm(ws, 'tok')
    const wB = openWarm(ws, 'tok')

    let releaseSlowA: (() => void) | undefined
    const slowAGate = new Promise<void>((resolve) => (releaseSlowA = resolve))
    const reqA = vi.fn(async () => {
      await slowAGate
      return {
        data: {
          node: {
            commits: {
              nodes: [
                {
                  commit: {
                    id: 'C1',
                    oid: OID_A,
                    statusCheckRollup: {
                      contexts: {
                        totalCount: 1,
                        nodes: [
                          {
                            kind: 'CheckRun',
                            name: 'old-pending',
                            status: 'IN_PROGRESS',
                            conclusion: null,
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
    })
    let modeB: 'ok' | 'forbidden' = 'ok'
    const reqB = vi.fn(async () => {
      if (modeB === 'forbidden')
        return { data: { node: null }, errors: [{ type: 'FORBIDDEN', message: 'Check runs denied' }] }
      return {
        data: {
          node: {
            commits: {
              nodes: [
                {
                  commit: {
                    id: 'C1',
                    oid: OID_A,
                    statusCheckRollup: {
                      contexts: {
                        totalCount: 1,
                        nodes: [
                          {
                            kind: 'CheckRun',
                            name: 'new-failure',
                            status: 'COMPLETED',
                            conclusion: 'FAILURE',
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
    })
    const ghA = { request: reqA } as unknown as GitHub
    const ghB = { request: reqB } as unknown as GitHub
    attachWarm(ghA, wA)
    attachWarm(ghB, wB)

    const pendingItem = { id: 'PR_ORD', updatedAt: '2026-11-30T10:00:00Z', checks: 'pending' as const, headOid: OID_A }
    const failedItem = { id: 'PR_ORD', updatedAt: '2026-11-30T10:00:00Z', checks: 'failure' as const, headOid: OID_A }

    // Client A starts reading under 'pending' key; Client B force-reads under changed 'failure' key and finishes first.
    const slowA = readCheckRuns(ghA, pendingItem)
    await vi.waitFor(() => expect(reqA).toHaveBeenCalledTimes(1))
    const freshB = await readCheckRuns(ghB, failedItem, true)
    expect(freshB.runs[0].name).toBe('new-failure')

    // Releasing slow Client A reconciles Client A's promise, L1, and recentFor to 'new-failure' instead of clobbering IDB!
    releaseSlowA?.()
    const resolvedA = await slowA
    expect(resolvedA.runs[0].name).toBe('new-failure')
    expect((await peekCheckRuns(ghA, failedItem))?.runs.runs[0].name).toBe('new-failure')
    // Re-reading on Client A with failedItem hits reconciled warm entry with 0 extra network calls!
    const callsBefore = reqA.mock.calls.length
    expect((await readCheckRuns(ghA, failedItem)).runs[0].name).toBe('new-failure')
    expect(reqA.mock.calls.length).toBe(callsBefore)

    // Definitive FORBIDDEN on force refresh purges check runs from both clients' L1 and IndexedDB!
    modeB = 'forbidden'
    await expect(readCheckRuns(ghB, failedItem, true)).rejects.toBeInstanceOf(ForbiddenError)
    expect(peekCheckRunsSync(ghB, failedItem)).toBeNull()
    expect(peekCheckRunsSync(ghA, failedItem)).toBeNull()
    expect(await wB.get('view', 'checks:PR_ORD')).toBeUndefined()

    wA.close()
    wB.close()
    await deleteWarm(ws)
  })

  it('never attributes H2 checks to H1, reconciles losing checks during concurrent diff reads, and hooks peer removal on first-ever readIssue', async () => {
    const ws = wsId('round6-checks-heads-concurrent-and-first-issue')
    const wA = openWarm(ws, 'tok')
    const wB = openWarm(ws, 'tok')

    // 1. Different heads (H1 failing on Tab A vs H2 passing on Tab B): Tab A never adopts H2's passing checks!
    let releaseH1: (() => void) | undefined
    const h1Gate = new Promise<void>((resolve) => (releaseH1 = resolve))
    const reqH1 = vi.fn(async () => {
      await h1Gate
      return {
        data: {
          node: {
            commits: {
              nodes: [
                {
                  commit: {
                    id: 'C1',
                    oid: OID_A,
                    statusCheckRollup: {
                      contexts: {
                        totalCount: 1,
                        nodes: [
                          {
                            kind: 'CheckRun',
                            name: 'Fail on H1',
                            status: 'COMPLETED',
                            conclusion: 'FAILURE',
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
    })
    const reqH2 = vi.fn(async () => ({
      data: {
        node: {
          commits: {
            nodes: [
              {
                commit: {
                  id: 'C2',
                  oid: OID_B,
                  statusCheckRollup: {
                    contexts: {
                      totalCount: 1,
                      nodes: [
                        {
                          kind: 'CheckRun',
                          name: 'Success on H2',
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
    }))
    const ghA = { request: reqH1 } as unknown as GitHub
    const ghB = { request: reqH2 } as unknown as GitHub
    attachWarm(ghA, wA)
    attachWarm(ghB, wB)

    const h1Sub = { id: 'PR_HEADS', updatedAt: '2026-11-30T10:00:00Z', checks: 'failure' as const, headOid: OID_A }
    const h2Sub = { id: 'PR_HEADS', updatedAt: '2026-11-30T10:05:00Z', checks: 'success' as const, headOid: OID_B }
    const pH1 = readCheckRuns(ghA, h1Sub)
    await vi.waitFor(() => expect(reqH1).toHaveBeenCalledTimes(1))
    expect((await readCheckRuns(ghB, h2Sub, true)).runs[0].name).toBe('Success on H2')
    releaseH1?.()
    // Tab A MUST still receive 'Fail on H1' (never 'Success on H2'), while disk keeps H2's 'Success on H2'!
    expect((await pH1).runs[0].name).toBe('Fail on H1')
    expect((await peekCheckRuns(ghB, h2Sub))?.runs.runs[0].name).toBe('Success on H2')

    // 2. Concurrent diff read (`readRange` clearing `keyVer` on activeReads -> 0) must NOT break check-run reconciliation!
    let releaseSlowCheck: (() => void) | undefined
    const slowCheckGate = new Promise<void>((resolve) => (releaseSlowCheck = resolve))
    const reqSlow = vi.fn(async () => {
      await slowCheckGate
      return {
        data: {
          repository: {
            object: {
              id: 'CC1',
              statusCheckRollup: {
                contexts: {
                  totalCount: 1,
                  nodes: [
                    { kind: 'CheckRun', name: 'Old CI', status: 'IN_PROGRESS', conclusion: null, detailsUrl: null },
                  ],
                },
              },
            },
          },
        },
        errors: [],
      }
    })
    const reqFast = vi.fn(async () => ({
      data: {
        repository: {
          object: {
            id: 'CC1',
            statusCheckRollup: {
              contexts: {
                totalCount: 1,
                nodes: [
                  { kind: 'CheckRun', name: 'New CI', status: 'COMPLETED', conclusion: 'SUCCESS', detailsUrl: null },
                ],
              },
            },
          },
        },
      },
      errors: [],
    }))
    const ghSlow = {
      request: reqSlow,
      rest: vi.fn().mockResolvedValue({ merge_base_commit: { sha: OID_A }, files: [] }),
    } as unknown as GitHub
    const ghFast = { request: reqFast } as unknown as GitHub
    attachWarm(ghSlow, wA)
    attachWarm(ghFast, wB)

    const slowCommit = readCommitRuns(ghSlow, 'acme/web', OID_A, 'k-conc')
    await vi.waitFor(() => expect(reqSlow).toHaveBeenCalledTimes(1))
    expect((await readCommitRuns(ghFast, 'acme/web', OID_A, 'k-conc', true)).runs[0].name).toBe('New CI')
    // Start a concurrent Git cache read (`readRange`) right as the losing check write reconciles!
    const concurrentDiff = readRange(ghSlow, 'acme/web', OID_A, OID_B)
    releaseSlowCheck?.()
    const [reconciled] = await Promise.all([slowCommit, concurrentDiff])
    expect(reconciled.runs[0].name).toBe('New CI')
    expect((await peekCommitRuns(ghSlow, 'acme/web', OID_A, 'k-conc'))?.runs.runs[0].name).toBe('New CI')

    // 3. First-ever readIssue() on a fresh client installs hookIssueRemove immediately so peer purge blocks caching!
    const wFreshA = openWarm(ws, 'tok')
    const wFreshB = openWarm(ws, 'tok')
    let releaseFirstIssue: (() => void) | undefined
    const firstIssueGate = new Promise<void>((resolve) => (releaseFirstIssue = resolve))
    const reqFirstIssue = vi.fn(async () => {
      await firstIssueGate
      return { data: { repository: { issue: makeRawIssue('OPEN', 'Access-lost issue') } }, errors: [] }
    })
    const ghFirstA = { request: reqFirstIssue } as unknown as GitHub
    attachWarm(ghFirstA, wFreshA)
    const firstRead = readIssue(ghFirstA, { repo: 'acme/web', number: 88 }, 'v1')
    await vi.waitFor(() => expect(reqFirstIssue).toHaveBeenCalledTimes(1))
    await wFreshB.remove('view', 'issue:acme/web#88')
    releaseFirstIssue?.()
    await firstRead
    expect(peekIssueSync(ghFirstA, { repo: 'acme/web', number: 88 })).toBeNull()
    expect(await wFreshA.get('view', 'issue:acme/web#88')).toBeUndefined()

    wA.close()
    wB.close()
    wFreshA.close()
    wFreshB.close()
    await deleteWarm(ws)
  })

  it('keeps newer H2 checks intact on delayed H1 refusal and rechecks branch standing when peer updates activity ETag', async () => {
    const ws = wsId('round7-checks-refusal-and-branch-validator')
    const wA = openWarm(ws, 'tok')
    const wB = openWarm(ws, 'tok')

    // 1. Delayed H1 NOT_FOUND refusal must NOT delete H2 checks already persisted by Tab B, and H1 must not peek H2.
    let releaseH1: (() => void) | undefined
    const h1Gate = new Promise<void>((resolve) => (releaseH1 = resolve))
    const reqH1 = vi.fn(async () => {
      await h1Gate
      return { data: { node: null }, errors: [{ type: 'NOT_FOUND', message: 'Gone on H1' }] }
    })
    const reqH2 = vi.fn(async () => ({
      data: {
        node: {
          commits: {
            nodes: [
              {
                commit: {
                  id: 'C2',
                  oid: OID_B,
                  statusCheckRollup: {
                    contexts: {
                      totalCount: 1,
                      nodes: [
                        {
                          kind: 'CheckRun',
                          name: 'Success on H2',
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
    }))
    const ghA = { request: reqH1 } as unknown as GitHub
    const ghB = { request: reqH2 } as unknown as GitHub
    attachWarm(ghA, wA)
    attachWarm(ghB, wB)

    const h1Sub = { id: 'PR_R7', updatedAt: '2026-11-30T10:00:00Z', checks: 'failure' as const, headOid: OID_A }
    const h2Sub = { id: 'PR_R7', updatedAt: '2026-11-30T10:05:00Z', checks: 'success' as const, headOid: OID_B }
    const pH1 = readCheckRuns(ghA, h1Sub)
    await vi.waitFor(() => expect(reqH1).toHaveBeenCalledTimes(1))
    expect((await readCheckRuns(ghB, h2Sub, true)).runs[0].name).toBe('Success on H2')
    releaseH1?.()
    await expect(pH1).rejects.toBeInstanceOf(NotFoundError)
    // Wait for conditional warm.remove transaction to settle.
    await new Promise((resolve) => setTimeout(resolve, 25))
    expect((await peekCheckRuns(ghB, h2Sub))?.runs.runs[0].name).toBe('Success on H2')
    expect(await peekCheckRuns(ghA, h1Sub)).toBeNull()

    // 2. Peer-updated repo activity ETag causes a 304 on Tab B whose hydrated memo carries the older validator -> must recheck standing!
    const now = Date.parse('2026-11-30T12:00:00Z')
    const pushTime = '2026-11-30T11:00:00Z'
    const repo: Repo = {
      id: 'R_VAL',
      owner: 'acme',
      ownerAvatar: '',
      name: 'web',
      fullName: 'acme/web',
      description: null,
      language: null,
      isPrivate: false,
      isArchived: false,
      pushedAt: pushTime,
      openIssues: 0,
      openPrs: 0,
      issues: 0,
      prs: 0,
    }
    let repoEtag = '"r1"'
    let headOid = OID_A
    let standingCallsB = 0
    const makeFetch = (onStanding?: () => void) =>
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
        const headers = new Headers(init?.headers)
        const inm = headers.get('if-none-match')
        if (url.includes('/activity?')) {
          if (url.includes('actor=ali')) {
            if (inm === '"a1"') return new Response(null, { status: 304 })
            return new Response(
              JSON.stringify([
                {
                  ref: 'refs/heads/shared',
                  timestamp: pushTime,
                  activity_type: 'push',
                  actor: { login: 'ali', avatar_url: '' },
                },
              ]),
              { status: 200, headers: { 'content-type': 'application/json', etag: '"a1"' } },
            )
          }
          if (inm === repoEtag) return new Response(null, { status: 304 })
          return new Response(
            JSON.stringify([
              {
                ref: 'refs/heads/shared',
                timestamp: pushTime,
                activity_type: 'push',
                actor: { login: 'bob', avatar_url: '' },
              },
            ]),
            { status: 200, headers: { 'content-type': 'application/json', etag: repoEtag } },
          )
        }
        onStanding?.()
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
      })

    const origFetch = globalThis.fetch
    try {
      const ghBranchA = createGitHub('tok', { warm: wA })
      globalThis.fetch = makeFetch()
      const r1 = await readOwnBranches(ghBranchA, 'ali', [repo], now, new Set(), { known: new Map() })
      expect(r1.branches[0].head).toBe(OID_A)
      const memoH1 = new Map(r1.checked)

      // Collaborator pushes H2: Tab A updates repo ETag in IDB to "r2" and observes H2.
      repoEtag = '"r2"'
      headOid = OID_B
      const r2 = await readOwnBranches(ghBranchA, 'ali', [repo], now + 60_000, new Set(), { known: r1.checked })
      expect(r2.branches[0].head).toBe(OID_B)

      // Fresh Tab B hydrated memoH1 (validator '"a1"\0"r1"') before collaborator push; its activity calls read '"a1"' & '"r2"'
      // from IDB and both get 304 -> validator mismatch MUST force standing() and observe H2!
      const ghBranchB = createGitHub('tok', { warm: wB })
      globalThis.fetch = makeFetch(() => standingCallsB++)
      const rB = await readOwnBranches(ghBranchB, 'ali', [repo], now + 65_000, new Set(), { known: memoH1 })
      expect(standingCallsB).toBe(1)
      expect(rB.branches[0].head).toBe(OID_B)
    } finally {
      globalThis.fetch = origFetch
      wA.close()
      wB.close()
      await deleteWarm(ws)
    }
  })
})
