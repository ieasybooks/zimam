<script setup lang="ts">
import { onMounted, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'

import { keepSideways } from '@/components/sideways'
import { addressOf, ADDRESSED, clean, direction, videoLink } from '@/lib/clean'
import { signed, unsigned } from '@/lib/uploads'
import { postHtml } from '@/stores/data'

/**
 * The text of an issue or a comment, as GitHub renders it, cleaned. `link` is where it is on GitHub, and `id` its ID
 * there.
 */
const props = defineProps<{ html: string; link: string; id: string }>()
const { t } = useI18n()
const root = useTemplateRef<HTMLElement>('root')
const watchOn = () => ({ href: props.link, label: t('issue.video') })

// GitHub signs its links to uploaded files anew in every answer. Read again with nothing new but those signatures, a
// post takes the fresh links in place, and nothing else changes, so what the reader did stays: a section opened, the
// focus, a selection. New text replaces what's shown, but an image or a video that has loaded stays: loading it again
// would make it flash, or start the video over.
const loaded = (media: Element) =>
  media instanceof HTMLImageElement
    ? media.complete && media.naturalWidth > 0
    : media instanceof HTMLVideoElement && media.readyState > 0

const sameness = (media: Element) =>
  JSON.stringify([...media.attributes].map(({ name, value }) => [name, name === 'src' ? unsigned(value) : value]))

/** The text as it would show, but for the signatures of its links. */
function gist(fragment: DocumentFragment): string {
  const box = fragment.ownerDocument.createElement('div')
  box.append(fragment.cloneNode(true))
  for (const element of box.querySelectorAll(ADDRESSED)) {
    const name = addressOf(element)
    const value = element.getAttribute(name)
    if (value !== null) element.setAttribute(name, unsigned(value))
  }
  return box.innerHTML
}

// The gist of the text shown, and its addresses, in order, as placed.
let placed: string | null = null
let addressed: Element[] = []

function render() {
  const element = root.value
  if (!element) return
  const fragment = clean(props.html, { video: watchOn() })
  const now = gist(fragment)
  if (now === placed) {
    const fresh = fragment.querySelectorAll(ADDRESSED)
    for (const [index, node] of addressed.entries()) {
      // A video that gave way to a link to GitHub is gone.
      if (!node.isConnected) continue
      const name = addressOf(node)
      const value = fresh.item(index)?.getAttribute(name)
      if (!value || node.getAttribute(name) === value || loaded(node)) continue
      node.setAttribute(name, value)
    }
    return
  }
  placed = now

  const shown = new Map<string, Element[]>()
  for (const media of element.querySelectorAll('img, video')) {
    if (!loaded(media)) continue
    const key = sameness(media)
    shown.set(key, [...(shown.get(key) ?? []), media])
  }
  const kept: [Element, Element][] = []
  for (const media of fragment.querySelectorAll('img, video')) {
    const old = shown.get(sameness(media))?.shift()
    if (!old) continue
    // Without its link, the new one loads nothing before the old one takes its place.
    media.removeAttribute('src')
    kept.push([media, old])
  }

  const dir = direction(fragment)
  if (dir) element.dir = dir
  else element.removeAttribute('dir')
  element.replaceChildren(fragment)
  for (const [media, old] of kept) media.replaceWith(old)
  addressed = [...element.querySelectorAll(ADDRESSED)]
}

onMounted(render)
watch([() => props.html, () => props.link, () => t('issue.video')], render)

// A video's signed link stops working in a while: see uploads.ts. A fresh read of its post won't help a link GitHub
// doesn't sign, or a fresh link that failed within a minute.
const AGAIN = 60_000
// When each video last took a fresh link, or null while its post is read.
const renewed = new WeakMap<HTMLVideoElement, number | null>()
async function renew(event: Event) {
  const video = event.target
  if (!(video instanceof HTMLVideoElement) || !video.isConnected) return
  const last = renewed.get(video)
  if (last === null) return
  const src = video.getAttribute('src') ?? ''
  if (!signed(src) || (last !== undefined && Date.now() - last < AGAIN)) return giveWay(video)
  // Where it was, and whether it played: a browser can pause a video that failed.
  const { currentTime, paused } = video
  renewed.set(video, null)
  const html = await postHtml(props.id).catch(() => null)
  // Gone from the page meanwhile, closed or read anew, it stays as it is.
  if (!video.isConnected) return
  const fresh =
    html &&
    [...clean(html, { video: watchOn() }).querySelectorAll('video')]
      .map((each) => each.getAttribute('src')!)
      .find((each) => unsigned(each) === unsigned(src))
  if (!fresh) return giveWay(video)
  renewed.set(video, Date.now())
  video.src = fresh
  video.currentTime = currentTime
  // A play the browser refuses leaves it paused, for the reader to press.
  if (!paused) video.play().catch(() => {})
}
const giveWay = (video: HTMLVideoElement) => video.replaceWith(videoLink(document, watchOn()))
</script>

<template>
  <div ref="root" class="issue-text" @wheel="keepSideways" @error.capture="renew" />
</template>
