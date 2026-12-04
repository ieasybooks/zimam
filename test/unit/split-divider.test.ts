import { mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { h, nextTick, withDirectives } from 'vue'

/** The divider's modules fresh, as a page load reads what's kept. */
async function load() {
  vi.resetModules()
  const split = await import('@/components/pull/split')
  const { default: SplitDivider } = await import('@/components/pull/SplitDivider.vue')
  const { i18n } = await import('@/locale')
  return { ...split, SplitDivider, i18n }
}

// Frames run when the test says: a drag moves the divider once a frame.
let frames: FrameRequestCallback[] = []
const frame = () => frames.splice(0).forEach((run) => run(0))

const pointer = (type: string, clientX: number) =>
  new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, clientX, pointerId: 1 })

beforeEach(() => {
  localStorage.clear()
  frames = []
  vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => frames.push(run))
  vi.stubGlobal('cancelAnimationFrame', () => (frames = []))
})
afterEach(() => vi.unstubAllGlobals())

describe('the share', () => {
  it('starts even, and comes back from the last visit within its limits', async () => {
    expect((await load()).split.value).toBe(0.5)
    localStorage.setItem('zimam:split', '0.65')
    expect((await load()).split.value).toBe(0.65)
    localStorage.setItem('zimam:split', '0.95')
    expect((await load()).split.value).toBe(0.8)
  })

  it('lays out every grid that asks for it, as it moves', async () => {
    const { setSplit, vSplit } = await load()
    const wrapper = mount({ render: () => withDirectives(h('div'), [[vSplit]]) })
    const share = () => (wrapper.element as HTMLElement).style.getPropertyValue('--split')
    expect(share()).toBe('0.5')
    setSplit(0.3, false)
    await nextTick()
    expect(share()).toBe('0.3')
    wrapper.unmount()
  })
})

describe('the divider', () => {
  let wrapper: VueWrapper
  let split: Awaited<ReturnType<typeof load>>['split']

  /** A file's grid whose sides' lines share 1,000 pixels, between line numbers 40 wide. */
  async function draw() {
    const loaded = await load()
    split = loaded.split
    wrapper = mount(
      { render: () => h('div', { class: 'grid' }, [h(loaded.SplitDivider)]) },
      { attachTo: document.body, global: { plugins: [loaded.i18n] } },
    )
    const grid = wrapper.element
    const style = getComputedStyle
    vi.spyOn(window, 'getComputedStyle').mockImplementation((element) =>
      element === grid ? ({ gridTemplateColumns: '40px 500px 40px 500px' } as CSSStyleDeclaration) : style(element),
    )
    const edge = wrapper.find('[role="separator"]')
    Object.assign(edge.element, { setPointerCapture() {} })
    return edge
  }
  afterEach(() => {
    wrapper.unmount()
    vi.restoreAllMocks()
  })

  it('moves by the share of the lines’ width dragged, once a frame, and keeps it once let go', async () => {
    const edge = (await draw()).element
    edge.dispatchEvent(pointer('pointerdown', 500))
    dispatchEvent(pointer('pointermove', 600))
    expect(split.value).toBe(0.5)
    frame()
    expect(split.value).toBeCloseTo(0.6)
    expect(localStorage.getItem('zimam:split')).toBeNull()
    dispatchEvent(pointer('pointerup', 650))
    expect(split.value).toBeCloseTo(0.65)
    expect(Number(localStorage.getItem('zimam:split'))).toBeCloseTo(0.65)
  })

  it('stops at either side’s narrowest', async () => {
    const edge = (await draw()).element
    edge.dispatchEvent(pointer('pointerdown', 500))
    dispatchEvent(pointer('pointerup', 100))
    expect(split.value).toBe(0.2)
    expect(localStorage.getItem('zimam:split')).toBe('0.2')
  })

  it('moves by arrows, further with Shift, and to either end', async () => {
    const edge = await draw()
    await edge.trigger('keydown', { key: 'ArrowRight' })
    expect(split.value).toBeCloseTo(0.52)
    await edge.trigger('keydown', { key: 'ArrowLeft', shiftKey: true })
    expect(split.value).toBeCloseTo(0.42)
    await edge.trigger('keydown', { key: 'End' })
    expect(split.value).toBe(0.8)
    expect(edge.attributes('aria-valuenow')).toBe('80')
    await edge.trigger('keydown', { key: 'Home' })
    expect(split.value).toBe(0.2)
    expect(localStorage.getItem('zimam:split')).toBe('0.2')
  })

  it('splits evenly again on a double click', async () => {
    const edge = await draw()
    await edge.trigger('keydown', { key: 'End' })
    await edge.trigger('dblclick')
    expect(split.value).toBe(0.5)
    expect(edge.attributes('aria-valuenow')).toBe('50')
  })
})
