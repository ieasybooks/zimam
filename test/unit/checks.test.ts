import { describe, expect, it, vi } from 'vitest'

import { readCheckRuns, readCommitRuns } from '@/lib/checks'
import type { GitHub, QueryError } from '@/lib/github'
import type { Item } from '@/types'

type Context = Record<string, unknown> | null

const run = (overrides: Record<string, unknown>) => ({
  kind: 'CheckRun',
  name: 'test',
  status: 'COMPLETED',
  conclusion: 'SUCCESS',
  detailsUrl: 'https://github.com/acme/web/actions/runs/1',
  checkSuite: {
    app: { slug: 'github-actions' },
    workflowRun: { event: 'pull_request', workflow: { id: 'W_ci', name: 'CI' } },
  },
  ...overrides,
})

const status = (state: string) => ({
  kind: 'StatusContext',
  context: 'ci/circleci',
  state,
  targetUrl: '',
  description: 'Your tests passed',
})

const answer = (nodes: Context[], errors: QueryError[] = []) => ({
  data: {
    node: {
      commits: {
        nodes: [{ commit: { id: 'C1', statusCheckRollup: { contexts: { totalCount: nodes.length, nodes } } } }],
      },
    },
  },
  errors,
})

// A pull request's checks GitHub lists a hundred at a time: the page given, of these many, and whether more follow.
const firstPage = (nodes: Context[], totalCount: number, after: string | null) => ({
  data: {
    node: {
      commits: {
        nodes: [
          {
            commit: {
              id: 'C1',
              statusCheckRollup: {
                contexts: { totalCount, pageInfo: { hasNextPage: after !== null, endCursor: after }, nodes },
              },
            },
          },
        ],
      },
    },
  },
  errors: [],
})
const nextPage = (nodes: Context[], totalCount: number, after: string | null) => ({
  data: {
    node: {
      statusCheckRollup: {
        contexts: { totalCount, pageInfo: { hasNextPage: after !== null, endCursor: after }, nodes },
      },
    },
  },
  errors: [],
})

// A GitHub that gives these answers in turn.
const github = (...answers: object[]) => {
  const request = vi.fn()
  for (const each of answers) request.mockResolvedValueOnce(each)
  return { gh: { request } as unknown as GitHub, request }
}

// A hundred checks, each run once, named from this number on.
const page = (from: number) => Array.from({ length: 100 }, (_, index) => run({ name: `job ${from + index}` }))

const pr = { id: 'P1', updatedAt: '2026-11-22T00:00:00Z', checks: 'failure' } as Item

const read = async (...nodes: Context[]) => (await readCheckRuns(github(answer(nodes)).gh, pr)).runs

