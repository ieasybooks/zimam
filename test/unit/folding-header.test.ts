import { mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

import FoldingHeader from '@/components/pull/FoldingHeader.vue'
import { reveal } from '@/components/pull/navigation'
import { scroller } from '@/components/pull/scroller'
import { i18n } from '@/locale'

// jsdom has no media queries, no sizes to watch, and no `inert` to say whether the attribute is there, as a browser's
// does.
vi.hoisted(() => {
  globalThis.matchMedia = () => ({ matches: false, addEventListener: () => {} }) as unknown as MediaQueryList
  globalThis.ResizeObserver = class {
    observe() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
  Object.defineProperty(HTMLElement.prototype, 'inert', {
    get(this: HTMLElement) {
      return this.hasAttribute('inert')
    },
    set(this: HTMLElement, value: boolean) {
      this.toggleAttribute('inert', value)
    },
  })
})

// Nuxt UI's components need its Vite plugin. Stand-ins do here: an icon is nothing, a tooltip what it wraps.
vi.mock('@nuxt/ui/components/Icon.vue', () => ({ default: { render: () => null } }))
vi.mock('@nuxt/ui/components/Tooltip.vue', () => ({
  default: {
    props: ['text'],
    setup:
      (_props: unknown, { slots }: { slots: { default?: () => unknown } }) =>
      () =>
        slots.default?.(),
  },
}))

// jsdom lays nothing out, so the page's sizes are given: a window 600 high, a header 120 high that folds to 36, and the
// diff under it, which gets what the header doesn't take.
const WINDOW = 600
const FULL = 120
const THIN = 36
let wrapper: VueWrapper
let diff: HTMLElement
let diffHeight = 2000
let top = 0

const header = (part: 'root' | 'full' | 'thinRow') => wrapper.find({ ref: part }).element as HTMLElement
const headerHeight = () => parseInt(header('root').style.height) || FULL
const folded = () => header('full').inert

/** Lets the scrolls sent so far arrive. */
const settle = () => new Promise((resolve) => setTimeout(resolve))
/** The reader scrolls the diff to a place, as far as it goes. */
async function scrollTo(place: number) {
  diff.scrollTop = place
  await settle()
  vi.advanceTimersByTime(400)
  await settle()
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] })
  top = 0
  diffHeight = 2000
  diff = document.createElement('div')
  Object.defineProperties(diff, {
    scrollHeight: { get: () => diffHeight },
    clientHeight: { get: () => WINDOW - headerHeight() },
    scrollTop: {
      get: () => top,
      // As a browser does, moving the diff from script sends a scroll too, a moment later.
      set: (value: number) => {
        const was = top
        top = Math.max(0, Math.min(value, diffHeight - (WINDOW - headerHeight())))
        if (top !== was) queueMicrotask(() => diff.dispatchEvent(new Event('scroll')))
      },
    },
  })
  wrapper = mount(FoldingHeader, {
    props: { state: { look: { icon: '', color: '', pill: '' }, text: 'Open' } },
    slots: { default: '<p>details</p>', title: 'A pull request' },
    global: { plugins: [i18n] },
  })
  Object.defineProperty(header('full'), 'offsetHeight', { value: FULL })
  Object.defineProperty(header('thinRow'), 'offsetHeight', { value: THIN })
  Object.defineProperty(header('root'), 'offsetHeight', { get: headerHeight })
  scroller.value = diff
})
afterEach(() => {
  wrapper.unmount()
  scroller.value = null
  vi.useRealTimers()
})

describe("a page's header", () => {
  it('folds on the first scroll down, and comes back once the diff is scrolled back to its top', async () => {
    await scrollTo(3)
    expect(folded()).toBe(true)
    expect(headerHeight()).toBe(THIN)
    // Folding took the scroll: the diff is at its top, but for what it keeps to be scrolled back up by.
    expect(top).toBe(1)

    await scrollTo(0)
    expect(folded()).toBe(false)
  })

  it('stays as it is over a diff that would fit whole once it folded', async () => {
    diffHeight = WINDOW - FULL + (FULL - THIN) / 2
    await scrollTo(3)
    expect(folded()).toBe(false)
    expect(headerHeight()).toBe(FULL)
  })

  it('asked back by hand, keeps the code where it was, and folds again only once the diff moves on', async () => {
    await scrollTo(300)
    expect(folded()).toBe(true)
    const reading = top
    await wrapper.find('button').trigger('click')
    vi.advanceTimersByTime(400)
    await nextTick()
    expect(folded()).toBe(false)
    expect(top).toBe(reading + FULL - THIN)

    await scrollTo(top + 20)
    expect(folded()).toBe(false)
    await scrollTo(top + 40)
    expect(folded()).toBe(true)
  })

  it("stays folded over a jump to the diff's top, which can still be scrolled back up to bring it back", async () => {
    await scrollTo(300)
    const file = document.createElement('section')
    file.scrollIntoView = () => (diff.scrollTop = 0)
    reveal(file, 'start')
    await settle()
    expect(folded()).toBe(true)
    expect(top).toBe(1)

    await scrollTo(0)
    expect(folded()).toBe(false)
  })

  it("asked back at the diff's top, leaves the diff at its top", async () => {
    await scrollTo(3)
    await wrapper.find('button').trigger('click')
    vi.advanceTimersByTime(400)
    await nextTick()
    expect(folded()).toBe(false)
    expect(top).toBe(1)
  })
})
