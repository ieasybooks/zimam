import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

import DiffRows, { type Row } from '@/components/pull/DiffRows.vue'
import type { MoveEnd, MoveMark } from '@/lib/moves'
import { i18n } from '@/locale'
import { settings } from '@/stores/settings'

// jsdom has no media queries.
vi.hoisted(() => {
  globalThis.matchMedia = () => ({ matches: true, addEventListener: () => {} }) as unknown as MediaQueryList
})
// Nuxt UI's components need its Vite plugin. Plain stand-ins do here: each draws what it wraps.
const { stand } = vi.hoisted(() => ({
  stand: () => async () => {
    const vue = await import('vue')
    return {
      default: vue.defineComponent({
        setup:
          (_props, { slots }) =>
          () =>
            vue.h('span', slots.default?.()),
      }),
    }
  },
}))
vi.mock('@nuxt/ui/components/Avatar.vue', stand())
vi.mock('@nuxt/ui/components/Button.vue', stand())
vi.mock('@nuxt/ui/components/Icon.vue', stand())
vi.mock('@nuxt/ui/components/Popover.vue', stand())
vi.mock('@nuxt/ui/components/Skeleton.vue', stand())
vi.mock('@nuxt/ui/components/Tooltip.vue', stand())

afterEach(() => {
  settings.locale = 'en'
})

const end = (path: string, side: 'old' | 'new', from: number, to: number): MoveEnd => ({ path, side, from, to })

/** A unified diff's label row over a move's first line, and the label's text and link. */
function label(mark: MoveMark) {
  const row: Row = { kind: 'line', key: 'm4', at: 4, threads: [], cells: [{ kind: 'move', key: 'c', mark, css: [] }] }
  const wrapper = mount(DiffRows, {
    props: { rows: [row], mode: 'unified', wrap: false, old: null, new: null },
    global: { plugins: [i18n] },
  })
  const link = wrapper.find('.diff-move-link')
  return { wrapper, text: wrapper.find('.diff-move-label').text().replace(/\s+/g, ' '), link }
}

const away: MoveMark = {
  here: end('src/cart.ts', 'old', 3, 8),
  other: end('src/total.ts', 'new', 1, 6),
  first: true,
  changed: false,
}

describe("a move's label", () => {
  it('says where the lines went, and leads there', async () => {
    const { wrapper, text, link } = label(away)
    expect(text).toBe('Moved to src/total.ts:1–6')
    // A path cut short shows whole in the tooltip, and a screen reader on the link hears the whole label.
    expect(link.attributes('title')).toBe('Moved to src/total.ts:1–6')
    expect(link.attributes('aria-label')).toBe('Moved to src/total.ts:1–6')
    await link.trigger('click')
    expect(wrapper.emitted('jump')).toEqual([[away.other]])
  })

  it('says where the lines came from, whether they were edited, and names lines in the same file by number', () => {
    const back: MoveMark = { ...away, here: away.other, other: away.here, changed: true }
    expect(label(back).text).toBe('Moved with changes from src/cart.ts:3–8')
    const near = label({ ...away, other: end('src/cart.ts', 'new', 40, 45) })
    expect(near.text).toBe('Moved to lines 40–45')
    expect(near.link.attributes('aria-label')).toBe('Moved to lines 40–45')
  })

  it('reads right to left in Arabic, with the path and numbers left to right', async () => {
    settings.locale = 'ar'
    await nextTick()
    const { wrapper, text } = label({ ...away, changed: true })
    expect(text).toBe('نُقلت مع تعديلات إلى src/total.ts:1–6')
    expect(wrapper.find('.diff-move-label').attributes('dir')).toBe('rtl')
    expect(wrapper.find('.diff-move-link bdi').attributes('dir')).toBe('ltr')

    const near = label({ ...away, other: end('src/cart.ts', 'new', 40, 45) })
    expect(near.text).toBe('نُقلت إلى الأسطر 40–45')
    expect(near.wrapper.find('.diff-move-link bdi').text()).toBe('40–45')
  })
})
