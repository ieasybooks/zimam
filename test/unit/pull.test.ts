import { describe, expect, it } from 'vitest'

import { readChanges, readFiles } from '@/lib/changes'
import type { GitHub } from '@/lib/github'
import { readFileSummaries, readPull } from '@/lib/pull'

const REF = { repo: 'acme/web', number: 1 }
const pageOf = (nodes: unknown[], more: boolean) => ({
  pageInfo: { hasNextPage: more, endCursor: more ? 'next' : null },
  nodes,
})

// A comment on a pull request's timeline, the `n`th minute of 2026.
const comment = (n: number) => ({
  kind: 'IssueComment',
  id: `c${n}`,
  url: '',
  author: null,
  authorAssociation: 'NONE',
  createdAt: new Date(Date.UTC(2026, 0, 1, 0, n)).toISOString(),
  lastEditedAt: null,
  bodyHTML: '<p>hi</p>',
  isMinimized: false,
  minimizedReason: null,
})

// A pull request whose timeline holds `pages` pages of 100 comments, each page asked for in turn.
function pullWith(pages: number) {
  let timelineAsked = 1
  const timelinePage = () => {
    const from = (timelineAsked - 1) * 100
    return pageOf(
      Array.from({ length: 100 }, (_, index) => comment(from + index)),
      timelineAsked < pages,
    )
  }
  const raw = {
    id: 'P1',
    url: 'https://github.com/acme/web/pull/1',
    title: 'Long talk',
    state: 'OPEN',
    isDraft: false,
    author: null,
    authorAssociation: 'NONE',
    createdAt: '2026-01-01T00:00:00Z',
    lastEditedAt: null,
    bodyHTML: '',
    mergedBy: null,
    mergedAt: null,
    updatedAt: '2026-01-02T00:00:00Z',
    baseRefName: 'main',
    headRefName: 'talk',
    baseRefOid: 'base',
    headRefOid: 'head',
    headRepositoryOwner: { login: 'acme' },
    isCrossRepository: false,
    additions: 0,
    deletions: 0,
    changedFiles: 0,
    reviewDecision: null,
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
    labels: { nodes: [] },
    assignees: { nodes: [] },
    reviewRequests: { nodes: [] },
    latestOpinionatedReviews: { nodes: [] },
    commits: { totalCount: 0, nodes: [] },
    lastCommit: { nodes: [] },
    files: pageOf([], false),
    timelineItems: timelinePage(),
    reviewThreads: pageOf([], false),
  }
  const gh = {
    request: async () => ({ data: { repository: { pullRequest: raw } }, errors: [] }),
    query: async (query: string) => {
      if (!query.includes('timelineItems')) throw new Error(`unexpected: ${query}`)
      timelineAsked++
      return { node: { timelineItems: timelinePage() } }
    },
  } as unknown as GitHub
  return gh
}

describe('reading a pull request', () => {
  it('says when its conversation goes on past what it reads', async () => {
    const short = await readPull(pullWith(3), REF)
    expect(short.entries).toHaveLength(300)
    expect(short.cut).toBe(false)

    // As many pages as it reads, and one more.
    const long = await readPull(pullWith(10), REF)
    expect(long.entries).toHaveLength(900)
    expect(long.cut).toBe(true)
    // Exactly as many pages as it reads is all of it.
    expect((await readPull(pullWith(9), REF)).cut).toBe(false)
  })
})

const changedFile = (n: number, at = 'head', status = 'added') => ({
  filename: `f${n}.ts`,
  status,
  additions: 1,
  deletions: 0,
  sha: `s${n}`,
  contents_url: `https://api.github.com/repos/${REF.repo}/contents/f${n}.ts?ref=${at}`,
})

// GitHub's answers for a pull request changing `total` files, which it lists up to 3,000 of, as a comparison does up to
// 300, and the requests asked of it. Its list is at `listedAt`, the head, unless a push moved it on.
function gitHubChanging(total: number, listed = Math.min(total, 3000), listedAt = 'head', rules = true) {
  const asked: string[] = []
  const gh = {
    rest: async (path: string) => {
      asked.push(path)
      if (path.includes('/compare/'))
        return {
          merge_base_commit: { sha: 'base' },
          files: Array.from({ length: Math.min(total, 300) }, (_, n) => changedFile(n)),
        }
      const page = Number(/[?&]page=(\d+)/.exec(path)![1])
      const from = (page - 1) * 100
      return Array.from({ length: Math.max(0, Math.min(100, listed - from)) }, (_, n) =>
        // A removed file is at the base, wherever the head is.
        n === 0 ? changedFile(from, 'base', 'removed') : changedFile(from + n, listedAt),
      )
    },
    // The .gitattributes, which the repository has none of, or which GitHub couldn't give.
    request: async () => {
      if (!rules) throw new Error('rate limited')
      return { data: { repository: { f0: null } }, errors: [] }
    },
  } as unknown as GitHub
  const heads = { repo: REF.repo, baseOid: 'base', headOid: 'head' }
  return { gh, heads, pull: { number: REF.number, changedFiles: total }, asked }
}

