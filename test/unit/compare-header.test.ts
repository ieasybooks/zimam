import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'

import { i18n } from '@/locale'

// Nuxt UI's button is a link with its label, and the header's other parts aren't what this tests.
vi.mock('@nuxt/ui/components/Button.vue', async () => {
  const vue = await import('vue')
  return {
    default: vue.defineComponent({
      props: { to: String, label: String },
      setup: (props) => () => vue.h('a', { href: props.to }, props.label),
    }),
  }
})
const { stand } = vi.hoisted(() => ({
  stand: (slotted: boolean) => async () => {
    const vue = await import('vue')
    return {
      default: vue.defineComponent({
        setup:
          (_, { slots }) =>
          () =>
            slotted ? slots.default?.() : null,
      }),
    }
  },
}))
vi.mock('@nuxt/ui/components/Icon.vue', stand(false))
vi.mock('@nuxt/ui/components/Skeleton.vue', stand(false))
vi.mock('@/components/pull/FoldingHeader.vue', stand(true))
vi.mock('@/components/pull/ComparePickers.vue', stand(false))
vi.mock('@/components/pull/StatePill.vue', stand(false))
vi.mock('@/components/pull/StatusChips.vue', stand(false))
vi.mock('@/components/pull/ChangeSize.vue', stand(false))

// Two branches whose pull request is open.
vi.mock('@/stores/pull', () => ({
  comparison: ref({
    ref: { repo: 'acme/web', base: 'main', head: 'feat' },
    pull: { repo: 'acme/web', number: 7 },
    commitCount: 2,
    behind: 0,
  }),
  openedPullForm: () => {},
}))

const { default: CompareHeader } = await import('@/components/pull/CompareHeader.vue')
const { page, openPull, pullPart } = await import('@/stores/view')

describe('the compare header', () => {
  it('leads to the pull request opened from the branches, at its files, in Zimam', async () => {
    const review = mount(CompareHeader, { global: { plugins: [i18n] } }).get('a[href="/acme/web/pull/7/files"]')
    await review.trigger('click', { ctrlKey: true })
    expect(page.value).toBe('items')
    await review.trigger('click')
    expect([page.value, openPull.value, pullPart.value]).toEqual(['pull', { repo: 'acme/web', number: 7 }, 'files'])
    history.replaceState(null, '', '/')
  })
})
