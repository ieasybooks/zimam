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

// A pull request's first answer, with nothing in its lists but what a test gives.
const rawPull = (lists: Record<string, unknown> = {}) => ({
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
  commits: { totalCount: 0, ...pageOf([], false) },
  files: pageOf([], false),
  timelineItems: pageOf([], false),
  reviewThreads: pageOf([], false),
  ...lists,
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
  const raw = rawPull({ timelineItems: timelinePage() })
  const gh = {
    request: async (query: string) => {
      if (query.includes('node(id: $id)') && query.includes('timelineItems')) {
        timelineAsked++
        return { data: { node: { timelineItems: timelinePage() } }, errors: [] }
      }
      return { data: { repository: { pullRequest: raw } }, errors: [] }
    },
  } as unknown as GitHub
  return gh
}

// The `n`th commit of a pull request, from its first, as GitHub's GraphQL reads it, with the checks given.
const pullCommit = (n: number, checks: string | null = null) => ({
  oid: `c${n}`,
  abbreviatedOid: `c${n}`,
  messageHeadline: `Commit ${n}`,
  messageBody: '',
  committedDate: '2026-11-28T10:00:00Z',
  author: { name: 'Ali', avatarUrl: '', user: { login: 'ali' } },
  statusCheckRollup: checks && { state: checks },
  parents: { nodes: [{ oid: `c${n - 1}` }] },
})
const commitsFrom = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, n) => `c${from + n}`)

/**
 * GitHub answering for a pull request of `total` commits, and what it was asked. Its list has the newest 250, 100 to a
 * page, at the head unless a push moves it on, each page counting `recounted`, as when its base moved: the head's
 * checks failed, the others' are none. Its comparison of the two ends lists them all, 100 to a page, as many as
 * `compared` counts: `shifted` along by as many places, with the two places `swapped`, or one `strange` to the list,
 * as when the two don't meet, and only those before `cut`, if it says. Unless it `refuses`, as a comparison too big to give in time. Its commits by
 * their IDs are all there, but `lost`, which GitHub can't read.
 */
function gitHubCommitting(
  total: number,
  {
    pushed = false,
    recounted = total,
    compared = total,
    shifted = 0,
    swapped = [] as number[],
    strange = -1,
    cut = total,
    refuses = false,
    lost = '',
  } = {},
) {
  const listedFrom = Math.max(0, total - 250)
  const windowPage = (from: number, count = total) => {
    const to = Math.min(from + 100, total)
    const nodes = Array.from({ length: to - from }, (_, n) => ({
      commit: pullCommit(from + n + 1, from + n + 1 === total ? 'FAILURE' : null),
    }))
    return { totalCount: count, pageInfo: { hasNextPage: to < total, endCursor: `w${to}` }, nodes }
  }
  // The comparison's order: the list's, but for the places swapped.
  const order = Array.from({ length: total }, (_, n) => n + 1)
  if (swapped.length) [order[swapped[0]], order[swapped[1]]] = [order[swapped[1]], order[swapped[0]]]
  const sha = (place: number) => (place === strange ? 'stranger' : `c${order[place]}`)
  const asked: { rest: string[]; ids: string[][]; pages: number } = { rest: [], ids: [], pages: 0 }
  const raw = rawPull({ commits: windowPage(listedFrom) })
  const gh = {
    request: async (query: string, variables: Record<string, unknown> = {}) => {
      if (query.includes('commits(first: 100, after: $after)')) {
        asked.pages++
        const from = Number((variables.after as string).slice(1))
        // Its count, as the page asks for it.
        const commits = {
          ...windowPage(from, recounted),
          totalCount: query.includes('totalCount') ? recounted : undefined,
        }
        return { data: { node: { headRefOid: pushed ? 'pushed' : 'head', commits } }, errors: [] }
      }
      return { data: { repository: { pullRequest: raw } }, errors: [] }
    },
    query: async (query: string, variables: Record<string, unknown>) => {
      if (query.includes('nodes(ids:')) {
        const ids = variables.ids as string[]
        asked.ids.push(ids)
        return { nodes: ids.map((id) => (id === `N_${lost}` ? null : pullCommit(Number(id.slice(3))))) }
      }
      throw new Error(`unexpected: ${query}`)
    },
    rest: async (path: string) => {
      asked.rest.push(path)
      if (refuses) throw new Error('GitHub answered 500')
      const page = Number(/[?&]page=(\d+)/.exec(path)![1])
      const from = (page - 1) * 100 + shifted
      const to = Math.min(page * 100 + shifted, total, cut)
      const commits = Array.from({ length: Math.max(0, to - from) }, (_, n) => ({
        sha: sha(from + n),
        node_id: `N_${sha(from + n)}`,
      }))
      return { total_commits: compared, commits }
    },
  } as unknown as GitHub
  return { gh, asked }
}

