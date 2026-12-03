import { mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import DragEdge, { type EdgeKey } from '@/components/DragEdge.vue'

// Frames run when the test says: a drag moves once a frame.
let frames: FrameRequestCallback[] = []
const frame = () => frames.splice(0).forEach((run) => run(0))

const pointer = (type: string, clientX: number, { button = 0, pointerId = 1 } = {}) =>
  new PointerEvent(type, { bubbles: true, cancelable: true, button, clientX, pointerId })
const root = () => document.documentElement.style
/** Presses a key on the edge: whether the edge kept it from the page. */
function press(edge: HTMLElement, init: KeyboardEventInit) {
  const key = new KeyboardEvent('keydown', { cancelable: true, ...init })
  edge.dispatchEvent(key)
  return key.defaultPrevented
}

let wrapper: VueWrapper
/** Where the edge is: moved by how far it's dragged from 100, kept once let go. */
let moves: [dx: number, done: boolean][]
let presses: [key: EdgeKey, big: boolean][]

function draw() {
  moves = []
  presses = []
  wrapper = mount(DragEdge, {
    attachTo: document.body,
    props: {
      label: 'Resize',
      min: 0,
      max: 100,
      now: 50,
      grab: () => (dx: number, done: boolean) => moves.push([dx, done]),
      press: (key: EdgeKey, big: boolean) => presses.push([key, big]),
    },
  })
  const edge = wrapper.element as HTMLElement
  Object.assign(edge, { setPointerCapture() {} })
  return edge
}
const start = (edge: HTMLElement, init?: { button?: number }) => edge.dispatchEvent(pointer('pointerdown', 100, init))

beforeEach(() => {
  frames = []
  vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => frames.push(run))
  vi.stubGlobal('cancelAnimationFrame', () => (frames = []))
})
afterEach(() => {
  wrapper.unmount()
  vi.unstubAllGlobals()
})

describe('dragging the edge', () => {
  it('moves once a frame, ends where it’s let go, and then follows no more', () => {
    start(draw())
    dispatchEvent(pointer('pointermove', 130))
    dispatchEvent(pointer('pointermove', 160))
    expect(moves).toEqual([])
    frame()
    expect(moves).toEqual([[60, false]])
    dispatchEvent(pointer('pointermove', 170))
    dispatchEvent(pointer('pointerup', 150))
    frame()
    dispatchEvent(pointer('pointermove', 400))
    frame()
    expect(moves).toEqual([
      [60, false],
      [50, true],
    ])
  })

  it('ends a cancelled drag where the pointer last moved', () => {
    start(draw())
    dispatchEvent(pointer('pointermove', 130))
    dispatchEvent(pointer('pointercancel', 0))
    expect(moves).toEqual([[30, true]])
  })

  it('follows only the pointer that grabbed it', () => {
    start(draw())
    dispatchEvent(pointer('pointermove', 400, { pointerId: 2 }))
    dispatchEvent(pointer('pointerup', 400, { pointerId: 2 }))
    frame()
    expect(moves).toEqual([])
    dispatchEvent(pointer('pointerup', 120))
    expect(moves).toEqual([[20, true]])
  })

  it('takes no second pointer while one drags it', () => {
    const edge = draw()
    start(edge)
    edge.dispatchEvent(pointer('pointerdown', 300, { pointerId: 2 }))
    dispatchEvent(pointer('pointerup', 130))
    expect(moves).toEqual([[30, true]])
    expect(root().cursor).toBe('')
    dispatchEvent(pointer('pointerup', 300, { pointerId: 2 }))
    expect(moves).toEqual([[30, true]])
  })

  it('takes only the main button', () => {
    start(draw(), { button: 2 })
    dispatchEvent(pointer('pointerup', 300))
    expect(moves).toEqual([])
    expect(root().cursor).toBe('')
  })

  it('gives the page its cursor and text selection back, however the drag ends', () => {
    const edge = draw()
    for (const end of ['pointerup', 'pointercancel']) {
      start(edge)
      expect(root().cursor).toBe('col-resize')
      expect(root().userSelect).toBe('none')
      dispatchEvent(pointer(end, 120))
      expect(root().cursor).toBe('')
      expect(root().userSelect).toBe('')
    }
  })

  it('ends where the pointer was when it leaves the page mid-drag', () => {
    start(draw())
    dispatchEvent(pointer('pointermove', 140))
    wrapper.unmount()
    expect(moves).toEqual([[40, true]])
    expect(root().cursor).toBe('')
    expect(root().userSelect).toBe('')
    wrapper = mount({ render: () => null })
  })
})

describe('moving the edge by keys', () => {
  it('takes the arrows, Home and End from the page, Shift for bigger steps', () => {
    const edge = draw()
    expect(press(edge, { key: 'ArrowRight' })).toBe(true)
    expect(press(edge, { key: 'ArrowLeft', shiftKey: true })).toBe(true)
    expect(press(edge, { key: 'Home' })).toBe(true)
    expect(press(edge, { key: 'End' })).toBe(true)
    expect(presses).toEqual([
      ['ArrowRight', false],
      ['ArrowLeft', true],
      ['Home', false],
      ['End', false],
    ])
  })

  it('leaves the browser its own, as Alt+← and ⌘+← going back, and the other keys', () => {
    const edge = draw()
    expect(press(edge, { key: 'ArrowLeft', altKey: true })).toBe(false)
    expect(press(edge, { key: 'ArrowLeft', metaKey: true })).toBe(false)
    expect(press(edge, { key: 'ArrowRight', ctrlKey: true })).toBe(false)
    expect(press(edge, { key: 'ArrowDown' })).toBe(false)
    expect(presses).toEqual([])
  })
})