// What a pull request changing `total` files changed, as gitHubChanging() has it. Two branches compared alone have only
// the comparison's.
function changing(total: number, listed = Math.min(total, 3000), compared = false, listedAt = 'head', rules = true) {
  const { gh, heads, pull, asked } = gitHubChanging(total, listed, listedAt, rules)
  return readChanges(gh, compared ? heads : { ...heads, pull }).then((read) => ({ ...read, asked }))
}

// A pull request of `pages` pages of 100 changed files, as its files alone are read: at h1, until a push to h2 after
// `pushedAfter` of them are read.
function filesIn(pages: number, pushedAfter = pages) {
  let asked = 0
  const page = () => {
    const head = asked < pushedAfter ? 'h1' : 'h2'
    asked++
    const nodes = Array.from({ length: 100 }, (_, n) => ({ path: `f${asked}-${n}`, viewerViewedState: 'VIEWED' }))
    return { node: { headRefOid: head, files: pageOf(nodes, asked < pages) } }
  }
  return { query: async () => page() } as unknown as GitHub
}

describe("reading a pull request's files alone", () => {
  it('says whether it read them all, as far as its page reads them', async () => {
    expect(await readFileSummaries(filesIn(10), 'P1', 'h1')).toMatchObject({ whole: true })
    const cut = await readFileSummaries(filesIn(11), 'P1', 'h1')
    expect(cut.files).toHaveLength(1000)
    expect(cut.whole).toBe(false)
  })

  it('fails once a push moved the head on, as GitHub lists the newest head’s files', async () => {
    await expect(readFileSummaries(filesIn(1), 'P1', 'h0')).rejects.toThrow()
  })

  it('fails when a push comes between its pages, whose rest would be the new head’s', async () => {
    await expect(readFileSummaries(filesIn(3, 1), 'P1', 'h1')).rejects.toThrow()
  })

  it('says which came from another path, renamed or copied, as GitHub says when asked', async () => {
    const types = ['RENAMED', 'COPIED', 'MODIFIED', 'ADDED', 'DELETED', 'CHANGED']
    const nodes = types.map((changeType) => ({ path: changeType, viewerViewedState: 'UNVIEWED', changeType }))
    const asked: string[] = []
    const answer = { node: { headRefOid: 'h1', files: pageOf(nodes, false) } }
    const gh = { query: async (query: string) => (asked.push(query), answer) } as unknown as GitHub
    const { files } = await readFileSummaries(gh, 'P1', 'h1')
    expect(files.filter((file) => file.renamed).map((file) => file.path)).toEqual(['RENAMED', 'COPIED'])
    expect(asked[0]).toContain('nodes { path viewerViewedState changeType }')
  })
})

describe('reading what a pull request changed', () => {
  it('says GitHub may have left files out whenever its list is as long as it gives', async () => {
    expect((await changing(250)).changes.capped).toBe(false)
    expect((await changing(2999)).changes.capped).toBe(false)
    const many = await changing(3412)
    expect(many.changes.files).toHaveLength(3000)
    expect(many.changes.capped).toBe(true)
    // A push between GitHub's count and its list added files past what it lists: the count can't tell.
    expect((await changing(3000)).changes.capped).toBe(true)
    expect((await changing(2990, 3000)).changes.capped).toBe(true)
    // A push between them took files out: the list is short, but not cut.
    expect((await changing(400, 350)).changes.capped).toBe(false)
  })

  it('fails when a push since the comparison lists another head’s files, whose versions the page doesn’t show', async () => {
    await expect(changing(400, 400, false, 'newer')).rejects.toThrow()
    expect((await changing(400)).changes.files).toHaveLength(400)
  })

  it('reads the files alone as the page does, past the comparison, without the .gitattributes', async () => {
    const { gh, heads, pull, asked } = gitHubChanging(412, 412, 'head', false)
    expect((await readFiles(gh, { ...heads, pull })).files).toHaveLength(412)
    expect(asked).toHaveLength(6)
  })

  it('fails when the .gitattributes can’t be read, rather than read as there being none', async () => {
    expect((await changing(2)).attributes).toBeNull()
    await expect(changing(2, 2, false, 'head', false)).rejects.toThrow()
  })

  it('reads two branches compared from the comparison alone, which lists their first 300 files', async () => {
    const few = await changing(250, 250, true)
    expect(few.changes.capped).toBe(false)
    const many = await changing(412, 412, true)
    expect(many.changes.files).toHaveLength(300)
    expect(many.changes.capped).toBe(true)
    expect(many.asked.filter((path) => !path.includes('/compare/'))).toEqual([])
  })
})
