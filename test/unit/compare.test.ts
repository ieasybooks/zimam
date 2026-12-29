import { describe, expect, it } from 'vitest'

import { MissingBranch, readBranches, readComparison, searchBranches } from '@/lib/compare'
import type { GitHub, QueryError } from '@/lib/github'

// GitHub answering one query with `data`, and what it was asked.
function answering(data: unknown, errors: QueryError[] = []) {
  const asked: Record<string, unknown>[] = []
  const gh = {
    request: async (_query: string, variables: Record<string, unknown>) => {
      asked.push(variables)
      return { data, errors }
    },
  } as unknown as GitHub
  return { gh, asked }
}

const commit = (oid: string, checks: string | null = null, login = 'ali') => ({
  oid,
  abbreviatedOid: oid.slice(0, 7),
  messageHeadline: `Commit ${oid}`,
  messageBody: '',
  committedDate: '2026-11-28T10:00:00Z',
  author: { name: 'Ali', avatarUrl: '', user: { login } },
  statusCheckRollup: checks && { state: checks },
  parents: { nodes: [{ oid: 'parent' }] },
})

// The newest page of the head's commits, all of them: none before.
const newest = (...nodes: unknown[]) => ({
  totalCount: nodes.length,
  pageInfo: { hasPreviousPage: false, startCursor: null },
  nodes,
})

const repository = (compare: unknown, pulls: unknown[] = []) => ({
  repository: { ref: { target: { oid: 'b1' }, compare }, pullRequests: { nodes: pulls } },
})

const oids = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, n) => `h${from + n}`)

/**
 * GitHub comparing branches whose head has `total` commits, 100 to a page from the newest, each cursor naming the
 * commits before it, and what it was asked. Past the newest page, the branches are at `moved`: where they were unless
 * a test moves either.
 */
function gitHubComparing(total: number, moved: { base?: string; head?: string } = {}) {
  const asked: Record<string, unknown>[] = []
  const pageTo = (to: number) => ({
    pageInfo: { hasPreviousPage: to > 100, startCursor: `c${to - 100}` },
    nodes: oids(Math.max(1, to - 99), to).map((oid) => commit(oid, oid === `h${total}` ? 'FAILURE' : null, 'sara')),
  })
  const gh = {
    request: async (_query: string, variables: Record<string, unknown>) => {
      asked.push(variables)
      const before = variables.before as string | undefined
      if (!before)
        return {
          data: repository({
            behindBy: 0,
            status: 'AHEAD',
            headTarget: { oid: `h${total}` },
            commits: { totalCount: total, ...pageTo(total) },
          }),
          errors: [],
        }
      const ref = {
        target: { oid: moved.base ?? 'b1' },
        compare: { headTarget: { oid: moved.head ?? `h${total}` }, commits: pageTo(Number(before.slice(1))) },
      }
      return { data: { repository: { ref } }, errors: [] }
    },
  } as unknown as GitHub
  return { gh, asked }
}

