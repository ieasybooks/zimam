import { mount } from '@vue/test-utils'
import { afterAll, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

// jsdom has no media queries.
vi.hoisted(() => {
  globalThis.matchMedia = () => ({ matches: true, addEventListener: () => {} }) as unknown as MediaQueryList
})

// Nuxt UI's components need its Vite plugin, and the diff and the column are their own tests': plain stand-ins do here,
// each an element the test tells apart.
const { stand } = vi.hoisted(() => ({
  stand: (tag: string, name?: string) => async () => {
    const vue = await import('vue')
    return {
      default: vue.defineComponent({
        setup:
          (_, { slots }) =>
          () =>
            vue.h(tag, name ? { 'data-stand': name } : {}, slots.default?.()),
      }),
    }
  },
}))
vi.mock('@nuxt/ui/components/Button.vue', stand('button'))
vi.mock('@nuxt/ui/components/Drawer.vue', stand('div'))
vi.mock('@nuxt/ui/components/Icon.vue', stand('span'))
vi.mock('@nuxt/ui/components/Tooltip.vue', stand('span'))
vi.mock('@/components/pull/FilesView.vue', stand('main', 'diff'))
vi.mock('@/components/pull/PartColumn.vue', stand('div', 'column'))
vi.mock('@/components/pull/FileCard.vue', stand('div'))
vi.mock('@/components/pull/ColumnEdge.vue', stand('div'))

const { i18n } = await import('@/locale')
const { default: PullLayout } = await import('@/components/pull/PullLayout.vue')
const { large } = await import('@/stores/ui')
const { openPull } = await import('@/stores/view')

afterAll(() => {
  openPull.value = null
})

it('starts the diff afresh for each pull request it shows, and keeps the column', async () => {
  large.value = true
  openPull.value = { repo: 'acme/web', number: 1 }
  const layout = mount(PullLayout, { global: { plugins: [i18n] } })
  const find = (name: string) => layout.find(`[data-stand="${name}"]`).element
  const [diff, column] = [find('diff'), find('column')]
  openPull.value = { repo: 'acme/web', number: 2 }
  await nextTick()
  expect([find('diff') === diff, find('column') === column]).toEqual([false, true])
  layout.unmount()
})
