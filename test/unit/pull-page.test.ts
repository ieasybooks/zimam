import { mount } from '@vue/test-utils'
import { afterAll, expect, it, vi } from 'vitest'
import { nextTick, shallowRef } from 'vue'

// jsdom has no media queries.
vi.hoisted(() => {
  globalThis.matchMedia = () => ({ matches: true, addEventListener: () => {} }) as unknown as MediaQueryList
})

// Nuxt UI's components need its Vite plugin, and the layout and the header are their own tests': plain stand-ins do
// here, each an element the test tells apart, the layout with the header the page gives it.
const { stand } = vi.hoisted(() => ({
  stand: (tag: string, name?: string) => async () => {
    const vue = await import('vue')
    return {
      default: vue.defineComponent({
        setup:
          (_, { slots }) =>
          () =>
            vue.h(tag, name ? { 'data-stand': name } : {}, [slots.header?.(), slots.default?.()]),
      }),
    }
  },
}))
vi.mock('@nuxt/ui/components/Button.vue', stand('button'))
vi.mock('@nuxt/ui/components/Tooltip.vue', stand('span'))
vi.mock('@/components/pull/PullLayout.vue', stand('div', 'layout'))
vi.mock('@/components/pull/PullHeader.vue', stand('header', 'header'))
vi.mock('@/components/pull/CompareView.vue', stand('div'))
// The open pull request as the stack lists it: a layer of the stack shown, or none.
const layer = shallowRef<object | null>(null)
vi.mock('@/stores/stack', () => ({ openLayer: layer, readLayersAgain: () => {} }))

const { i18n } = await import('@/locale')
const { default: PullPage } = await import('@/components/pull/PullPage.vue')
const { openPull } = await import('@/stores/view')

afterAll(() => {
  openPull.value = null
})

it('keeps the layout as another layer of the stack shown opens, and starts afresh for any other pull request', async () => {
  openPull.value = { repo: 'acme/web', number: 1 }
  const page = mount(PullPage, { global: { plugins: [i18n] } })
  const find = (name: string) => page.find(`[data-stand="${name}"]`).element
  const open = async (number: number, inStack: boolean) => {
    const before = [find('layout'), find('header')]
    layer.value = inStack ? {} : null
    openPull.value = { repo: 'acme/web', number }
    await nextTick()
    return [find('layout') === before[0], find('header') === before[1]]
  }
  expect(await open(2, true)).toEqual([true, false])
  expect(await open(3, false)).toEqual([false, false])
  page.unmount()
})

it('opens Settings on its tab for pull requests from its gear', async () => {
  const { settingsTab, ui } = await import('@/stores/ui')
  settingsTab.value = 'general'
  openPull.value = { repo: 'acme/web', number: 1 }
  const page = mount(PullPage, { global: { plugins: [i18n] } })
  await page.get('button[aria-label="Settings"]').trigger('click')
  expect(settingsTab.value).toBe('pull')
  expect(ui.settingsOpen).toBe(true)
  ui.settingsOpen = false
  page.unmount()
})
