import { flushPromises } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, watch } from 'vue'

import type { Heads } from '@/lib/changes'
import type { ChangedFileSummary } from '@/lib/pull'
import { subjectKey } from '@/lib/refs'
import type { Layer, Stack } from '@/lib/stack'

// The open pull request, what the reader ticked in each pull request, and GitHub's answers, as the test sets them.
const fake = vi.hoisted(() => ({
  files: new Map<string, ChangedFileSummary[] | Error>(),
  // The pull requests whose lists GitHub cut short.
  cut: new Set<string>(),
  fileReads: [] as string[],
  // Where each layer's renamed files came from, by its head, as GitHub's REST list of its files names it.
  oldPaths: new Map<string, Record<string, string> | Error>(),
  lists: [] as { number?: number; changedFiles?: number; baseOid: string; headOid: string }[],
  attributes: new Map<string, string>(),
  versions: new Map<string, string>(),
  versionReads: [] as string[][],
  // A read of versions held until let go, which answers as GitHub had them when asked.
  versionHold: null as Promise<void> | null,
  // A read of a layer's files held until let go.
  hold: null as Promise<void> | null,
  opened: [] as { number: number; part: string }[],
}))
const store = vi.hoisted(() => ({}) as Record<string, any>)
// A text GitHub couldn't give.
const FAILED = 'failed'

vi.mock('@/lib/pull', () => ({
  // GitHub answers as the files were when asked.
  readFileSummaries: async (_gh: unknown, id: string) => {
    fake.fileReads.push(id)
    const files = fake.files.get(id)
    await fake.hold
    if (files instanceof Error) throw files
    return { files: files ?? [], whole: !fake.cut.has(id) }
  },
}))
vi.mock('@/lib/changes', async (original) => ({
  ...(await original<typeof import('@/lib/changes')>()),
  readTexts: async (_gh: unknown, _repo: string, at: string[]) =>
    at.map((each) => {
      const text = fake.attributes.get(each)
      if (text === FAILED) return { content: { failed: true }, version: undefined }
      return { content: text === undefined ? { missing: true } : { text }, version: undefined }
    }),
  readFiles: async (_gh: unknown, heads: Heads) => {
    fake.lists.push({ ...heads.pull, baseOid: heads.baseOid, headOid: heads.headOid })
    const found = fake.oldPaths.get(heads.headOid) ?? {}
    if (found instanceof Error) throw found
    const files = Object.entries(found).map(([path, oldPath]) => ({ path, oldPath, status: 'renamed' }))
    return { mergeBase: heads.baseOid, files: [...files, { path: 'kept.rb', oldPath: null }], capped: false }
  },
  readVersions: async (_gh: unknown, _repo: string, at: string[]) => {
    fake.versionReads.push(at)
    const found = new Map(at.flatMap((each) => (fake.versions.has(each) ? [[each, fake.versions.get(each)!]] : [])))
    await fake.versionHold
    return found
  },
}))
vi.mock('@/stores/data', async () => {
  const { shallowRef } = await import('vue')
  store.client = shallowRef({})
  store.items = shallowRef(new Map())
  return { client: store.client, items: store.items }
})
vi.mock('@/stores/pull', async () => {
  const { reactive, shallowRef } = await import('vue')
  store.pull = shallowRef(null)
  store.viewedOfAll = shallowRef(null)
  store.generatedByText = shallowRef(null)
  store.seen = reactive<Record<string, Record<string, string[]>>>({})
  // What the reader unticked by hand, as `seen` holds what they ticked.
  store.unseen = reactive<Record<string, Record<string, string[]>>>({})
  // The commits shown, as a test sets them, and those the store shows.
  store.scope = shallowRef(null)
  // How many of the open layer's oldest commits aren't listed, as a test sets it.
  store.earlier = shallowRef(0)
  store.shownCommits = [] as number[]
  // The stack the page before showed, which the page keeps while one of its layers opens.
  store.carried = shallowRef(null)
  const { computed } = await import('vue')
  return {
    pageStack: computed(() => (store.pull.value ? store.pull.value.stack : store.carried.value)),
    subject: store.pull,
    earlierCommits: store.earlier,
    scope: store.scope,
    showCommits: (from: number) => store.shownCommits.push(from),
    pull: store.pull,
    viewedOfAll: store.viewedOfAll,
    generatedByText: store.generatedByText,
    ticksIn: (key: string, path: string) => ({
      ticked: store.seen[key]?.[path] ?? [],
      unticked: store.unseen[key]?.[path] ?? [],
    }),
  }
})
// No rules of the reader's: GitHub's list and each layer's .gitattributes decide.
vi.mock('@/stores/rules', async () => {
  const { generatedRules } = await import('@/lib/generated')
  return { generatedIn: (_repo: string, attributes: string | null) => generatedRules(attributes, () => null) }
})
vi.mock('@/stores/view', async () => {
  const { computed, ref } = await import('vue')
  const pullPart = ref('stack')
  // The pull request the address opens: the one read, unless a test opens another, which is then on its way.
  store.opening = ref(null)
  const openPull = computed(() => store.opening.value ?? (store.pull.value as { ref: unknown } | null)?.ref ?? null)
  type Opened = { ref: { repo: string; number: number }; part: string }
  return {
    openPull,
    pullPart,
    placeLink: (opened: Opened) => `/${opened.ref.repo}/pull/${opened.ref.number}/${opened.part}`,
    showPlace: (opened: Opened) => fake.opened.push({ number: opened.ref.number, part: opened.part }),
  }
})

