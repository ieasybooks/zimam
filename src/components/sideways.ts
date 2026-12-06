// A sideways swipe on a trackpad: over the page, the browser goes back or forward with it. Over a box wider than it
// shows, as code, a post's code block or a row of chips, the box takes it, and the browser mustn't turn a swipe that
// runs into the box's end into Back. The page has its say only as a swipe starts: once it lets a box take one, the rest
// of it can't be stopped. So such a box has an overscroll-behavior-x of `contain`, which keeps in it a swipe that
// reaches its end, and its part has keepSideways take its wheel. A file's diff has scrollSideways instead: its lines
// scroll wherever the pointer is over the file.

const LINE = 16
/** A wheel move's pixels, from one that counts lines or pages, as some mice do: a page is `page` pixels. */
function inPixels(event: WheelEvent, delta: number, page: number) {
  if (event.deltaMode === WheelEvent.DOM_DELTA_LINE) return delta * LINE
  if (event.deltaMode === WheelEvent.DOM_DELTA_PAGE) return delta * page
  return delta
}

/** A wheel's sideways move: its horizontal delta, or a vertical one with Shift, which turns it sideways. 0 otherwise. */
export const sidewaysDelta = (event: WheelEvent) =>
  Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.shiftKey ? event.deltaY : 0

const scrollsSideways = (box: HTMLElement) => box.scrollWidth > box.clientWidth

// A wheel with Ctrl held, as a trackpad's pinch, which comes as one, is the browser's: it zooms the page with it.
const zooms = (event: WheelEvent) => event.ctrlKey

// Whether a box that scrolls sideways can still go the move's way. A right-to-left box starts at 0 and goes negative.
// A zoomed page can leave the scroll a fraction short of an end.
function canGo(box: HTMLElement, delta: number) {
  const room = box.scrollWidth - box.clientWidth
  const [start, end] = getComputedStyle(box).direction === 'rtl' ? [-room, 0] : [0, room]
  return delta < 0 ? box.scrollLeft > start + 1 : box.scrollLeft < end - 1
}

/**
 * What a sideways move meets under the pointer: a box that scrolls by itself and can still go the move's way, which the
 * browser scrolls and keeps the rest of that swipe to; else one wider than it shows, at its end; else nothing that
 * scrolls. It looks all the way up, so parts inside others, as a comment in a diff, answer as one.
 */
function sidewaysAt(event: WheelEvent, delta: number): 'scrolls' | 'end' | 'none' {
  let met: 'end' | 'none' = 'none'
  for (let box = event.target as Element | null; box; box = box.parentElement) {
    if (!(box instanceof HTMLElement) || !scrollsSideways(box) || !/auto|scroll/.test(getComputedStyle(box).overflowX))
      continue
    if (canGo(box, delta)) return 'scrolls'
    met = 'end'
  }
  return met
}

/** The wheel handler of a part whose boxes scroll by themselves: a swipe at a box's end stops there. */
export function keepSideways(event: WheelEvent) {
  const delta = sidewaysDelta(event)
  if (delta && event.cancelable && sidewaysAt(event, delta) === 'end') event.preventDefault()
}

/**
 * The wheel handler of a part whose lines scroll sideways in one box, `lines`, as a file's diff, whose lines are past
 * its header and in a split view scroll through a bar under it: a sideways move anywhere over the part scrolls them,
 * unless what's under the pointer scrolls by itself. With nothing to scroll there, a swipe at a box's end stops there,
 * and any other is the browser's.
 */
export function scrollSideways(event: WheelEvent, lines: HTMLElement | null | undefined) {
  const delta = sidewaysDelta(event)
  if (!delta || zooms(event)) return
  const met = sidewaysAt(event, delta)
  if (met === 'scrolls') return
  if (lines && scrollsSideways(lines)) lines.scrollLeft += inPixels(event, delta, lines.clientWidth)
  else if (met === 'none') return
  if (event.cancelable) event.preventDefault()
}

/** The wheel handler of a strip over a box that scrolls up and down, as a toolbar over a list: such a move scrolls it. */
export function scrollUpDown(event: WheelEvent, box: HTMLElement | null | undefined) {
  if (!box || !event.deltaY || zooms(event) || sidewaysDelta(event)) return
  box.scrollTop += inPixels(event, event.deltaY, box.clientHeight)
  if (event.cancelable) event.preventDefault()
}
