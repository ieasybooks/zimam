import { mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** The column's modules fresh, as a page load reads the kept width, in a window 1,024 wide. */
async function load() {
  vi.resetModules()
  const column = await import('@/components/pull/column')
  const { default: ColumnEdge } = await import('@/components/pull/ColumnEdge.vue')
  const { i18n } = await import('@/locale')
  const { settings } = await import('@/stores/settings')
  return { ...column, ColumnEdge, i18n, settings }
}

const pointer = (type: string, clientX: number) =>
  new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, clientX, pointerId: 1 })

let wrapper: VueWrapper
async function draw(locale: 'en' | 'ar' = 'en') {
  const loaded = await load()
  loaded.settings.locale = locale
  wrapper = mount(loaded.ColumnEdge, { attachTo: document.body, global: { plugins: [loaded.i18n] } })
  const edge = wrapper.find('[role="separator"]').element as HTMLElement
  Object.assign(edge, { setPointerCapture() {} })
  const drag = (from: number, ...to: number[]) => {
    edge.dispatchEvent(pointer('pointerdown', from))
    for (const x of to.slice(0, -1)) dispatchEvent(pointer('pointermove', x))
    dispatchEvent(pointer('pointerup', to.at(-1)!))
  }
  return { ...loaded, edge, drag }
}

beforeEach(() => {
  localStorage.clear()
  vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => (run(0), 1))
})
afterEach(() => {
  wrapper.unmount()
  vi.unstubAllGlobals()
})

describe('the side column’s edge', () => {
  it('widens the column toward the diff, and keeps the width once let go', async () => {
    const { columnWidth, edge } = await draw()
    edge.dispatchEvent(pointer('pointerdown', 400))
    dispatchEvent(pointer('pointermove', 450))
    expect(columnWidth.value).toBe(434)
    expect(localStorage.getItem('zimam:pull-column')).toBeNull()
    dispatchEvent(pointer('pointerup', 460))
    expect(columnWidth.value).toBe(444)
    expect(localStorage.getItem('zimam:pull-column')).toBe('444')
  })

  it('folds the column once dragged well past its narrowest, and opens it again at the width it had', async () => {
    const { columnOpen, columnWidth, edge } = await draw()
    edge.dispatchEvent(pointer('pointerdown', 400))
    dispatchEvent(pointer('pointermove', 350))
    dispatchEvent(pointer('pointermove', 100))
    expect(columnOpen.value).toBe(false)
    dispatchEvent(pointer('pointerup', 100))
    expect(columnOpen.value).toBe(false)
    expect(columnWidth.value).toBe(384)
    expect(localStorage.getItem('zimam:pull-column')).toBe('384')
  })

  it('widens toward the diff in a right-to-left page too, to the left', async () => {
    const { columnWidth, drag } = await draw('ar')
    drag(400, 350)
    expect(columnWidth.value).toBe(434)
  })
})
