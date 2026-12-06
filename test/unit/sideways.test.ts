import { describe, expect, it, vi } from 'vitest'

import { keepSideways, scrollSideways, scrollUpDown, sidewaysDelta } from '@/components/sideways'

// jsdom lays nothing out: a box's widths and scroll are what each test says.
function box(clientWidth: number, scrollWidth: number, scrollLeft: number, style = 'overflow-x: auto') {
  const element = document.createElement('div')
  element.setAttribute('style', style)
  Object.defineProperties(element, {
    clientWidth: { value: clientWidth },
    scrollWidth: { value: scrollWidth },
    scrollLeft: { value: scrollLeft },
  })
  return element
}

// Code in its own box, with `inner` in it, if any, each taking the wheel as on the page: whether a wheel over the
// innermost is kept from the browser.
function kept(code: HTMLElement, init: WheelEventInit, inner?: HTMLElement) {
  if (inner) code.append(inner)
  const line = document.createElement('span')
  ;(inner ?? code).append(line)
  for (const part of [code, inner]) part?.addEventListener('wheel', keepSideways)
  const event = new WheelEvent('wheel', { bubbles: true, cancelable: true, ...init })
  const prevent = vi.spyOn(event, 'preventDefault')
  line.dispatchEvent(event)
  return prevent.mock.calls.length > 0
}
const back = { deltaX: -30 }
const forward = { deltaX: 30 }

describe('a sideways swipe over code', () => {
  it('is a horizontal move, or a vertical one with Shift, which the browser scrolls sideways', () => {
    expect(sidewaysDelta(new WheelEvent('wheel', { deltaX: -30, deltaY: 4 }))).toBe(-30)
    expect(sidewaysDelta(new WheelEvent('wheel', { deltaX: 2, deltaY: 40 }))).toBe(0)
    expect(sidewaysDelta(new WheelEvent('wheel', { deltaY: 40, shiftKey: true }))).toBe(40)
  })

  it('is the browser’s, for Back and Forward, over code that fits', () => {
    expect(kept(box(800, 800, 0), back)).toBe(false)
    expect(kept(box(800, 800, 0), forward)).toBe(false)
  })

  it('is left alone while it moves up and down, or once the browser no longer lets it be stopped', () => {
    expect(kept(box(800, 1200, 0), { deltaX: -2, deltaY: 30 })).toBe(false)
    expect(kept(box(800, 1200, 0), { ...back, cancelable: false })).toBe(false)
  })

  it('scrolls wide code, and stops at its end', () => {
    expect(kept(box(800, 1200, 200), back)).toBe(false)
    expect(kept(box(800, 1200, 200), forward)).toBe(false)
    expect(kept(box(800, 1200, 0), back)).toBe(true)
    expect(kept(box(800, 1200, 0), forward)).toBe(false)
    expect(kept(box(800, 1200, 400), forward)).toBe(true)
    // A zoomed page can leave the scroll a fraction short of the end.
    expect(kept(box(800, 1200, 399.5), forward)).toBe(true)
  })

  it('stops at the end of right-to-left code, which starts at 0 and goes negative', () => {
    const rtl = 'overflow-x: auto; direction: rtl'
    expect(kept(box(800, 1200, 0, rtl), forward)).toBe(true)
    expect(kept(box(800, 1200, 0, rtl), back)).toBe(false)
    expect(kept(box(800, 1200, -400, rtl), back)).toBe(true)
  })

  it('scrolls whichever box under it can still go its way, as a comment’s code block in the diff', () => {
    expect(kept(box(800, 1200, 0), back, box(600, 900, 100))).toBe(false)
    expect(kept(box(800, 1200, 200), back, box(600, 900, 0))).toBe(false)
    expect(kept(box(800, 1200, 0), back, box(600, 900, 0))).toBe(true)
    expect(kept(box(800, 800, 0), back, box(600, 900, 0))).toBe(true)
  })

  it('counts only boxes that scroll: what spills out of one that doesn’t is no wide code', () => {
    expect(kept(box(800, 800, 0), back, box(600, 900, 0, 'overflow-x: visible'))).toBe(false)
  })
})

// A scroll stops at its ends, as a browser's does.
const within = (value: number, room: number) => Math.min(Math.max(value, 0), room)

// A box whose scroll moves, as the lines of a file or the list under a toolbar.
function scroller(clientWidth: number, scrollWidth: number, clientHeight = 600, scrollHeight = clientHeight) {
  const element = document.createElement('div')
  element.setAttribute('style', 'overflow-x: auto; overflow-y: auto')
  let left = 0
  let top = 0
  Object.defineProperties(element, {
    clientWidth: { value: clientWidth },
    scrollWidth: { value: scrollWidth },
    clientHeight: { value: clientHeight },
    scrollHeight: { value: scrollHeight },
    scrollLeft: {
      get: () => left,
      set: (value: number) => {
        left = within(value, scrollWidth - clientWidth)
      },
    },
    scrollTop: {
      get: () => top,
      set: (value: number) => {
        top = within(value, scrollHeight - clientHeight)
      },
    },
  })
  return element
}