// A page of the comparison of the pull request's two ends, and the IDs of its commits from the `from`th to the `to`th.
const compare = (page: number) => `/repos/acme/web/compare/base...head?per_page=100&page=${page}`
const ids = (from: number, to: number) => commitsFrom(from, to).map((oid) => `N_${oid}`)
// The commits read of a pull request of 450, as GitHub answers.
const commitsRead = async (answers: Parameters<typeof gitHubCommitting>[1]) =>
  (await readPull(gitHubCommitting(450, answers).gh, REF)).commits.map((each) => each.oid)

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

  it('reads all its commits, oldest first, as far as GitHub lists them: its newest 250, and its head’s checks', async () => {
    for (const [total, pages] of [
      [100, 0],
      [120, 1],
      [250, 2],
    ]) {
      const { gh, asked } = gitHubCommitting(total)
      const read = await readPull(gh, REF)
      expect(read.commits.map((each) => each.oid)).toEqual(commitsFrom(1, total))
      expect(read.commitCount).toBe(total)
      expect(read.checks).toBe('failure')
      expect(asked).toEqual({ rest: [], ids: [], pages })
    }
  })

  it('reads those before the newest 250 from a comparison of its two ends, up to the page the two meet on', async () => {
    const short = gitHubCommitting(331)
    expect((await readPull(short.gh, REF)).commits.map((each) => each.oid)).toEqual(commitsFrom(1, 331))
    expect(short.asked).toEqual({ rest: [compare(1)], ids: [ids(1, 81)], pages: 2 })
    // 200 before them: the third page has the first listed, where the two meet.
    const long = gitHubCommitting(450)
    expect((await readPull(long.gh, REF)).commits.map((each) => each.oid)).toEqual(commitsFrom(1, 450))
    expect(long.asked).toEqual({ rest: [1, 2, 3].map(compare), ids: [ids(1, 100), ids(101, 200)], pages: 2 })
  })

  it('reads as far as 8 pages back before the newest 250, and leaves the oldest out', async () => {
    const { gh, asked } = gitHubCommitting(1250)
    const read = await readPull(gh, REF)
    expect(read.commits.map((each) => each.oid)).toEqual(commitsFrom(301, 1250))
    expect(read.commitCount).toBe(1250)
    expect(asked.rest.map((path) => Number(/&page=(\d+)/.exec(path)![1]))).toEqual([4, 5, 6, 7, 8, 9, 10, 11])
  })

  it('reads none before the newest 250 where the comparison doesn’t meet the list, or GitHub can’t give them', async () => {
    const listed = commitsFrom(201, 450)
    // It counts another number of commits, or lists them elsewhere.
    expect(await commitsRead({ compared: 451 })).toEqual(listed)
    expect(await commitsRead({ shifted: 1 })).toEqual(listed)
    // It lists none from where the list starts, or one there the list hasn't: they can't be seen to meet.
    expect(await commitsRead({ cut: 200 })).toEqual(listed)
    expect(await commitsRead({ strange: 220 })).toEqual(listed)
    expect(await commitsRead({ lost: 'c150' })).toEqual(listed)
    // It can't compare them, and the pull request opens all the same.
    expect(await commitsRead({ refuses: true })).toEqual(listed)
  })

  it('reads those before the newest 250 where the two order a few otherwise, but not across where they meet', async () => {
    // Two of those after where they meet change places in the comparison: it has the same ones there.
    const within = await readPull(gitHubCommitting(331, { swapped: [85, 86] }).gh, REF)
    expect(within.commits.map((each) => each.oid)).toEqual(commitsFrom(1, 331))
    // The comparison has the 101st before where the list starts, at the 100th: one of those listed, twice.
    const across = await readPull(gitHubCommitting(349, { swapped: [98, 100] }).gh, REF)
    expect(across.commits.map((each) => each.oid)).toEqual(commitsFrom(100, 349))
  })

  it('keeps those before the newest 250 as it read them before at the same two ends, and reads them anew at others', async () => {
    const before = await readPull(gitHubCommitting(331).gh, REF)
    const again = gitHubCommitting(331)
    expect((await readPull(again.gh, REF, undefined, before)).commits).toEqual(before.commits)
    expect(again.asked).toEqual({ rest: [], ids: [], pages: 2 })
    for (const moved of [{ headOid: 'older' }, { baseOid: 'older' }]) {
      const anew = gitHubCommitting(331)
      await readPull(anew.gh, REF, undefined, { ...before, ...moved })
      expect(anew.asked.rest).toEqual([compare(1)])
    }
  })

  it('fails when a push comes between the pages of its commits, or its base moves under them, which shifts the rest', async () => {
    await expect(readPull(gitHubCommitting(250, { pushed: true }).gh, REF)).rejects.toThrow('moved on')
    await expect(readPull(gitHubCommitting(250, { recounted: 230 }).gh, REF)).rejects.toThrow('moved on')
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
    return { data: { node: { headRefOid: head, files: pageOf(nodes, asked < pages) } }, errors: [] }
  }
  return { request: async () => page() } as unknown as GitHub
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
    const answer = { data: { node: { headRefOid: 'h1', files: pageOf(nodes, false) } }, errors: [] }
    const gh = { request: async (query: string) => (asked.push(query), answer) } as unknown as GitHub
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
