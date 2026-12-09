import { mount } from '@vue/test-utils'
import { afterAll, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

// jsdom has no media queries.
vi.hoisted(() => {
  globalThis.matchMedia = () => ({ matches: true, addEventListener: () => {} }) as unknown as MediaQueryList
})

// Each pane stands in as an element of its own, which the test tells apart.
const { pane } = vi.hoisted(() => ({
  pane: (name: string) => async () => {
    const vue = await import('vue')
    return { default: vue.defineComponent({ name, setup: () => () => vue.h('i', { 'data-pane': name }) }) }
  },
}))
vi.mock('@/components/pull/FileTree.vue', pane('files'))
vi.mock('@/components/pull/PullConversation.vue', pane('conversation'))
vi.mock('@/components/pull/CommitList.vue', pane('commits'))
vi.mock('@/components/pull/ChecksList.vue', pane('checks'))
vi.mock('@/components/pull/AreaLedger.vue', pane('areas'))
vi.mock('@/components/pull/StackList.vue', pane('stack'))
vi.mock('@/components/pull/FoldMenu.vue', pane('menu'))
vi.mock('@/components/pull/AreaChip.vue', pane('chip'))

const { i18n } = await import('@/locale')
const { default: PartColumn } = await import('@/components/pull/PartColumn.vue')
const { large } = await import('@/stores/ui')
const { openPull, pullPart } = await import('@/stores/view')

afterAll(() => {
  openPull.value = null
})

it("keeps the Stack part's pane as another pull request opens beside it, and starts the other parts' afresh", async () => {
  large.value = true
  pullPart.value = 'stack'
  openPull.value = { repo: 'acme/web', number: 1 }
  const column = mount(PartColumn, { global: { plugins: [i18n] } })
  const panes = () => new Map(column.findAll('[data-pane]').map((each) => [each.attributes('data-pane'), each.element]))
  const before = panes()
  expect(before.size).toBe(6)
  openPull.value = { repo: 'acme/web', number: 2 }
  await nextTick()
  const kept = [...panes()].filter(([name, element]) => before.get(name) === element).map(([name]) => name)
  expect(kept).toEqual(['stack'])
  column.unmount()
})
