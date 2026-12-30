// GitHub's rendering of Markdown on Zimam's page, as an issue's text, a comment's or a Markdown file's: cleaned alike,
// and a link in it to a pull request, an issue or two branches compared leads to its page in Zimam, as Zimam's own
// links do.
import { opensHere } from '@/components/keys'
import { direction } from '@/lib/clean'
import { parseLink } from '@/lib/refs'
import { i18n } from '@/locale'
import { placeLink, showPlace } from '@/stores/view'

function here(href: string) {
  const place = parseLink(href)
  return place && placeLink(place)
}

/** How it's cleaned, as it is at `link` on GitHub: a video that can't play here links there. */
export const textOptions = (link: string) => ({ video: { href: link, label: i18n.global.t('issue.video') }, here })

/** Opens the page in Zimam that a clicked link leads to, unless the click asked for a tab of its own. */
export function followHere(event: MouseEvent) {
  const link = (event.target as Element).closest<HTMLAnchorElement>('a[href]')
  const place = link && parseLink(link.href)
  if (place && opensHere(event)) showPlace(place)
}

/** Shows the cleaned text in `element`, which takes its direction: see direction. */
export function placeText(element: HTMLElement, fragment: DocumentFragment) {
  const dir = direction(fragment)
  if (dir) element.dir = dir
  else element.removeAttribute('dir')
  element.replaceChildren(fragment)
}