const {
  commitSteps,
  layerLink,
  openLayer,
  openStack,
  progress,
  readLayersAgain,
  stackOnScreen,
  stepCommits,
  stepLayer,
  viewedIn,
} = await import('@/stores/stack')
const { pullPart } = await import('@/stores/view')

const REPO = 'acme/web'

function layer(position: number, extra: Partial<Layer> = {}): Layer {
  return {
    ref: { repo: REPO, number: 10 + position },
    id: `P${position}`,
    position,
    title: '',
    url: '',
    state: 'open',
    review: 'optional',
    checks: 'success',
    merge: 'clean',
    additions: 1,
    deletions: 0,
    updatedAt: '2026-11-25T10:00:00Z',
    base: `layer-${position - 1}`,
    head: `layer-${position}`,
    baseOid: `base${position}`,
    headOid: `head${position}`,
    ...extra,
  }
}

const file = (path: string, viewedOnGitHub: ChangedFileSummary['viewedOnGitHub'] = 'UNVIEWED', renamed = false) => ({
  path,
  viewedOnGitHub,
  renamed,
})
/** A file renamed, or copied, from another path. */
const renamed = (path: string) => file(path, 'UNVIEWED', true)

/** Opens the pull request of the layer at `position` in a stack of these layers, and puts the stack on screen. */
function showAt(position: number, layers: Layer[]) {
  const stack: Stack = { number: 9, size: layers.length, base: 'main', layers }
  store.pull.value = { ref: layers[position - 1].ref, stack }
  stackOnScreen.value = true
}

/** As showAt(), once every layer's progress is read. */
async function openAt(position: number, layers: Layer[]) {
  showAt(position, layers)
  await vi.waitFor(() => expect([...progress.value.values()]).not.toContain('reading'))
}

/** Opens the page of the layer at `position`, which reads its files as these. */
async function openPage(position: number, layers: Layer[], files: ChangedFileSummary[]) {
  const { id, ref, baseOid, headOid } = layers[position - 1]
  const stack: Stack = { number: 9, size: layers.length, base: 'main', layers }
  store.pull.value = { id, ref, baseOid, headOid, files, stack }
  await nextTick()
}

/**
 * The reader unticks layer 1's file on GitHub and opens that layer, in a stack of two, before a read of it held with
 * `answer` comes back: then it does.
 */
async function openPageBefore(answer: () => void) {
  fake.hold = null
  fake.files.set('P1', [file('a.rb')])
  await openPage(1, [layer(1), layer(2)], [file('a.rb')])
  answer()
  await new Promise((resolve) => setTimeout(resolve))
}

/** Takes the stack off screen, then puts it back. */
async function backOnScreen() {
  stackOnScreen.value = false
  await nextTick()
  stackOnScreen.value = true
  await nextTick()
}

const progressOf = (position: number) => progress.value.get(position)

// Each test reads as another token would, which finds nothing read before.
beforeEach(async () => {
  stackOnScreen.value = false
  store.client.value = {}
  await nextTick()
  fake.files.clear()
  fake.cut.clear()
  fake.fileReads = []
  fake.oldPaths.clear()
  fake.lists = []
  fake.attributes.clear()
  fake.versions.clear()
  fake.versionReads = []
  fake.versionHold = null
  fake.opened = []
  fake.hold = null
  store.items.value = new Map()
  for (const key of Object.keys(store.seen)) delete store.seen[key]
  for (const key of Object.keys(store.unseen)) delete store.unseen[key]
  store.viewedOfAll.value = { n: 0, of: 0 }
  store.generatedByText.value = null
})

