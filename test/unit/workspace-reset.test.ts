import { describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

import { client, reloadWorkspace } from '@/stores/data'
import { settings } from '@/stores/settings'
import type { Workspace } from '@/types'

// Dropping a workspace's cache is an IndexedDB transaction, which can take a while: a test holds it until it lets go.
const gate = vi.hoisted(() => ({ hold: null as Promise<void> | null }))
vi.mock('@/lib/cache', async (original) => ({
  ...(await original<typeof import('@/lib/cache')>()),
  deleteCache: () => gate.hold,
}))

// Each workspace's client is known by its token. Its sync is turned down without going out to the network.
vi.mock('@/lib/github', async (original) => {
  const real = await original<typeof import('@/lib/github')>()
  const refused = () => Promise.reject(new real.GitHubError('Bad credentials', 'auth'))
  return {
    ...real,
    createGitHub: (token: string) => ({
      token,
      scopes: () => null,
      rate: () => null,
      query: refused,
      request: refused,
      rest: refused,
      probe: async () => 'failed',
    }),
  }
})

const workspace = (id: string): Workspace => ({
  id,
  name: id,
  token: `token-${id}`,
  sources: [{ kind: 'org', name: id }],
  views: [],
  pinned: [],
})
const tokenOf = () => (client.value as unknown as { token: string } | null)?.token

describe('fetching a workspace again', () => {
  it('leaves open the workspace the reader picked while its cache was dropped', async () => {
    settings.workspaces = [workspace('a'), workspace('b')]
    settings.activeWorkspaceId = 'a'
    await nextTick()
    expect(tokenOf()).toBe('token-a')
    let letGo!: () => void
    gate.hold = new Promise<void>((resolve) => (letGo = resolve))
    const resetting = reloadWorkspace()
    settings.activeWorkspaceId = 'b'
    await nextTick()
    expect(tokenOf()).toBe('token-b')
    letGo()
    await resetting
    expect(tokenOf()).toBe('token-b')
  })
})