describe('readCheckRuns', () => {
  it('reads how a GitHub Actions job ended, with its workflow and log', async () => {
    expect(await read(run({}))).toEqual([
      { name: 'test', detail: 'CI', state: 'success', url: 'https://github.com/acme/web/actions/runs/1' },
    ])
    const states = await read(
      run({ name: 'a', conclusion: 'TIMED_OUT' }),
      run({ name: 'b', conclusion: 'CANCELLED' }),
      run({ name: 'c', conclusion: 'SKIPPED' }),
      run({ name: 'd', conclusion: 'NEUTRAL' }),
      run({ name: 'e', status: 'IN_PROGRESS', conclusion: null }),
      run({ name: 'f', status: 'QUEUED', conclusion: null }),
    )
    expect(Object.fromEntries(states.map((each) => [each.name, each.state]))).toEqual({
      a: 'failure',
      b: 'cancelled',
      c: 'skipped',
      d: 'skipped',
      e: 'pending',
      f: 'pending',
    })
  })

  it('reads a commit status from an older service', async () => {
    expect(await read(status('SUCCESS'))).toEqual([
      { name: 'ci/circleci', detail: 'Your tests passed', state: 'success', url: null },
    ])
    expect((await read(status('ERROR')))[0].state).toBe('failure')
    expect((await read(status('EXPECTED')))[0].state).toBe('pending')
  })

  it('lists failing checks first, then running, cancelled, passing and skipped ones', async () => {
    const runs = await read(
      run({ name: 'b', conclusion: 'SKIPPED' }),
      run({ name: 'a' }),
      run({ name: 'y', conclusion: 'CANCELLED' }),
      run({ name: 'c', status: 'IN_PROGRESS' }),
      run({ name: 'z', conclusion: 'FAILURE' }),
    )
    expect(runs.map((each) => each.name)).toEqual(['z', 'c', 'y', 'a', 'b'])
  })

  it('shows each check as it last ran, as GitHub does, counting the runs before neither here nor on GitHub', async () => {
    // A workflow started twice in a moment on the same commit: the first run is cancelled, the second passes. GitHub
    // lists the later one first or last, as it likes.
    const { gh } = github(
      answer([
        run({ databaseId: 11, name: 'Unit tests', conclusion: 'CANCELLED' }),
        run({ databaseId: 22, name: 'Lint' }),
        run({ databaseId: 12, name: 'Lint', conclusion: 'CANCELLED' }),
        run({ databaseId: 21, name: 'Unit tests' }),
        null,
      ]),
    )
    expect(await readCheckRuns(gh, pr)).toEqual({
      runs: [
        expect.objectContaining({ name: 'Lint', state: 'success' }),
        expect.objectContaining({ name: 'Unit tests', state: 'success' }),
      ],
      // The one GitHub left out may be one more on GitHub.
      unread: 1,
    })
    // A job re-run after it failed, and running.
    const rerun = await read(
      run({ databaseId: 31, name: 'e2e', conclusion: 'FAILURE' }),
      run({ databaseId: 32, name: 'e2e', status: 'IN_PROGRESS', conclusion: null }),
    )
    expect(rerun.map((each) => each.state)).toEqual(['pending'])
    // Cancelled with no run after it, it stays, as cancelled.
    expect((await read(run({ databaseId: 41, conclusion: 'CANCELLED' })))[0].state).toBe('cancelled')
  })

  it('keeps apart checks of the same name from other workflows, events or apps, and a status of that name', async () => {
    const runs = await read(
      run({ databaseId: 1, name: 'build', conclusion: 'FAILURE' }),
      run({
        databaseId: 2,
        name: 'build',
        checkSuite: {
          app: { slug: 'github-actions' },
          workflowRun: { event: 'pull_request', workflow: { id: 'W_docs', name: 'Docs' } },
        },
      }),
      run({
        databaseId: 3,
        name: 'build',
        checkSuite: {
          app: { slug: 'github-actions' },
          workflowRun: { event: 'push', workflow: { id: 'W_ci', name: 'CI' } },
        },
      }),
      run({ databaseId: 4, name: 'build', checkSuite: { app: { slug: 'buildkite' }, workflowRun: null } }),
      run({ databaseId: 5, name: 'build', checkSuite: { app: { slug: 'circleci' }, workflowRun: null } }),
      { ...status('SUCCESS'), context: 'build' },
    )
    expect(runs.map((each) => `${each.name} ${each.state}`)).toEqual([
      'build failure',
      'build success',
      'build success',
      'build success',
      'build success',
      'build success',
    ])
  })

  it('keeps apart two workflows that share a name', async () => {
    // Two files both named CI: the one that ran first failed.
    const runs = await read(
      run({ databaseId: 1, name: 'build', conclusion: 'FAILURE' }),
      run({
        databaseId: 2,
        name: 'build',
        checkSuite: {
          app: { slug: 'github-actions' },
          workflowRun: { event: 'pull_request', workflow: { id: 'W_backend', name: 'CI' } },
        },
      }),
    )
    expect(runs.map((each) => `${each.detail} / ${each.name} ${each.state}`)).toEqual([
      'CI / build failure',
      'CI / build success',
    ])
  })

  it('reads every page of checks, so a check whose runs fall on two pages is shown and counted once', async () => {
    // 60 checks, each run twice: the first runs failed, then all passed. GitHub lists the 120 runs a hundred at a time.
    const first = Array.from({ length: 60 }, (_, check) =>
      run({ databaseId: check + 1, name: `job ${check}`, conclusion: 'FAILURE' }),
    )
    const again = Array.from({ length: 60 }, (_, check) => run({ databaseId: check + 101, name: `job ${check}` }))
    const contexts = [...first, ...again]
    const { gh, request } = github(
      firstPage(contexts.slice(0, 100), 120, 'cursor-100'),
      nextPage(contexts.slice(100), 120, null),
    )
    const found = await readCheckRuns(gh, pr)
    expect(request.mock.calls[1][1]).toEqual({ id: 'C1', after: 'cursor-100' })
    expect(found.runs).toHaveLength(60)
    expect(found.runs.every((each) => each.state === 'success')).toBe(true)
    expect(found.unread).toBe(0)
  })

  it('reads ten pages of checks at most, and counts the rest as at most that many more', async () => {
    // GitHub had 1,050 when the first page was read, and 1,060 by the last.
    const { gh, request } = github(
      firstPage(page(0), 1050, 'cursor-1'),
      ...Array.from({ length: 9 }, (_, index) =>
        nextPage(page((index + 1) * 100), index < 8 ? 1050 : 1060, `cursor-${index + 2}`),
      ),
    )
    const found = await readCheckRuns(gh, pr)
    expect(request).toHaveBeenCalledTimes(10)
    expect(found.runs).toHaveLength(1000)
    expect(found.unread).toBe(60)
  })

  it('asks once for the same checks within a minute, and again once they change', async () => {
    const { gh, request } = github(answer([run({ conclusion: 'FAILURE' })]), answer([run({})]))
    expect((await readCheckRuns(gh, pr)).runs[0].state).toBe('failure')
    await readCheckRuns(gh, pr)
    expect(request).toHaveBeenCalledTimes(1)
    expect((await readCheckRuns(gh, { ...pr, checks: 'success' })).runs[0].state).toBe('success')
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('fails rather than say there are none when GitHub leaves them all out', async () => {
    const { gh } = github(answer([null], [{ type: 'FORBIDDEN', message: 'Resource not accessible' }]))
    await expect(readCheckRuns(gh, pr)).rejects.toThrow('Resource not accessible')
  })

  it('counts the ones GitHub left out as maybe more on GitHub', async () => {
    const { gh } = github(answer([run({}), null], [{ type: 'FORBIDDEN', message: 'One hidden' }]))
    expect(await readCheckRuns(gh, pr)).toMatchObject({ unread: 1, runs: [{ name: 'test' }] })
  })
})

// GitHub's answer about one commit, as a branch's last.
const onCommit = (nodes: Context[], errors: QueryError[] = []) => ({
  data: { repository: { object: { id: 'C9', statusCheckRollup: { contexts: { totalCount: nodes.length, nodes } } } } },
  errors,
})

describe('readCommitRuns', () => {
  it('reads the checks on a commit of a repository, sorted as a pull request’s', async () => {
    const { gh, request } = github(onCommit([run({}), run({ name: 'lint', conclusion: 'FAILURE' })]))
    const found = await readCommitRuns(gh, 'acme/web', 'abc123')
    expect(request.mock.calls[0][1]).toEqual({ owner: 'acme', name: 'web', oid: 'abc123' })
    expect(found.runs.map((each) => [each.name, each.state])).toEqual([
      ['lint', 'failure'],
      ['test', 'success'],
    ])
  })

  it('fails rather than say there are none when GitHub leaves them all out', async () => {
    const { gh } = github(onCommit([null], [{ message: 'Resource not accessible' }]))
    await expect(readCommitRuns(gh, 'acme/web', 'abc123')).rejects.toThrow('Resource not accessible')
  })
})
