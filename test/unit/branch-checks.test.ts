import { describe, expect, it, vi } from 'vitest'

import type { GitHub } from '@/lib/github'
import { checkRuns, checksPage, client, repos } from '@/stores/data'
import type { BranchItem, Item, Repo } from '@/types'

// Which checks were read: a pull request's, by its id, or a commit's, by its repository and id.
const read = vi.hoisted(() => [] as string[])
vi.mock('@/lib/checks', async (original) => ({
  ...(await original<typeof import('@/lib/checks')>()),
  readCheckRuns: async (_gh: unknown, item: { id: string }) => {
    read.push(`pull ${item.id}`)
    return { runs: [], unread: 0 }
  },
  readCommitRuns: async (_gh: unknown, repo: string, oid: string) => {
    read.push(`commit ${repo}@${oid}`)
    return { runs: [], unread: 0 }
  },
}))

describe('the checks a row opens', () => {
  it('are a pull request’s own, or those of the commit a branch is at', async () => {
    client.value = {} as GitHub
    repos.value = new Map([['R1', { id: 'R1', fullName: 'acme/web' } as Repo]])
    const pull = { id: 'P1', kind: 'pr', repoId: 'R1', url: 'https://github.com/acme/web/pull/1' } as Item
    const branch = { id: 'b', kind: 'branch', repoId: 'R1', head: 'c1' } as BranchItem
    await checkRuns(pull)
    await checkRuns(branch)
    expect(read).toEqual(['pull P1', 'commit acme/web@c1'])
    expect(checksPage(pull)).toBe('https://github.com/acme/web/pull/1/checks')
    expect(checksPage(branch)).toBe('https://github.com/acme/web/commit/c1/checks')
  })
})
