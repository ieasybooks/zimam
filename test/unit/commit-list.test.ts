import { flushPromises, mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { reactive, ref, shallowRef } from 'vue'

import { formatNumber, i18n } from '@/locale'

// Nuxt UI's icon is its name, and the toast is a list the test reads.
vi.mock('@nuxt/ui/components/Icon.vue', async () => {
  const vue = await import('vue')
  return {
    default: vue.defineComponent({
      props: { name: String },
      setup: (props) => () => vue.h('i', { 'data-icon': props.name }),
    }),
  }
})
// The row's other parts aren't what this tests.
const { stand } = vi.hoisted(() => ({
  stand: async () => {
    const vue = await import('vue')
    return {
      default: vue.defineComponent({
        setup:
          (_, { slots }) =>
          () =>
            vue.h('span', slots.default?.()),
      }),
    }
  },
}))
vi.mock('@/components/CopyText.vue', stand)
vi.mock('@/components/PersonLink.vue', stand)
vi.mock('@/components/TimeAgo.vue', stand)
vi.mock('@/components/pull/ViewedMark.vue', stand)
vi.mock('@/components/SkeletonLines.vue', stand)
const { toasts, ticks } = vi.hoisted(() => ({
  toasts: [] as { title: string }[],
  // Each tick held until the test says what GitHub gave.
  ticks: [] as { oid: string; done: (read: boolean) => void }[],
}))
vi.mock('@nuxt/ui/composables', () => ({ useToast: () => ({ add: (toast: { title: string }) => toasts.push(toast) }) }))
vi.mock('@/components/pull/navigation', () => ({
  toDiff: () => {},
  tickCommitInPlace: (oid: string) => new Promise((resolve) => ticks.push({ oid, done: resolve })),
}))

// A commit as the page lists it.
const { commit } = vi.hoisted(() => ({
  commit: (oid: string) => ({
    oid,
    short: oid.slice(0, 7),
    headline: `Commit ${oid}`,
    body: '',
    parent: null,
    at: '2026-12-01T10:00:00Z',
    author: { name: 'Ali', login: 'ali', avatarUrl: '' },
    checks: null,
  }),
}))

// Two commits, the first being ticked while its changes are read, and how many older ones aren't listed, as a test
// sets it.
const busy = reactive(new Map<string, boolean>())
const earlier = ref(0)
// The commits the list tells the page it has on screen.
const sight = shallowRef<ReadonlySet<string> | null>(null)
vi.mock('@/stores/pull', () => {
  return {
    commitBusy: (oid: string) => busy.has(oid),
    commitsInSight: sight,
    commitTickable: () => true,
    commitTicked: (oid: string) => busy.get(oid) ?? false,
    earlierCommits: earlier,
    freshCommit: () => false,
    scope: ref(null),
    showAllChanges: () => {},
    showCommits: () => {},
    subject: ref({ commits: [commit('aaaaaaa1'), commit('bbbbbbb2')] }),
    totals: ref({ files: 2, additions: 3, deletions: 1 }),
    usualAuthor: ref('ali'),
    viewedWhole: ref({ all: false, commits: new Set() }),
  }
})

const { default: CommitList } = await import('@/components/pull/CommitList.vue')

describe('a commit’s tick in the commits list', () => {
  it('shows as the reader asked while it’s on its way, and says so when GitHub can’t give what it needs', async () => {
    const list = mount(CommitList, { global: { plugins: [i18n] } })
    const [first] = list.findAll('button[aria-pressed][title]')
    await first.trigger('click')
    expect(ticks.map((tick) => tick.oid)).toEqual(['aaaaaaa1'])
    busy.set('aaaaaaa1', true)
    await flushPromises()
    expect(first.attributes()).toMatchObject({ 'aria-pressed': 'true', 'aria-busy': 'true', disabled: '' })
    expect(first.find('i').attributes('data-icon')).toBe('i-octicon-check-circle-fill-16')
    // GitHub couldn't give the commit's files: the tick shows as it was, and a message names the commit.
    busy.delete('aaaaaaa1')
    ticks[0].done(false)
    await flushPromises()
    expect(first.attributes('aria-pressed')).toBe('false')
    expect(first.attributes('disabled')).toBeUndefined()
    expect(toasts.map((toast) => toast.title)).toEqual([i18n.global.t('pull.commitTickFailed', { name: 'aaaaaaa' })])
  })
})

// What the list says of `n` commits left out.
const said = (n: number) => i18n.global.t('pull.earlierCommits', { n: formatNumber(n) }, n)

describe('a very long pull request’s commits', () => {
  it('says how many of its oldest are left out, above the first listed, and nothing when all are listed', async () => {
    const list = mount(CommitList, { global: { plugins: [i18n] } })
    // All the changes, then the first commit.
    expect(list.findAll('li')[1].attributes('data-commit')).toBe('aaaaaaa1')
    earlier.value = 1000
    await flushPromises()
    const rows = list.findAll('li')
    // All the changes, then the note, then the first commit listed.
    expect(rows[1].text()).toBe(said(1000))
    expect(rows[2].attributes('data-commit')).toBe('aaaaaaa1')
    expect(list.text()).not.toContain(i18n.global.t('pull.moreCommits', { n: formatNumber(1000) }))
    earlier.value = 0
  })
})

describe('the commits on screen', () => {
  it('tells the page which rows are on screen as they come and go, and none once the list is gone', async () => {
    // The browser's watch on the rows, which tells of those the test says.
    const watched: Element[] = []
    let tell: ((entries: { target: Element; isIntersecting: boolean }[]) => void) | null = null
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(told: NonNullable<typeof tell>) {
          tell = told
        }
        observe(row: Element) {
          watched.push(row)
        }
        disconnect() {}
      },
    )
    const list = mount(CommitList, { global: { plugins: [i18n] } })
    const [first, second] = watched
    expect(watched.map((row) => (row as HTMLElement).dataset.commit)).toEqual(['aaaaaaa1', 'bbbbbbb2'])
    tell!([{ target: first, isIntersecting: true }])
    expect([...sight.value!]).toEqual(['aaaaaaa1'])
    tell!([
      { target: first, isIntersecting: false },
      { target: second, isIntersecting: true },
    ])
    expect([...sight.value!]).toEqual(['bbbbbbb2'])
    list.unmount()
    expect([...sight.value!]).toEqual([])
    vi.unstubAllGlobals()
    sight.value = null
  })
})
