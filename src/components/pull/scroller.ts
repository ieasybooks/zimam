// The diff's scroller, which the files view lends, and keeping a part of the diff where it is on screen.
import { nextTick, shallowRef } from 'vue'

/** The diff's scroller, while the files view is on screen. */
export const scroller = shallowRef<HTMLElement | null>(null)

/** Changes what the diff shows, with a part of it where it was on screen once the diff is drawn anew. */
export async function keepOnScreen(part: Element, change: () => void) {
  const was = part.getBoundingClientRect().top
  change()
  await nextTick()
  if (scroller.value && part.isConnected) scroller.value.scrollTop += part.getBoundingClientRect().top - was
}