describe('two branches compared', () => {
  it('read where each is, how far apart, the commits on the head, and its last commit’s checks and author', async () => {
    const { gh, asked } = answering(
      repository({
        behindBy: 5,
        status: 'DIVERGED',
        headTarget: { oid: 'h2' },
        commits: newest(commit('h1'), commit('h2', 'PENDING', 'sara')),
      }),
    )
    const found = await readComparison(gh, { repo: 'acme/web', base: 'main', head: 'feat/x' })
    expect(asked[0]).toMatchObject({
      owner: 'acme',
      name: 'web',
      base: 'refs/heads/main',
      head: 'feat/x',
      headName: 'feat/x',
    })
    expect(found).toMatchObject({
      baseOid: 'b1',
      headOid: 'h2',
      behind: 5,
      standing: 'diverged',
      commitCount: 2,
      checks: 'pending',
      author: 'sara',
      pull: null,
    })
    expect(found.commits.map((each) => each.oid)).toEqual(['h1', 'h2'])
  })

  it('read a fork’s head by its branch', async () => {
    const { gh, asked } = answering(
      repository({ behindBy: 0, status: 'AHEAD', headTarget: { oid: 'h1' }, commits: newest(commit('h1', 'FAILURE')) }),
    )
    const found = await readComparison(gh, { repo: 'acme/web', base: 'main', head: 'ali:feat' })
    expect(asked[0]).toMatchObject({ head: 'ali:feat', headName: 'feat' })
    expect(found.checks).toBe('failure')
  })

  it('read all the head’s commits, the newest page first, then those before it as far back as 1,000', async () => {
    const short = gitHubComparing(250)
    const found = await readComparison(short.gh, { repo: 'acme/web', base: 'main', head: 'ali:feat' })
    expect(found.commits.map((each) => each.oid)).toEqual(oids(1, 250))
    expect(found).toMatchObject({ commitCount: 250, checks: 'failure', author: 'sara' })
    // Each page before the newest asks for the same two branches, before the page after it.
    expect(short.asked.slice(1)).toEqual([
      { owner: 'acme', name: 'web', base: 'refs/heads/main', head: 'ali:feat', before: 'c150' },
      { owner: 'acme', name: 'web', base: 'refs/heads/main', head: 'ali:feat', before: 'c50' },
    ])
    // Past 10 pages, the oldest are left out.
    const long = await readComparison(gitHubComparing(1500).gh, { repo: 'acme/web', base: 'main', head: 'feat' })
    expect(long.commits.map((each) => each.oid)).toEqual(oids(501, 1500))
    expect(long.commitCount).toBe(1500)
  })

  it('read none on a head with nothing the base hasn’t, and no checks or author', async () => {
    const { gh, asked } = answering(
      repository({ behindBy: 3, status: 'BEHIND', headTarget: { oid: 'h0' }, commits: newest() }),
    )
    const found = await readComparison(gh, { repo: 'acme/web', base: 'main', head: 'feat' })
    expect(found).toMatchObject({ commits: [], commitCount: 0, checks: null, author: null })
    expect(asked).toHaveLength(1)
  })

  it('keep the pages before the newest as read before with the branches where they were, and read them anew else', async () => {
    const ref = { repo: 'acme/web', base: 'main', head: 'feat' }
    const before = await readComparison(gitHubComparing(250).gh, ref)
    const again = gitHubComparing(250)
    const found = await readComparison(again.gh, ref, before)
    expect(found.commits.map((each) => each.oid)).toEqual(oids(1, 250))
    expect(again.asked).toHaveLength(1)
    const moved = gitHubComparing(250)
    await readComparison(moved.gh, ref, { ...before, baseOid: 'b0' })
    expect(moved.asked).toHaveLength(3)
  })

  it('fail once either branch moves while the pages before the newest are read', async () => {
    const ref = { repo: 'acme/web', base: 'main', head: 'feat' }
    await expect(readComparison(gitHubComparing(250, { base: 'b2' }).gh, ref)).rejects.toThrow('moved on')
    await expect(readComparison(gitHubComparing(250, { head: 'h300' }).gh, ref)).rejects.toThrow('moved on')
  })

  it('find the open pull request from the head, not one from another fork’s branch of the same name', async () => {
    const compare = {
      behindBy: 0,
      status: 'AHEAD',
      headTarget: { oid: 'h1' },
      commits: newest(commit('h1')),
    }
    const pulls = [
      { number: 7, headRepositoryOwner: { login: 'someone' } },
      { number: 9, headRepositoryOwner: { login: 'Acme' } },
    ]
    const own = await readComparison(answering(repository(compare, pulls)).gh, {
      repo: 'acme/web',
      base: 'main',
      head: 'feat',
    })
    expect(own.pull).toEqual({ repo: 'acme/web', number: 9 })
    const other = await readComparison(answering(repository(compare, pulls.slice(1))).gh, {
      repo: 'acme/web',
      base: 'main',
      head: 'someone:feat',
    })
    expect(other.pull).toBeNull()
  })

  it('say which branch isn’t there', async () => {
    const noBase = answering({ repository: { ref: null, pullRequests: { nodes: [] } } })
    await expect(readComparison(noBase.gh, { repo: 'acme/web', base: 'gone', head: 'feat' })).rejects.toEqual(
      new MissingBranch('gone'),
    )
    const noHead = answering(repository(null), [{ type: 'NOT_FOUND', message: "Could not resolve head ref 'feat'." }])
    const error = await readComparison(noHead.gh, { repo: 'acme/web', base: 'main', head: 'feat' }).catch((e) => e)
    expect(error).toBeInstanceOf(MissingBranch)
    expect(error.branch).toBe('feat')
  })

  it('fail, not miss a branch, when GitHub can’t compare two it has', async () => {
    const { gh } = answering(repository(null), [{ message: 'Something went wrong while executing your query.' }])
    const error = await readComparison(gh, { repo: 'acme/web', base: 'main', head: 'feat' }).catch((e) => e)
    expect(error).not.toBeInstanceOf(MissingBranch)
    expect(error.message).toBe('Something went wrong while executing your query.')
  })
})

