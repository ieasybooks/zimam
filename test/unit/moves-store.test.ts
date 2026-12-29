import { flushPromises } from '@vue/test-utils'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Changes } from '@/lib/changes'
import type { GitHub } from '@/lib/github'
import type { Pull } from '@/lib/pull'
import { client, items, repos } from '@/stores/data'
import { movesOf } from '@/stores/moves'
import { diffOf, listedFiles, type PullFile } from '@/stores/pull'
import { settings } from '@/stores/settings'
import { openPull, pullScope } from '@/stores/view'
import type { Repo } from '@/types'

// GitHub as the pull request page reads it: one head, what it changed, and its files' texts by `commit:path`.
const github = vi.hoisted(() => ({
  changes: null as Changes | null,
  texts: new Map<string, string>(),
}))
vi.mock('@/lib/pull', async (original) => ({
  ...(await original<typeof import('@/lib/pull')>()),
  readPull: async (_gh: unknown, _ref: unknown, onHeads?: (heads: Pull) => void) => {
    onHeads?.(PULL)
    return PULL
  },
}))
vi.mock('@/lib/changes', async (original) => ({
  ...(await original<typeof import('@/lib/changes')>()),
  readChanges: async () => ({ changes: github.changes!, attributes: null }),
  readTexts: async (_gh: unknown, _repo: string, at: string[]) =>
    at.map((each) => ({ content: { text: github.texts.get(each) ?? '' }, version: 'v' })),
  readVersions: async () => [],
}))
// Files whose diffs are still on their way, as far as the moves are told.
const waiting = vi.hoisted(() => ({ paths: null as Set<string> | null }))
vi.mock('@/stores/pull', async (original) => {
  const { reactive } = await import('vue')
  const real = await original<typeof import('@/stores/pull')>()
  waiting.paths = reactive(new Set<string>())
  return {
    ...real,
    diffOf: (file: PullFile) => (waiting.paths!.has(file.path) ? null : real.diffOf(file)),
  }
})
vi.mock('@/lib/checks', async (original) => ({
  ...(await original<typeof import('@/lib/checks')>()),
  readCheckRuns: async () => ({ unread: 0, runs: [] }),
}))

const REF = { repo: 'acme/web', number: 1 }
const PULL = {
  id: 'P1',
  ref: REF,
  url: '',
  title: 'Move the totals out',
  state: 'open',
  post: { id: 'post', url: '', author: null, role: null, createdAt: '', edited: false, html: '', hidden: null },
  mergedBy: null,
  mergedAt: null,
  updatedAt: '2026-12-05T10:00:00Z',
  base: 'main',
  head: 'totals',
  headOwner: 'acme',
  cross: false,
  baseOid: 'base',
  headOid: 'h1',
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
  commitCount: 1,
  files: [],
  entries: [],
  threads: [],
  cut: false,
  stack: null,
} satisfies Pull

const text = (...lines: string[]) => `${lines.join('\n')}\n`
const TOTAL = [
  'function totalOf(items) {',
  '  let total = 0',
  '  for (const item of items) total += item.price',
  '  return total',
  '}',
]
const CART = ['import { readFile } from "node:fs/promises"', 'export const cartPath = "cart.json"']

/** A pull request whose files are these, each with its text at the base and at the head, null where it has none. */
async function opened(files: Record<string, [old: string | null, next: string | null]>) {
  github.changes = {
    mergeBase: 'base',
    capped: false,
    files: Object.entries(files).map(([path, [old, next]]) => ({
      path,
      oldPath: null,
      status: old === null ? 'added' : next === null ? 'removed' : 'modified',
      additions: 1,
      deletions: 0,
      blob: path,
      patchId: null,
    })),
  }
  for (const [path, [old, next]] of Object.entries(files)) {
    if (old !== null) github.texts.set(`base:${path}`, old)
    if (next !== null) github.texts.set(`h1:${path}`, next)
  }
  openPull.value = { ...REF }
  await flushPromises()
}

/** The moves a file takes part in, by its lines' numbers: where each of its moved lines went or came from. */
function marksOf(path: string) {
  const diff = diffOf(listedFiles.value.find((file) => file.path === path)!)
  const found = typeof diff === 'object' ? movesOf(path, diff) : null
  if (!found) return null
  return [...found.marks].map(([index, mark]) => {
    const line = found.diff.lines[index]
    return `${line.old ?? line.new} ${mark.here.side === 'old' ? 'to' : 'from'} ${mark.other.path}:${mark.other.from}–${mark.other.to}`
  })
}

beforeEach(() => {
  repos.value = new Map([['R1', { id: 'R1', fullName: REF.repo } as Repo]])
  client.value = {} as GitHub
  items.value = new Map()
  settings.rules = []
  settings.ignoreSpace = true
  openPull.value = null
  pullScope.value = null
  github.texts = new Map()
  waiting.paths?.clear()
})
afterAll(() => {
  openPull.value = null
})

describe('moves', () => {
  it('are known once every file is diffed: a file still on its way could make a move unsure', async () => {
    waiting.paths!.add('late.ts')
    await opened({
      'cart.ts': [text(...CART, ...TOTAL), text(...CART)],
      'total.ts': [null, text(...TOTAL)],
      'late.ts': [null, 'export const late = true\n'],
    })
    expect(marksOf('total.ts')).toBeNull()

    waiting.paths!.delete('late.ts')
    await flushPromises()
    expect(marksOf('cart.ts')).toEqual([3, 4, 5, 6, 7].map((line) => `${line} to total.ts:1–5`))
    expect(marksOf('total.ts')).toEqual([1, 2, 3, 4, 5].map((line) => `${line} from cart.ts:3–7`))
  })

  it("leave generated files out: their lines don't make another file's moves unsure", async () => {
    await opened({
      'cart.ts': [text(...CART, ...TOTAL), text(...CART)],
      'total.ts': [null, text(...TOTAL)],
      'total.gen.ts': [null, text('// @generated', ...TOTAL)],
    })
    expect(listedFiles.value.find((file) => file.path === 'total.gen.ts')?.generated).toBe(true)
    expect(marksOf('total.ts')).toHaveLength(5)
    expect(marksOf('total.gen.ts')).toBeNull()
  })

  it('follow the whitespace setting', async () => {
    const indented = TOTAL.map((line) => `  ${line}`)
    await opened({
      'cart.ts': [text('export class Cart {', ...indented, '}'), text('export class Cart {', '}')],
      'total.ts': [null, text(...TOTAL)],
    })
    expect(marksOf('total.ts')).toHaveLength(5)

    settings.ignoreSpace = false
    await flushPromises()
    expect(marksOf('total.ts')).toBeNull()
  })
})
