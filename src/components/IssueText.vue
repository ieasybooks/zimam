<script setup lang="ts">
import { onMounted, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'

import { followHere, placeText, textOptions } from '@/components/issueText'
import { keepSideways } from '@/components/sideways'
import { addressOf, ADDRESSED, clean, videoLink } from '@/lib/clean'
import { signed, unsigned } from '@/lib/uploads'
import { postHtml } from '@/stores/data'

/**
 * The text of an issue or a comment, as GitHub renders it, cleaned. `link` is where it is on GitHub, and `id` its ID
 * there.
 */
const props = defineProps<{ html: string; link: string; id: string }>()
const { t } = useI18n()
const root = useTemplateRef<HTMLElement>('root')
const options = () => textOptions(props.link)

type Media = HTMLImageElement | HTMLVideoElement

// For each image and video, the link that failed while its post is read for a fresh one, and when it last took a fresh
// link from such a read: see renew.
const reading = new WeakMap<Media, string>()
const renewed = new WeakMap<Media, number>()

// GitHub signs its links to uploaded files anew in every answer. Read again with nothing new but those signatures, a
// post takes the fresh links in place, and nothing else changes, so what the reader did stays: a section opened, the
// focus, a selection. New text replaces what's shown, but an image or a video that has loaded stays: loading it again
// would make it flash, or start the video over. So does a video given a fresh link by a read of its own post (see
// renew), which may still be loading it to play on from where it was.
const loaded = (media: Element) =>
  media instanceof HTMLImageElement
    ? media.complete && media.naturalWidth > 0
    : media instanceof HTMLVideoElement && (media.readyState > 0 || renewed.has(media))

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

// The gist of the text shown, and its addresses, in order, as placed, from which post's answer. Each time the text
// takes links from a new answer, they're a generation newer.
let placed: string | null = null
let addressed: Element[] = []
let rendered: { id: string; html: string } | null = null
let generation = 0

function render() {
  const element = root.value
  if (!element) return
  const fragment = clean(props.html, options())
  // Another post in the same place starts afresh. Another answer for the post brings links of its own. The same answer
  // placed again, in another language or for another link, has links no newer than the text's: those renew gave it
  // stay.
  const another = rendered?.id !== props.id
  const answer = another || rendered?.html !== props.html
  rendered = { id: props.id, html: props.html }
  if (another) placed = null
  if (answer) generation++
  else keepRenewed(fragment)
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
      // Given its fresh link with the rest of its post, an image or a video waits for no read of its own.
      if (node instanceof HTMLImageElement || node instanceof HTMLVideoElement) settle(node)
    }
    return
  }
  placed = now

  const shown = new Map<string, Element[]>()
  for (const media of another ? [] : element.querySelectorAll('img, video')) {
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

  placeText(element, fragment)
  for (const [media, old] of kept) media.replaceWith(old)
  addressed = [...element.querySelectorAll(ADDRESSED)]
}

/** Gives the text's links that renew took from a newer answer to the same links in the fragment. */
function keepRenewed(fragment: DocumentFragment) {
  const old = new Set([...fragment.querySelectorAll(ADDRESSED)].map((each) => each.getAttribute(addressOf(each))))
  const newer = new Map<string, string>()
  for (const node of addressed) {
    const value = node.isConnected ? node.getAttribute(addressOf(node)) : null
    if (value && signed(value) && !old.has(value)) newer.set(unsigned(value), value)
  }
  for (const each of fragment.querySelectorAll(ADDRESSED)) {
    const name = addressOf(each)
    const value = newer.get(unsigned(each.getAttribute(name) ?? ''))
    if (value) each.setAttribute(name, value)
  }
}

onMounted(render)
watch([() => props.html, () => props.link, () => props.id, () => t('issue.video')], render)

// An image's or a video's signed link stops working in a while: see uploads.ts. That shows where the text was placed
// from an answer read a while before, as a folded or resolved comment opened later, or a video watched later. A fresh
// read of its post won't help a link GitHub doesn't sign, or a link such a read gave it that failed within a minute.
const AGAIN = 60_000

// One read of the post serves the images and videos that fail while it runs or within a minute of it, as a post's
// screenshots expire together: those whose links it was asked for. A link the text took from a newer answer since may
// be newer than what that read answers, and fails on its own; a read that failed is asked again.
let post: { generation: number; at: number; answer: Promise<string | null> } | null = null
function readPost() {
  if (post?.generation === generation && Date.now() - post.at < AGAIN) return post.answer
  const read = { generation, at: Date.now(), answer: postHtml(props.id).catch(() => null) }
  post = read
  void read.answer.then((html) => {
    if (html === null && post === read) post = null
  })
  return read.answer
}

async function renew(event: Event) {
  const media = event.target
  if (!(media instanceof HTMLImageElement || media instanceof HTMLVideoElement) || !media.isConnected) return
  const src = media.getAttribute('src') ?? ''
  if (reading.get(media) === src) return
  const last = renewed.get(media)
  if (!signed(src) || (last !== undefined && Date.now() - last < AGAIN)) return giveUp(media)
  const resume = media instanceof HTMLVideoElement ? playOn(media) : null
  reading.set(media, src)
  // style.css hides it meanwhile, rather than show a broken image.
  if (media instanceof HTMLImageElement) media.toggleAttribute('data-renewing', true)
  const html = await readPost()
  // Shown again, unless it failed since with a newer link, which is read for in turn.
  if (reading.get(media) === src) settle(media)
  // Gone from the page meanwhile, closed or read anew, or given a fresh link with the rest of its post: that stands.
  if (!media.isConnected || media.getAttribute('src') !== src) return
  const fresh =
    html &&
    [...clean(html, options()).querySelectorAll(media.localName)]
      .map((each) => each.getAttribute('src')!)
      .find((each) => unsigned(each) === unsigned(src))
  if (!fresh) return giveUp(media)
  renewed.set(media, Date.now())
  // An uploaded image is a link to itself in full, signed alike.
  const around = media.closest('a')
  if (around && unsigned(around.getAttribute('href') ?? '') === unsigned(src)) around.setAttribute('href', fresh)
  media.setAttribute('src', fresh)
  resume?.()
}
// Waits for no read of its post: shown again, should it be an image style.css hid.
function settle(media: Media) {
  reading.delete(media)
  media.removeAttribute('data-renewing')
}
// An image stays as the browser shows one it can't load: its description in its place.
function giveUp(media: Media) {
  if (media instanceof HTMLVideoElement) media.replaceWith(videoLink(document, options().video))
}
// Where a video was, and whether it played, to go on from there with its fresh link: a browser can pause a video that
// failed. A play the browser refuses leaves it paused, for the reader to press.
function playOn(video: HTMLVideoElement) {
  const { currentTime, paused } = video
  return () => {
    video.currentTime = currentTime
    if (!paused) video.play().catch(() => {})
  }
}
</script>

<template>
  <div ref="root" class="issue-text" @click="followHere" @wheel="keepSideways" @error.capture="renew" />
</template>