describe("a stack's progress", () => {
  it("counts another layer by GitHub's ticks, leaving out what its .gitattributes and GitHub call generated", async () => {
    fake.files.set('P1', [file('a.rb', 'VIEWED'), file('b.rb'), file('docs/api.md', 'VIEWED'), file('Gemfile.lock')])
    fake.attributes.set('head1:.gitattributes', 'docs/** linguist-generated')
    store.viewedOfAll.value = { n: 3, of: 7 }
    await openAt(2, [layer(1), layer(2)])
    expect(progressOf(1)).toEqual({ n: 1, of: 2 })
    // The open layer counts as its files part does.
    expect(progressOf(2)).toEqual({ n: 3, of: 7 })
  })

  it("counts what the reader ticked in Zimam by the files' versions, read only for those files", async () => {
    fake.files.set('P1', [file('kept.rb'), file('pushed.rb'), file('untouched.rb')])
    store.seen[subjectKey(layer(1).ref)] = { 'kept.rb': ['^>k1'], 'pushed.rb': ['^>p1'] }
    fake.versions.set('head1:kept.rb', 'k1')
    fake.versions.set('base1:kept.rb', 'k0')
    fake.versions.set('head1:pushed.rb', 'p2')
    fake.versions.set('base1:pushed.rb', 'p0')
    await openAt(2, [layer(1), layer(2)])
    expect(progressOf(1)).toEqual({ n: 1, of: 3 })
    expect(fake.versionReads.flat().toSorted()).toEqual([
      'base1:kept.rb',
      'base1:pushed.rb',
      'head1:kept.rb',
      'head1:pushed.rb',
    ])
  })

  it('counts commit by commit ticks from the version at the base', async () => {
    fake.files.set('P1', [file('a.rb')])
    store.seen[subjectKey(layer(1).ref)] = { 'a.rb': ['a0>a1', 'a1>a2'] }
    fake.versions.set('base1:a.rb', 'a0')
    fake.versions.set('head1:a.rb', 'a2')
    await openAt(2, [layer(1), layer(2)])
    expect(progressOf(1)).toEqual({ n: 1, of: 1 })
  })

  it('counts a renamed file by its ticks under the name it came from too, from its version by that name at the base', async () => {
    fake.files.set('P1', [renamed('new.rb'), file('other.rb')])
    fake.oldPaths.set('head1', { 'new.rb': 'old.rb' })
    // Its first commit changed it under its old name, the second renamed it and changed it again.
    store.seen[subjectKey(layer(1).ref)] = { 'old.rb': ['o0>o1'], 'new.rb': ['o1>n2'] }
    fake.versions.set('base1:old.rb', 'o0')
    fake.versions.set('head1:new.rb', 'n2')
    await openAt(2, [layer(1), layer(2)])
    expect(progressOf(1)).toEqual({ n: 1, of: 2 })
    expect(fake.versionReads.flat().toSorted()).toEqual(['base1:old.rb', 'head1:new.rb'])
  })

  it('counts a renamed file ticked under one of its names alone', async () => {
    fake.files.set('P1', [renamed('first.rb'), renamed('last.rb')])
    fake.oldPaths.set('head1', { 'first.rb': 'a.rb', 'last.rb': 'b.rb' })
    // One renamed by its first commit, ticked under its new name; one renamed by its last, unticked, ticked before it.
    store.seen[subjectKey(layer(1).ref)] = { 'first.rb': ['a0>a1'], 'b.rb': ['b0>b1'] }
    fake.versions.set('base1:a.rb', 'a0')
    fake.versions.set('head1:first.rb', 'a1')
    fake.versions.set('base1:b.rb', 'b0')
    fake.versions.set('head1:last.rb', 'b1')
    await openAt(2, [layer(1), layer(2)])
    expect(progressOf(1)).toEqual({ n: 2, of: 2 })
  })

  it('lists again only a layer with renamed files, listed whole, as its page lists them', async () => {
    fake.files.set('P1', [renamed('new.rb')])
    fake.files.set('P3', [file('a.rb', 'VIEWED')])
    fake.files.set('P4', [renamed('cut.rb')])
    fake.cut.add('P4')
    await openAt(2, [layer(1), layer(2), layer(3), layer(4)])
    expect(fake.lists).toEqual([{ number: 11, changedFiles: 1, baseOid: 'base1', headOid: 'head1' }])
    expect(progressOf(1)).toEqual({ n: 0, of: 1 })
    expect(progressOf(3)).toEqual({ n: 1, of: 1 })
  })

  it("fails a layer's read when GitHub can't say where its renamed files came from, and reads it again once the stack is on screen again", async () => {
    fake.files.set('P1', [renamed('new.rb')])
    fake.oldPaths.set('head1', new Error('rate limited'))
    store.seen[subjectKey(layer(1).ref)] = { 'old.rb': ['o0>o1'] }
    fake.versions.set('base1:old.rb', 'o0')
    fake.versions.set('head1:new.rb', 'o1')
    await openAt(2, [layer(1), layer(2)])
    expect(progressOf(1)).toBeNull()
    fake.oldPaths.set('head1', { 'new.rb': 'old.rb' })
    await backOnScreen()
    await vi.waitFor(() => expect(progressOf(1)).toEqual({ n: 1, of: 1 }))
  })

  it('reads a renamed file unticked by hand as unticked, though GitHub ticked it', async () => {
    fake.files.set('P1', [file('new.rb', 'VIEWED', true)])
    fake.oldPaths.set('head1', { 'new.rb': 'old.rb' })
    store.unseen[subjectKey(layer(1).ref)] = { 'new.rb': ['^>n1'] }
    fake.versions.set('base1:old.rb', 'o0')
    fake.versions.set('head1:new.rb', 'n1')
    await openAt(2, [layer(1), layer(2)])
    expect(progressOf(1)).toEqual({ n: 0, of: 1 })
  })

  it("keeps where a layer's renamed files came from through its own page, and as the reader asks for GitHub's news", async () => {
    fake.files.set('P1', [renamed('new.rb')])
    fake.oldPaths.set('head1', { 'new.rb': 'old.rb' })
    store.seen[subjectKey(layer(1).ref)] = { 'old.rb': ['o0>o1'] }
    fake.versions.set('base1:old.rb', 'o0')
    fake.versions.set('head1:new.rb', 'o1')
    const layers = [layer(1), layer(2)]
    await openAt(2, layers)
    await openPage(1, layers, [renamed('new.rb')])
    await openAt(2, layers)
    expect(progressOf(1)).toEqual({ n: 1, of: 1 })
    // Read again at the same two ends, it isn't listed again, so GitHub failing to list it can't lose its count.
    fake.oldPaths.set('head1', new Error('rate limited'))
    readLayersAgain(Promise.resolve())
    await vi.waitFor(() => expect(fake.fileReads.filter((id) => id === 'P1')).toHaveLength(2))
    await new Promise((resolve) => setTimeout(resolve))
    expect(progressOf(1)).toEqual({ n: 1, of: 1 })
    expect(fake.lists).toHaveLength(1)
  })

  it("lists no renamed files for a read made old by the layer's own page, nor for one its .gitattributes failed", async () => {
    const slow = { resolve: () => {} }
    fake.hold = new Promise<void>((resolve) => (slow.resolve = resolve))
    fake.files.set('P1', [renamed('new.rb')])
    showAt(2, [layer(1), layer(2)])
    await vi.waitFor(() => expect(fake.fileReads).toEqual(['P1']))
    await openPage(1, [layer(1), layer(2)], [renamed('new.rb')])
    slow.resolve()
    await new Promise((resolve) => setTimeout(resolve))
    expect(fake.lists).toEqual([])

    fake.attributes.set('head1:.gitattributes', FAILED)
    await openAt(2, [layer(1), layer(2)])
    expect(progressOf(1)).toBeNull()
    expect(fake.lists).toEqual([])
  })

  it("reads a file whose versions GitHub couldn't give by what's left: GitHub's tick, or ticks on the whole", async () => {
    const lost = ['lost.rb', 'lostViewed.rb', 'whole.rb', 'commits.rb']
    fake.files.set('P1', [file(lost[0]), file(lost[1], 'VIEWED'), file(lost[2]), file(lost[3])])
    store.seen[subjectKey(layer(1).ref)] = Object.fromEntries(
      lost.map((path) => [path, path === 'commits.rb' ? ['c0>c1'] : ['^>v1']]),
    )
    fake.versions.set('head1:whole.rb', 'v1')
    fake.versions.set('head1:commits.rb', 'c1')
    await openAt(2, [layer(1), layer(2)])
    expect(progressOf(1)).toEqual({ n: 2, of: 4 })
  })

  it('leaves out files only their texts mark as generated, once the reader opened their layer', async () => {
    fake.files.set('P1', [file('a.rb'), file('schema.rb')])
    store.generatedByText.value = { head: 'head1', paths: new Set(['schema.rb']) }
    await nextTick()
    await openAt(2, [layer(1), layer(2)])
    expect(progressOf(1)).toEqual({ n: 0, of: 1 })
  })

  it("has none for a merged or closed layer, nor for one GitHub didn't list", async () => {
    fake.files.set('P2', new Error('network'))
    await openAt(3, [layer(1, { state: 'merged' }), layer(2), layer(3), layer(4, { state: 'closed' })])
    expect([progressOf(1), progressOf(2), progressOf(4)]).toEqual([null, null, null])
    expect(fake.fileReads).toEqual(['P2'])
  })

  it('has none for a layer of more files than GitHub listed, though all those it listed are viewed', async () => {
    fake.files.set('P1', [file('a.rb', 'VIEWED')])
    fake.cut.add('P1')
    await openAt(2, [layer(1), layer(2)])
    expect(progressOf(1)).toBeNull()
  })

  it("takes a layer's GitHub ticks from its own page, read after them", async () => {
    fake.files.set('P1', [file('a.rb', 'VIEWED')])
    await openAt(2, [layer(1), layer(2)])
    expect(progressOf(1)).toEqual({ n: 1, of: 1 })
    // The reader unticks the file on GitHub, then opens that layer, whose page reads it unticked.
    await openPage(1, [layer(1), layer(2)], [file('a.rb')])
    await openAt(2, [layer(1), layer(2)])
    expect(progressOf(1)).toEqual({ n: 0, of: 1 })
    expect(fake.fileReads.filter((id) => id === 'P1')).toHaveLength(1)
  })

  it('reads a layer GitHub failed to list again, once the stack is on screen again', async () => {
    fake.files.set('P1', new Error('network'))
    await openAt(2, [layer(1), layer(2)])
    expect(progressOf(1)).toBeNull()
    fake.files.set('P1', [file('a.rb', 'VIEWED')])
    await backOnScreen()
    await vi.waitFor(() => expect(progressOf(1)).toEqual({ n: 1, of: 1 }))
  })

  it("keeps nothing a workspace's token read once another workspace opened", async () => {
    const read = { resolve: () => {} }
    fake.hold = new Promise<void>((resolve) => (read.resolve = resolve))
    fake.files.set('P1', [file('a.rb', 'VIEWED')])
    showAt(2, [layer(1), layer(2)])
    await nextTick()
    store.client.value = {}
    await nextTick()
    read.resolve()
    await vi.waitFor(() => expect(fake.fileReads).toEqual(['P1']))
    await new Promise((resolve) => setTimeout(resolve))
    expect(progressOf(1)).toBe('reading')
  })

  it('keeps what texts marked generated at a head when its layer opens again and reads them anew', async () => {
    fake.files.set('P1', [file('a.rb'), file('schema.rb')])
    store.generatedByText.value = { head: 'head1', paths: new Set(['schema.rb']) }
    await nextTick()
    store.generatedByText.value = { head: 'head1', paths: new Set() }
    await nextTick()
    await openAt(2, [layer(1), layer(2)])
    expect(progressOf(1)).toEqual({ n: 0, of: 1 })
  })

  it(".gitattributes GitHub couldn't give fails its layer's read, which is read again, as generated files would count", async () => {
    fake.files.set('P1', [file('a.rb'), file('docs/api.md')])
    fake.attributes.set('head1:.gitattributes', FAILED)
    await openAt(2, [layer(1), layer(2)])
    expect(progressOf(1)).toBeNull()
    fake.attributes.set('head1:.gitattributes', 'docs/** linguist-generated')
    await backOnScreen()
    await vi.waitFor(() => expect(progressOf(1)).toEqual({ n: 0, of: 1 }))
  })

  it("asks again for versions GitHub couldn't give, once the stack is on screen again", async () => {
    fake.files.set('P1', [file('a.rb')])
    store.seen[subjectKey(layer(1).ref)] = { 'a.rb': ['^>a1'] }
    await openAt(2, [layer(1), layer(2)])
    expect(progressOf(1)).toEqual({ n: 0, of: 1 })
    fake.versions.set('head1:a.rb', 'a1')
    fake.versions.set('base1:a.rb', '')
    await backOnScreen()
    await vi.waitFor(() => expect(progressOf(1)).toEqual({ n: 1, of: 1 }))
  })

  it("has none for the open layer when its page couldn't read its changes, and counts it while it does", async () => {
    store.viewedOfAll.value = 'reading'
    await nextTick()
    store.pull.value = { ref: layer(1).ref, stack: { number: 9, size: 1, base: 'main', layers: [layer(1)] } }
    expect(progressOf(1)).toBe('reading')
    store.viewedOfAll.value = null
    expect(progressOf(1)).toBeNull()
  })

  it('shows a failed read as failed until it is read again, and asks again only once the stack is on screen again', async () => {
    fake.files.set('P1', [file('a.rb')])
    store.seen[subjectKey(layer(1).ref)] = { 'a.rb': ['^>a1'] }
    await openAt(2, [layer(1), layer(2)])
    // The page read again doesn't ask again.
    await openAt(2, [layer(1), layer(2)])
    await new Promise((resolve) => setTimeout(resolve))
    expect(fake.versionReads).toHaveLength(1)
    fake.versions.set('head1:a.rb', 'a1')
    fake.versions.set('base1:a.rb', '')
    const shown: unknown[] = []
    const stop = watch(
      () => progressOf(1),
      (now) => shown.push(now),
      { flush: 'sync' },
    )
    await backOnScreen()
    await vi.waitFor(() => expect(progressOf(1)).toEqual({ n: 1, of: 1 }))
    stop()
    expect(shown).not.toContain('reading')
  })

  it("asks again for the versions GitHub couldn't give as the reader asks for GitHub's news", async () => {
    fake.files.set('P1', [file('a.rb')])
    store.seen[subjectKey(layer(1).ref)] = { 'a.rb': ['^>a1'] }
    await openAt(2, [layer(1), layer(2)])
    expect(progressOf(1)).toEqual({ n: 0, of: 1 })
    fake.versions.set('head1:a.rb', 'a1')
    fake.versions.set('base1:a.rb', '')
    readLayersAgain(Promise.resolve())
    await vi.waitFor(() => expect(progressOf(1)).toEqual({ n: 1, of: 1 }))
  })

  it('keeps the versions a read again found, though an earlier one fails after', async () => {
    fake.files.set('P1', [file('a.rb')])
    store.seen[subjectKey(layer(1).ref)] = { 'a.rb': ['^>a1'] }
    await openAt(2, [layer(1), layer(2)])
    // The reader asks again: GitHub fails it again, but slowly, and the reader asks once more, which finds them.
    const slow = { resolve: () => {} }
    fake.versionHold = new Promise<void>((resolve) => (slow.resolve = resolve))
    readLayersAgain(Promise.resolve())
    await vi.waitFor(() => expect(fake.versionReads).toHaveLength(2))
    fake.versionHold = null
    fake.versions.set('head1:a.rb', 'a1')
    fake.versions.set('base1:a.rb', '')
    readLayersAgain(Promise.resolve())
    await vi.waitFor(() => expect(progressOf(1)).toEqual({ n: 1, of: 1 }))
    slow.resolve()
    await flushPromises()
    expect(progressOf(1)).toEqual({ n: 1, of: 1 })
  })

  it("reads the other layers' ticks again as the reader asks for GitHub's news, keeping the old ones meanwhile", async () => {
    fake.files.set('P1', [file('a.rb', 'VIEWED')])
    await openAt(2, [layer(1), layer(2)])
    fake.files.set('P1', [file('a.rb')])
    readLayersAgain(Promise.resolve())
    expect(progressOf(1)).toEqual({ n: 1, of: 1 })
    await vi.waitFor(() => expect(progressOf(1)).toEqual({ n: 0, of: 1 }))
    expect(fake.fileReads).toEqual(['P1', 'P1'])

    // Off screen, it waits for the stack to come back.
    stackOnScreen.value = false
    await nextTick()
    fake.files.set('P1', [file('a.rb', 'VIEWED')])
    readLayersAgain(Promise.resolve())
    await new Promise((resolve) => setTimeout(resolve))
    expect(fake.fileReads).toHaveLength(2)
    stackOnScreen.value = true
    await vi.waitFor(() => expect(progressOf(1)).toEqual({ n: 1, of: 1 }))
  })

  it("reads the other layers again once the page's own read is back, at the heads it brings", async () => {
    fake.files.set('P1', [file('a.rb', 'VIEWED')])
    await openAt(2, [layer(1), layer(2)])
    const page = { resolve: () => {} }
    readLayersAgain(new Promise<void>((resolve) => (page.resolve = resolve)))
    await new Promise((resolve) => setTimeout(resolve))
    expect(fake.fileReads).toEqual(['P1'])
    // The page comes back with the layer below pushed: it's read at its new head alone.
    await openAt(2, [layer(1, { headOid: 'pushed' }), layer(2)])
    page.resolve()
    await new Promise((resolve) => setTimeout(resolve))
    expect(fake.fileReads).toEqual(['P1', 'P1'])
  })

  it("keeps the ticks a layer's own page brings over a read of them asked for before", async () => {
    fake.files.set('P1', [file('a.rb', 'VIEWED')])
    await openAt(2, [layer(1), layer(2)])
    const slow = { resolve: () => {} }
    fake.hold = new Promise<void>((resolve) => (slow.resolve = resolve))
    readLayersAgain(Promise.resolve())
    await vi.waitFor(() => expect(fake.fileReads).toEqual(['P1', 'P1']))
    await openPageBefore(slow.resolve)
    await openAt(2, [layer(1), layer(2)])
    expect(progressOf(1)).toEqual({ n: 0, of: 1 })
  })

  it("drops the first read of a layer's ticks once its own page brings them, and reads the layer again", async () => {
    const slow = { resolve: () => {} }
    fake.hold = new Promise<void>((resolve) => (slow.resolve = resolve))
    fake.files.set('P1', [file('a.rb', 'VIEWED')])
    showAt(2, [layer(1), layer(2)])
    await vi.waitFor(() => expect(fake.fileReads).toEqual(['P1']))
    await openPageBefore(slow.resolve)
    await openAt(2, [layer(1), layer(2)])
    expect(progressOf(1)).toEqual({ n: 0, of: 1 })
    expect(fake.fileReads.filter((id) => id === 'P1')).toHaveLength(2)
  })

  it("drops a read asked for again after one that failed once the layer's own page brings its ticks", async () => {
    fake.files.set('P1', new Error('network'))
    await openAt(2, [layer(1), layer(2)])
    const slow = { resolve: () => {} }
    fake.hold = new Promise<void>((resolve) => (slow.resolve = resolve))
    fake.files.set('P1', [file('a.rb', 'VIEWED')])
    await backOnScreen()
    await vi.waitFor(() => expect(fake.fileReads).toEqual(['P1', 'P1']))
    await openPageBefore(slow.resolve)
    await openAt(2, [layer(1), layer(2)])
    await vi.waitFor(() => expect(progressOf(1)).toEqual({ n: 0, of: 1 }))
    expect(fake.fileReads.filter((id) => id === 'P1')).toHaveLength(3)
  })

  it('keeps the newer ticks when a read asked for before them comes after', async () => {
    const first = { resolve: () => {} }
    fake.hold = new Promise<void>((resolve) => (first.resolve = resolve))
    fake.files.set('P1', [file('a.rb', 'VIEWED')])
    showAt(2, [layer(1), layer(2)])
    await nextTick()
    // The reader unticks it on GitHub and asks for the news before the first read comes back.
    fake.hold = null
    fake.files.set('P1', [file('a.rb')])
    readLayersAgain(Promise.resolve())
    await vi.waitFor(() => expect(progressOf(1)).toEqual({ n: 0, of: 1 }))
    first.resolve()
    await new Promise((resolve) => setTimeout(resolve))
    expect(progressOf(1)).toEqual({ n: 0, of: 1 })
  })

  it('reads a layer once for its two ends, and again after a push to it or to the branch it goes into', async () => {
    fake.files.set('P1', [file('a.rb')])
    await openAt(2, [layer(1), layer(2)])
    await openAt(2, [layer(1), layer(2)])
    expect(fake.fileReads).toEqual(['P1'])
    await openAt(2, [layer(1, { headOid: 'pushed' }), layer(2)])
    await openAt(2, [layer(1, { headOid: 'pushed', baseOid: 'moved' }), layer(2)])
    expect(fake.fileReads).toEqual(['P1', 'P1', 'P1'])
  })
})