// A wheel over `over`, in a file whose lines are `lines`, taken by the file: whether the browser was kept from it.
function overFile(lines: HTMLElement | null, init: WheelEventInit, over = document.createElement('span')) {
  const file = document.createElement('section')
  file.append(over.parentElement ?? over)
  file.addEventListener('wheel', (event) => scrollSideways(event, lines))
  const event = new WheelEvent('wheel', { bubbles: true, cancelable: true, ...init })
  const prevent = vi.spyOn(event, 'preventDefault')
  over.dispatchEvent(event)
  return prevent.mock.calls.length > 0
}

describe('a sideways move anywhere over a file', () => {
  it('scrolls its lines, as from its header or a side with no line, and keeps the swipe from the browser', () => {
    const lines = scroller(800, 1200)
    expect(overFile(lines, forward)).toBe(true)
    expect(lines.scrollLeft).toBe(30)
    expect(overFile(lines, back)).toBe(true)
    expect(lines.scrollLeft).toBe(0)
  })

  it('is the browser’s when the lines fit, and up and down always', () => {
    const lines = scroller(800, 800)
    expect(overFile(lines, back)).toBe(false)
    const wide = scroller(800, 1200)
    expect(overFile(wide, { deltaX: 2, deltaY: 40 })).toBe(false)
    expect(wide.scrollLeft).toBe(0)
  })

  it('leaves its own lines to the browser while they can go the swipe’s way, and keeps a swipe at their end', () => {
    const lines = scroller(800, 1200)
    const code = document.createElement('span')
    lines.append(code)
    expect(overFile(lines, forward, code)).toBe(false)
    expect(lines.scrollLeft).toBe(0)
    expect(overFile(lines, back, code)).toBe(true)
    expect(lines.scrollLeft).toBe(0)
  })

  it('leaves to a box under the pointer that scrolls by itself, as a comment’s code block', () => {
    const lines = scroller(800, 1200)
    const code = box(600, 900, 100)
    const word = document.createElement('span')
    code.append(word)
    expect(overFile(lines, back, word)).toBe(false)
    expect(lines.scrollLeft).toBe(0)
  })

  it('keeps a swipe at the end of a box from the browser, in a file whose lines wrap', () => {
    const code = box(600, 900, 0)
    const word = document.createElement('span')
    code.append(word)
    expect(overFile(null, back, word)).toBe(true)
    expect(overFile(null, back)).toBe(false)
  })

  it('leaves a wheel with Ctrl held, as a pinch, to the browser, which zooms with it', () => {
    const lines = scroller(800, 1200)
    expect(overFile(lines, { ...forward, ctrlKey: true })).toBe(false)
    expect(overFile(lines, { deltaY: 40, shiftKey: true, ctrlKey: true })).toBe(false)
    expect(lines.scrollLeft).toBe(0)
  })

  it('counts a mouse’s lines and pages in pixels', () => {
    const lines = scroller(800, 4000)
    overFile(lines, { deltaX: 3, deltaMode: WheelEvent.DOM_DELTA_LINE })
    expect(lines.scrollLeft).toBe(48)
    overFile(lines, { deltaX: 1, deltaMode: WheelEvent.DOM_DELTA_PAGE })
    expect(lines.scrollLeft).toBe(848)
  })
})

// A wheel over a toolbar on `list`: whether the browser was kept from it.
function overToolbar(list: HTMLElement | null, init: WheelEventInit) {
  const event = new WheelEvent('wheel', { cancelable: true, ...init })
  scrollUpDown(event, list)
  return event.defaultPrevented
}

describe('a move up or down over a toolbar', () => {
  it('scrolls the list under it, in pixels', () => {
    const list = scroller(800, 800, 600, 5000)
    expect(overToolbar(list, { deltaY: 40 })).toBe(true)
    expect(list.scrollTop).toBe(40)
    overToolbar(list, { deltaY: 3, deltaMode: WheelEvent.DOM_DELTA_LINE })
    expect(list.scrollTop).toBe(88)
    overToolbar(list, { deltaY: 1, deltaMode: WheelEvent.DOM_DELTA_PAGE })
    expect(list.scrollTop).toBe(688)
    overToolbar(list, { deltaY: -100 })
    expect(list.scrollTop).toBe(588)
  })

  it('leaves a sideways move alone, and does nothing without a list', () => {
    const list = scroller(800, 800, 600, 5000)
    expect(overToolbar(list, { deltaX: 40, deltaY: 2 })).toBe(false)
    expect(overToolbar(list, { deltaY: 40, shiftKey: true })).toBe(false)
    expect(list.scrollTop).toBe(0)
    expect(overToolbar(null, { deltaY: 40 })).toBe(false)
  })

  it('leaves a wheel with Ctrl held, as a pinch, to the browser, which zooms with it', () => {
    const list = scroller(800, 800, 600, 5000)
    expect(overToolbar(list, { deltaY: 40, ctrlKey: true })).toBe(false)
    expect(list.scrollTop).toBe(0)
  })
})