// GitHub answering for the branches by name, and its record of the repository's activity, the latest first.
function branchesOf(named: { name: string; at?: string }[], activity: unknown[] | Error, total = named.length) {
  const asked: { query?: Record<string, unknown>; rest?: string } = {}
  const gh = {
    request: async (_query: string, variables: Record<string, unknown>) => {
      asked.query = variables
      const nodes = named.map(({ name, at }) => ({
        name,
        target: at ? { committedDate: at, author: { name: 'Ali', avatarUrl: 'a.png', user: { login: 'ali' } } } : {},
      }))
      return {
        data: { repository: { defaultBranchRef: { name: 'main' }, refs: { totalCount: total, nodes } } },
        errors: [],
      }
    },
    restKept: async (path: string) => {
      asked.rest = path
      if (activity instanceof Error) throw activity
      return activity
    },
  } as unknown as GitHub
  return { gh, asked }
}

// A change to a branch in GitHub's record of a repository's activity.
const change = (ref: string, type: string, at: string, login = 'sara') => ({
  ref: `refs/heads/${ref}`,
  activity_type: type,
  timestamp: at,
  actor: { login, avatar_url: `${login}.png` },
})

describe('a repository’s branches', () => {
  it('come pushed last first, then by their last commit, each once', async () => {
    const { gh, asked } = branchesOf(
      [
        { name: 'a-old', at: '2026-10-01T00:00:00Z' },
        { name: 'b-newer', at: '2026-11-01T00:00:00Z' },
        { name: 'feat', at: '2026-11-20T00:00:00Z' },
        { name: 'main', at: '2026-11-28T00:00:00Z' },
      ],
      [
        change('feat', 'push', '2026-11-29T10:00:00Z'),
        change('main', 'pr_merge', '2026-11-29T09:00:00Z', 'ali'),
        change('feat', 'branch_creation', '2026-11-28T09:00:00Z'),
      ],
    )
    const found = await readBranches(gh, 'acme/web')
    expect(asked.rest).toBe('/repos/acme/web/activity?time_period=month&per_page=100')
    expect(found.defaultBranch).toBe('main')
    expect(found.branches.map((each) => each.name)).toEqual(['feat', 'main', 'b-newer', 'a-old'])
    expect(found.branches[0]).toEqual({
      name: 'feat',
      at: '2026-11-29T10:00:00Z',
      author: { login: 'sara', name: 'sara', avatarUrl: 'sara.png' },
    })
  })

  it('leave out a branch deleted since its pushes, and one gone from a list that has every branch', async () => {
    const { gh } = branchesOf(
      [{ name: 'main', at: '2026-11-28T00:00:00Z' }],
      [
        change('gone', 'branch_deletion', '2026-11-29T10:00:00Z'),
        change('gone', 'push', '2026-11-29T09:00:00Z'),
        change('also-gone', 'push', '2026-11-29T08:00:00Z'),
      ],
    )
    expect((await readBranches(gh, 'acme/web')).branches.map((each) => each.name)).toEqual(['main'])
    // Past the first 100 by name, a branch pushed to may be one the list doesn't reach.
    const many = branchesOf(
      [{ name: 'main', at: '2026-11-28T00:00:00Z' }],
      [change('feat', 'push', '2026-11-29T09:00:00Z')],
      140,
    )
    expect((await readBranches(many.gh, 'acme/web')).branches.map((each) => each.name)).toEqual(['feat', 'main'])
  })

  it('list by name and last commit alone when GitHub keeps its activity from the token', async () => {
    const { gh } = branchesOf([{ name: 'feat', at: '2026-11-20T00:00:00Z' }, { name: 'odd' }], new Error('Forbidden'))
    const found = await readBranches(gh, 'acme/web')
    expect(found.branches).toEqual([
      { name: 'feat', at: '2026-11-20T00:00:00Z', author: { login: 'ali', name: 'Ali', avatarUrl: 'a.png' } },
      // A branch on a tag that isn't a commit's has no time.
      { name: 'odd', at: '', author: { login: null, name: '', avatarUrl: '' } },
    ])
  })

  it('say whether they’re all of them, and find the rest by a word in their names', async () => {
    const { gh, asked } = branchesOf([{ name: 'release/1.9', at: '2026-11-20T00:00:00Z' }], [], 6000)
    expect((await readBranches(gh, 'acme/web')).complete).toBe(false)
    expect((await searchBranches(gh, 'acme/web', 'release')).map((each) => each.name)).toEqual(['release/1.9'])
    expect(asked.query).toMatchObject({ owner: 'acme', name: 'web', query: 'release' })
    expect((await readBranches(branchesOf([{ name: 'main' }], []).gh, 'acme/web')).complete).toBe(true)
  })
})
