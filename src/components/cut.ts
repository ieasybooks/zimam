// Text the page cuts off with "…": what counts as cut, and the tooltip that shows the whole of it.
import { ref, type Ref } from 'vue'

/** Text the page may cut off: Tailwind's `truncate` and `line-clamp-*`, which Nuxt UI's themes use too. */
export const CUT = '.truncate, [class*="line-clamp-"]'

/** Whether an element's text runs past its box, on one line or after a few, so the page shows it cut. */
export const isCut = (el: HTMLElement) => el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1

/** The words a sighted reader sees in an element, on one line: what's there only for screen readers stays out. */
export function seenText(el: Element) {
  const seen = (node: Node): string => {
    if (node instanceof HTMLElement && node.classList.contains('sr-only')) return ''
    if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? ''
    return [...node.childNodes].map(seen).join('')
  }
  return seen(el).replace(/\s+/g, ' ').trim()
}

/** Marks cut text that shows whole some other way, as a message with a button for the rest: no tooltip shows it. */
export const SHOWS_WHOLE = 'data-shows-whole'

/** A tooltip that shows text whole: as many lines as it takes, each read in the text's own direction, as a path's. */
export const WHOLE_TEXT_TIP = {
  content: 'h-auto max-w-[min(32rem,calc(100vw-2rem))] py-0.5',
  text: 'leading-5 whitespace-normal break-words text-start [unicode-bidi:plaintext]',
}

/**
 * Cut text in a control whose own tooltip says what it does: while the text is cut, the tooltip shows it whole
 * instead. Bind the tooltip's props through the function this gives, with its own and the text in full: it measures
 * the text as the mouse or the keyboard reaches the control, before the tooltip opens, by listeners Nuxt UI's tooltip
 * passes on to the control it's on. `font`: the text's font, which the whole of it shows in too, as `font-mono` for a
 * path.
 */
export function useWholeText(text: Readonly<Ref<HTMLElement | null>>, font = '') {
  const cut = ref(false)
  const measure = () => (cut.value = !!text.value && isCut(text.value))
  const ui = { ...WHOLE_TEXT_TIP, text: `${WHOLE_TEXT_TIP.text} ${font}`.trim() }
  return <Own extends object>(own: Own, whole: string) => ({
    ...(cut.value ? { text: whole, ui, disabled: false } : own),
    onPointerenter: measure,
    onFocus: measure,
  })
}
