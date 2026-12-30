// The page's one scroll position. The browser moves a page on a thread of its own, a frame or two before a script can
// draw, so whatever is drawn drags behind the words. Here the wheel moves the page in the same frame that draws the
// cords: exactly as far as the visitor asked, on a spring that has no overshoot. Touch, keys and the scrollbar stay the
// browser's own.
const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '])

export interface Scroller {
  // Moves the page on by dt seconds and says where it is, to a fraction of a pixel.
  step: (dt: number) => number
  glide: (to: number) => void
  stop: () => void
}

export function scroller(win: Window): Scroller {
  const doc = win.document.documentElement
  let y = win.scrollY
  let to = y
  let v = 0
  let own = false
  let soft = 24
  let mine = -1
  const max = () => doc.scrollHeight - win.innerHeight

  // Something inside the page that scrolls by itself, once the visitor has taken it over.
  const inner = (e: WheelEvent) => {
    for (let n = e.target as HTMLElement | null; n && n !== doc; n = n.parentElement) {
      if (n.scrollHeight <= n.clientHeight + 1) continue
      const flow = win.getComputedStyle(n).overflowY
      if (flow !== 'auto' && flow !== 'scroll') continue
      if (e.deltaY < 0 ? n.scrollTop > 0 : n.scrollTop + n.clientHeight < n.scrollHeight - 1) return true
    }
    return false
  }
  const wheel = (e: WheelEvent) => {
    if (e.defaultPrevented || e.ctrlKey || e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY) || inner(e)) return
    e.preventDefault()
    const lines = e.deltaMode !== 0
    const by = e.deltaY * (e.deltaMode === 1 ? 36 : lines ? win.innerHeight * 0.9 : 1)
    if (!own) {
      y = to = win.scrollY
      v = 0
    }
    // A wheel that clicks gets a longer spring than a trackpad, which is smooth already.
    const clicks = lines || Math.abs(by) >= 50
    soft += ((clicks ? 13 : 26) - soft) * 0.35
    to = Math.min(max(), Math.max(0, to + by))
    own = true
  }
  const theirs = () => (own = false)
  const keys = (e: KeyboardEvent) => SCROLL_KEYS.has(e.key) && theirs()
  const scrolled = () => own && Math.abs(win.scrollY - mine) > 2 && mine >= 0 && theirs()
  win.addEventListener('wheel', wheel, { passive: false })
  win.addEventListener('keydown', keys)
  win.addEventListener('touchstart', theirs, { passive: true })
  win.addEventListener('scroll', scrolled, { passive: true })

  return {
    step(dt) {
      if (!own) return (y = win.scrollY)
      const e = y - to
      const k = (v + soft * e) * dt
      const fade = Math.exp(-soft * dt)
      v = (v - soft * k) * fade
      y = to + (e + k) * fade
      if (Math.abs(to - y) < 0.25 && Math.abs(v) < 6) {
        y = to
        own = false
      }
      win.scrollTo({ top: y, behavior: 'instant' })
      mine = win.scrollY
      return y
    },
    glide(target) {
      y = win.scrollY
      v = 0
      to = Math.min(max(), Math.max(0, target))
      soft = 6
      mine = -1
      own = true
    },
    stop() {
      win.removeEventListener('wheel', wheel)
      win.removeEventListener('keydown', keys)
      win.removeEventListener('touchstart', theirs)
      win.removeEventListener('scroll', scrolled)
    },
  }
}