describe("the stack's whole progress", () => {
  it('adds up the layers still to merge, once each is read, and has none while one failed', async () => {
    fake.files.set('P2', [file('a.rb', 'VIEWED'), file('b.rb')])
    store.viewedOfAll.value = { n: 1, of: 5 }
    const layers = [layer(1, { state: 'merged' }), layer(2), layer(3)]
    await openAt(3, layers)
    expect(viewedIn(layers)).toEqual({ n: 2, of: 7 })
    expect(viewedIn(layers.slice(0, 1))).toBeNull()

    store.client.value = {}
    await nextTick()
    fake.files.set('P2', new Error('network'))
    await openAt(3, layers)
    expect(viewedIn(layers)).toBeNull()
  })
})

describe('moving through a stack', () => {
  it('opens the layer below or above on the part open, and does nothing past either end', () => {
    store.pull.value = {
      ref: layer(2).ref,
      stack: { number: 9, size: 3, base: 'main', layers: [layer(1), layer(2), layer(3)] },
    }
    expect([stepLayer(-1), stepLayer(1)]).toEqual([true, true])
    expect(fake.opened).toEqual([
      { number: 11, part: 'stack' },
      { number: 13, part: 'stack' },
    ])
    store.pull.value = { ref: layer(1).ref, stack: { number: 9, size: 1, base: 'main', layers: [layer(1)] } }
    expect([stepLayer(-1), stepLayer(1)]).toEqual([false, false])
  })

  it('keeps the stack while another of its layers opens, with that one marked at once', async () => {
    const layers = [layer(1), layer(2), layer(3)]
    store.pull.value = { ref: layer(2).ref, stack: { number: 9, size: 3, base: 'main', layers } }
    await nextTick()
    // Layer 3 opens, and its page is on its way.
    store.opening.value = layer(3).ref
    store.carried.value = store.pull.value.stack
    store.pull.value = null
    await nextTick()
    expect([openStack.value?.layers, openLayer.value?.position]).toEqual([layers, 3])
    // A pull request outside the stack opens: no stack until its page says.
    store.opening.value = { repo: REPO, number: 99 }
    store.carried.value = null
    expect([openStack.value, openLayer.value]).toEqual([null, null])
    store.opening.value = null
  })

  it('shows what the layer before showed while it is read anew, beside the layer now opening', async () => {
    const layers = [layer(1), layer(2), layer(3)]
    store.pull.value = { ref: layer(2).ref, stack: { number: 9, size: 3, base: 'main', layers } }
    store.viewedOfAll.value = { n: 1, of: 2 }
    await nextTick()
    expect(progress.value.get(2)).toEqual({ n: 1, of: 2 })
    store.opening.value = layer(3).ref
    store.carried.value = store.pull.value.stack
    store.pull.value = null
    store.viewedOfAll.value = 'reading'
    await nextTick()
    expect(progress.value.get(2)).toEqual({ n: 1, of: 2 })
    store.opening.value = null
    store.carried.value = null
  })

  it('counts a layer opening by its own page only once that page is read', async () => {
    const layers = [layer(1), layer(2), layer(3)]
    store.pull.value = { ref: layer(2).ref, stack: { number: 9, size: 3, base: 'main', layers } }
    store.viewedOfAll.value = { n: 1, of: 2 }
    await nextTick()
    // The address moves first: counted then, layer 3 doesn't take the page's count, which is still layer 2's.
    store.opening.value = layer(3).ref
    expect(progress.value.get(3)).toBe('reading')
    store.carried.value = store.pull.value.stack
    store.pull.value = null
    store.viewedOfAll.value = 'reading'
    await nextTick()
    const three = progress.value.get(3)
    store.opening.value = null
    store.carried.value = null
    expect(three).toBe('reading')
  })

  it('links each layer to its page in Zimam, on the part open, as stepping opens it', () => {
    expect(layerLink(layer(2))).toBe('/acme/web/pull/12/stack')
    pullPart.value = 'checks'
    expect(layerLink(layer(2))).toBe('/acme/web/pull/12/checks')
    pullPart.value = 'stack'
  })
})

