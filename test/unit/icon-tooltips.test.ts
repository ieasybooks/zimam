import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

import FilterBar from '@/components/FilterBar.vue'
import MoreMenu from '@/components/MoreMenu.vue'
import PostBlock from '@/components/PostBlock.vue'
import DiffRows, { type Row } from '@/components/pull/DiffRows.vue'
import SyncStatus from '@/components/SyncStatus.vue'
import { GAP_STEP } from '@/lib/diff'
import type { Post } from '@/lib/posts'
import { i18n } from '@/locale'
import { settings } from '@/stores/settings'
import { filters, resetFilters } from '@/stores/view'

// jsdom has no media queries.
vi.hoisted(() => {
  globalThis.matchMedia = () => ({ matches: true, addEventListener: () => {} }) as unknown as MediaQueryList
})

// Nuxt UI's components need its Vite plugin. Plain stand-ins do here: a button is a button with its label, and a
// tooltip a span that says its text.
const { stand } = vi.hoisted(() => ({
  stand:
    (tag: string, slotNames: string[] = ['default']) =>
    async () => {
      const vue = await import('vue')
      return {
        default: vue.defineComponent({
          props: { label: { type: String, default: undefined }, text: { type: String, default: undefined } },
          setup:
            (props, { slots }) =>
            () =>
              vue.h(
                tag,
                props.text === undefined ? {} : { 'data-tip': props.text },
                props.label ?? slotNames.flatMap((name) => slots[name]?.() ?? []),
              ),
        }),
      }
    },
}))
vi.mock('@nuxt/ui/components/Avatar.vue', stand('span'))
vi.mock('@nuxt/ui/components/Button.vue', stand('button'))
vi.mock('@nuxt/ui/components/DropdownMenu.vue', stand('span'))
vi.mock('@nuxt/ui/components/FieldGroup.vue', stand('span'))
vi.mock('@nuxt/ui/components/Icon.vue', stand('span'))
vi.mock('@nuxt/ui/components/Input.vue', stand('span', ['default', 'trailing']))
vi.mock('@nuxt/ui/components/Kbd.vue', stand('kbd'))
vi.mock('@nuxt/ui/components/Popover.vue', stand('span'))
vi.mock('@nuxt/ui/components/Skeleton.vue', stand('span'))
vi.mock('@nuxt/ui/components/Tooltip.vue', stand('span'))

const tips = (wrapper: ReturnType<typeof mount>) =>
  wrapper
    .findAll('[data-tip]')
    .filter((tip) => tip.find('button').exists())
    .map((tip) => [tip.attributes('data-tip'), tip.find('button').attributes('aria-label')])

/** Buttons that show only an icon and say what they do to a screen reader alone. */
const untipped = (wrapper: ReturnType<typeof mount>) =>
  wrapper
    .findAll('button[aria-label]')
    .filter((button) => !button.text().trim() && !button.element.closest('[data-tip]'))
    .map((button) => button.attributes('aria-label'))

// A diff's rows with one gap of folded lines: the first block of its file, the last, or one between changes.
const gap = (
  first: boolean,
  last: boolean,
  { heading = '', ...options }: { attachTo?: HTMLElement; heading?: string } = {},
) => {
  const row: Row = { kind: 'gap', key: 'g10', from: 10, to: 10 + GAP_STEP * 3, first, last, id: 10, heading }
  return mount(DiffRows, {
    props: { rows: [row], mode: 'unified', wrap: false, old: null, new: null },
    global: { plugins: [i18n] },
    ...options,
  })
}
const below = `Show ${GAP_STEP} lines below`
const above = `Show ${GAP_STEP} lines above`

const bar = () => mount(FilterBar, { global: { plugins: [i18n] } })

describe("a diff's hidden lines", () => {
  it('name their arrows, and draw their tooltips once pointed at', async () => {
    const wrapper = gap(false, false)
    expect(wrapper.findAll('[data-tip]')).toHaveLength(0)
    expect(wrapper.findAll('button[aria-label]').map((button) => button.attributes('aria-label'))).toEqual([
      below,
      above,
    ])

    await wrapper.find('div').trigger('pointerenter', { pointerType: 'mouse' })
    expect(tips(wrapper)).toEqual([
      [below, below],
      [above, above],
    ])
  })

  it('leave a touch alone', async () => {
    const wrapper = gap(false, false)
    await wrapper.find('div').trigger('pointerenter', { pointerType: 'touch' })
    expect(wrapper.findAll('[data-tip]')).toHaveLength(0)
  })

  it('draw their tooltips once the keyboard reaches them, and keep its focus on the arrow it reached', async () => {
    const wrapper = gap(false, false, { attachTo: document.body })
    wrapper.findAll('button')[1].element.focus()
    await nextTick()
    await nextTick()
    expect(tips(wrapper)).toHaveLength(2)
    expect(document.activeElement?.getAttribute('aria-label')).toBe(above)
    wrapper.unmount()
  })

  it('say what the lines below them are in', () => {
    expect(gap(false, false, { heading: 'def place' }).text()).toContain('def place')
  })

  it('tip only the arrows a gap has, and ask the diff to show the lines that arrow names', async () => {
    const wrapper = gap(true, false)
    await wrapper.find('div').trigger('pointerenter', { pointerType: 'mouse' })
    expect(tips(wrapper)).toEqual([[above, above]])
    await wrapper.find('[data-tip] button').trigger('click')
    expect(wrapper.emitted('expand')).toEqual([[expect.objectContaining({ from: 10 }), 'above']])
  })
})

describe('the search', () => {
  afterEach(() => resetFilters())

  it('tips its help', () => {
    const wrapper = bar()
    expect(untipped(wrapper)).toEqual([])
    expect(tips(wrapper)).toContainEqual(['How to filter by typing', 'How to filter by typing'])
  })

  it('tips the button that clears it, and names it for what it clears', async () => {
    filters.q = 'author:octocat'
    const wrapper = bar()
    expect(untipped(wrapper)).toEqual([])
    expect(tips(wrapper)).toContainEqual(['Clear search', 'Clear search'])
    await wrapper.find('[data-tip="Clear search"] button').trigger('click')
    expect(filters.q).toBe('')
  })
})

describe('the other buttons that show only an icon', () => {
  const bots = settings.bots
  afterEach(() => {
    settings.bots = bots
  })

  it('tip the sync’s refresh', () => {
    const wrapper = mount(SyncStatus, { global: { plugins: [i18n] } })
    expect(untipped(wrapper)).toEqual([])
    expect(tips(wrapper)).toContainEqual(['Refresh now', 'Refresh now'])
  })

  it('tip a … menu with what it holds', () => {
    const wrapper = mount(MoreMenu, { props: { items: [], label: 'Fold and unfold' }, global: { plugins: [i18n] } })
    expect(tips(wrapper)).toEqual([['Fold and unfold', 'Fold and unfold']])
  })

  it('tip the button that folds a bot’s comment again, once it’s shown by hand', async () => {
    settings.bots = 'collapse'
    const post: Post = {
      id: 'c1',
      url: 'https://github.com/o/r/pull/1#issuecomment-1',
      author: { login: 'ci-bot', avatarUrl: '', bot: true },
      role: null,
      createdAt: '2026-12-01T10:00:00Z',
      edited: false,
      html: '',
      hidden: null,
    }
    const wrapper = mount(PostBlock, { props: { post, place: 'conversation' }, global: { plugins: [i18n] } })
    await wrapper.find('button').trigger('click')
    expect(untipped(wrapper)).toEqual([])
    expect(tips(wrapper)).toContainEqual(['Fold this comment', 'Fold this comment'])
  })
})
