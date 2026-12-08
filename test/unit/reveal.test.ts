import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { reveal } from '@/components/pull/navigation'
import { scroller } from '@/components/pull/scroller'

// jsdom lays nothing out, and has no media queries and no sizes to watch: a stand-in tells of an element's growth when
// a test says so, to whatever watches it, and the frame after comes when a test runs the timers.
const watching = vi.hoisted(() => [] as { told: () => void; watched: Set<Element> }[])
vi.hoisted(() => {
  globalThis.matchMedia = () => ({ matches: false, addEventListener: () => {} }) as unknown as MediaQueryList
  globalThis.ResizeObserver = class {
    entry: { told: () => void; watched: Set<Element> }
    constructor(told: () => void) {
      this.entry = { told, watched: new Set() }
      watching.push(this.entry)
    }
    observe(element: Element) {
      this.entry.watched.add(element)
    }
    disconnect() {
      this.entry.watched.clear()
    }
  } as unknown as typeof ResizeObserver
})
/** A file in the diff grows, as one drawn once near the screen does, and a frame passes. */
function grow(file = box.querySelectorAll('section')[1]) {
  for (const each of watching) if (each.watched.has(file)) each.told()
  vi.runAllTimers()
}

let box: HTMLElement
let line: HTMLElement
let scrolled: Element[]
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'setTimeout'] })
  watching.length = 0
  box = document.createElement('div')
  box.innerHTML =
    '<section><div style="content-visibility: auto"><div class="line"></div></div></section><section></section>'
  document.body.append(box)
  line = box.querySelector('.line')!
  scroller.value = box
  scrolled = []
  // Bringing a line into view scrolls the diff to it.
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolled.push(this)
    box.scrollTop += 100
  }
})
afterEach(() => {
  vi.useRealTimers()
  box.remove()
  scroller.value = null
})

describe('a line brought into view', () => {
  it('is laid out while the diff scrolls to it, though its file is off screen, and while it is held there', () => {
    const lines = line.parentElement!
    let shown = ''
    Element.prototype.scrollIntoView = () => (shown = lines.style.contentVisibility)
    reveal(line, 'center')
    expect(shown).toBe('visible')
    grow()
    expect(lines.style.contentVisibility).toBe('visible')
    dispatchEvent(new Event('wheel'))
    expect(lines.style.contentVisibility).toBe('')
  })

  it('stays in view as the files around it grow', () => {
    reveal(line, 'center')
    grow()
    grow()
    expect(scrolled).toEqual([line, line, line])
  })

  it.each(['pointerdown', 'keydown', 'wheel', 'touchstart'])('is let go at the reader’s first %s', (type) => {
    reveal(line, 'center')
    dispatchEvent(new Event(type))
    grow()
    expect(scrolled).toEqual([line])
  })

  it('is let go once the reader scrolls, or something else is brought into view', () => {
    reveal(line, 'center')
    box.scrollTop += 40
    grow()
    expect(scrolled).toEqual([line])

    // A growth told just before something else is brought into view, whose frame comes after.
    const other = box.querySelectorAll('section')[1]
    reveal(line, 'center')
    for (const each of watching) if (each.watched.size) each.told()
    reveal(other, 'start')
    grow()
    expect(scrolled).toEqual([line, line, other, other])
  })
})