const stackOf3 = () => ({ number: 9, size: 3, base: 'main', layers: [layer(1), layer(2), layer(3)] })
const commits = (n: number) => Array.from({ length: n }, (_, index) => ({ oid: `c${index}` }))

// A layer the address opens, its page carrying the stack the page before showed, and read once a test says so.
async function opens(position: number) {
  store.opening.value = layer(position).ref
  store.carried.value = store.pull.value?.stack ?? store.carried.value
  store.pull.value = null
  await nextTick()
}
async function layerRead(position: number, count: number, stack: Stack | null = stackOf3(), earlier = 0) {
  store.pull.value = { ref: layer(position).ref, stack, commits: commits(count) }
  store.earlier.value = earlier
  store.opening.value = null
  store.carried.value = null
  await nextTick()
}

describe('stepping through the commits', () => {
  beforeEach(() => {
    store.shownCommits.length = 0
    store.opening.value = null
  })

  it('steps through the open layer’s commits, and past its last to the layer above’s first once that one is read', async () => {
    await layerRead(2, 2)
    store.scope.value = { from: 0, to: 0 }
    stepCommits(1)
    expect(store.shownCommits).toEqual([1])
    store.scope.value = { from: 1, to: 1 }
    expect(commitSteps.value.next).toEqual({ layer: layer(3) })
    stepCommits(1)
    expect(fake.opened).toEqual([{ number: 13, part: 'stack' }])
    await opens(3)
    await layerRead(3, 3)
    expect(store.shownCommits).toEqual([1, 0])
    // A refresh of it leaves the commits shown as they are.
    await layerRead(3, 4)
    expect(store.shownCommits).toEqual([1, 0])
  })

  it('steps back past the first to the layer below’s last', async () => {
    await layerRead(2, 2)
    store.scope.value = { from: 0, to: 0 }
    stepCommits(-1)
    await opens(1)
    await layerRead(1, 4)
    expect(store.shownCommits).toEqual([3])
  })

  it('stops back at the first listed of a layer whose oldest commits are left out, and steps on past its last', async () => {
    await layerRead(2, 2, stackOf3(), 1000)
    store.scope.value = { from: 0, to: 0 }
    // The layer below isn't the commit before: a thousand are between them.
    expect(commitSteps.value).toEqual({ previous: null, next: { commit: 1 } })
    stepCommits(-1)
    expect(fake.opened).toEqual([])
    store.scope.value = { from: 1, to: 1 }
    expect(commitSteps.value).toEqual({ previous: { commit: 0 }, next: { layer: layer(3) } })
  })

  it('opens a layer whose oldest commits are left out on all its changes, stepping on past the last below', async () => {
    await layerRead(2, 2)
    store.scope.value = { from: 1, to: 1 }
    stepCommits(1)
    await opens(3)
    await layerRead(3, 2, stackOf3(), 1000)
    // Its first listed isn't the commit after the layer below's last: a thousand are between them.
    expect(store.shownCommits).toEqual([])
  })

  it('forgets the step once another page opens before the layer is read', async () => {
    await layerRead(2, 2)
    store.scope.value = { from: 1, to: 1 }
    stepCommits(1)
    await opens(3)
    // The reader leaves, or opens layer 1, before layer 3 is read: it opens later as any other page does.
    store.opening.value = { repo: REPO, number: 99 }
    await nextTick()
    await layerRead(1, 4)
    await opens(3)
    await layerRead(3, 3)
    expect(store.shownCommits).toEqual([])
  })

  it('steps from all the changes into the open layer’s commits only, and stops at the stack’s top and outside one', async () => {
    await layerRead(2, 2)
    store.scope.value = null
    expect(commitSteps.value).toEqual({ previous: null, next: { commit: 0 } })
    await layerRead(3, 2)
    store.scope.value = { from: 1, to: 1 }
    expect(commitSteps.value).toEqual({ previous: { commit: 0 }, next: null })
    await layerRead(2, 2, null)
    expect(commitSteps.value).toEqual({ previous: { commit: 0 }, next: null })
  })

  it('steps nowhere while the open layer is read', async () => {
    await layerRead(2, 2)
    await opens(3)
    store.scope.value = null
    expect(openLayer.value?.position).toBe(3)
    expect(commitSteps.value).toEqual({ previous: null, next: null })
  })
})
