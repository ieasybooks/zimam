// Moving about the diff: the file it's on, and showing a file, a thread's line or a move's other end when the tree, the
// conversation, a move's label or the keys ask. The files view lends its scroller and brings files into view; each file
// on screen opens its threads.
import { computed, nextTick, ref, shallowRef, watch } from 'vue'

import { foldDiff } from '@/components/pull/folds'
import { sheetOpen } from '@/components/pull/parts'
import { scroller } from '@/components/pull/scroller'
import type { MoveEnd } from '@/lib/moves'
import type { ReviewThread } from '@/lib/pull'
import {
  commitTick,
  fileMode,
  revealFile,
  shownFiles,
  showThreadsFile,
  toggleViewed,
  type PullFile,
} from '@/stores/pull'
import { openSubjectKey } from '@/stores/view'

/** A file's element in the diff's scroller, from FileDiff's mark. */
export const fileElement = (path: string) =>
  scroller.value?.querySelector<HTMLElement>(`[data-path="${CSS.escape(path)}"]`)

/**
 * The file one at a time shows: one picked before the files are shown, as a thread's from the conversation, once
 * they are, or else the first.
 */
export const currentFile = ref<string | null>(null)
watch(shownFiles, (list) => {
  if (list.length && !list.some((file) => file.path === currentFile.value)) currentFile.value = list[0].path
})
watch(openSubjectKey, () => (currentFile.value = null))
/** In one scroll, the file at the top of the diff. */
export const inView = ref<string | null>(null)
/** The file the diff is on, for the tree and the keys. */
export const activeFile = computed(() => (fileMode.value === 'one' ? currentFile.value : inView.value))

let bring: ((path: string) => void) | null = null
/** How the files view brings a file into view, while it's on screen. */
export function onBring(handler: typeof bring) {
  bring = handler
}

/** Gives the screen to the diff, after something in it was picked: a sheet over it closes. */
export function toDiff() {
  sheetOpen.value = false
}

/** Shows a file in the diff. */
export async function showFile(path: string) {
  toDiff()
  revealFile(path)
  asked.value = null
  currentFile.value = path
  await nextTick()
  bring?.(path)
}

/**
 * Notes where the file being read is, before what the diff shows changes, and gives back what shows it there again
 * once the diff is drawn anew: the line read stays in place as the files above it grow or shrink. The file comes to
 * the top if it folds out of sight, and the diff starts at the top once the file isn't shown at all.
 */
export function notePlace() {
  // The file on screen: one at a time can pick the next before it's drawn, as when the one shown leaves the list.
  const shown =
    fileMode.value === 'one' ? scroller.value?.querySelector<HTMLElement>('[data-path]')?.dataset.path : null
  const reading = scroller.value?.scrollTop ? (shown ?? activeFile.value) : null
  const was = reading ? fileElement(reading)?.getBoundingClientRect().top : undefined
  return async () => {
    await nextTick()
    const box = scroller.value
    if (!box || !reading || was === undefined) return
    const now = fileElement(reading)?.getBoundingClientRect()
    if (!now) box.scrollTop = 0
    else if (was + now.height <= box.getBoundingClientRect().top) bring?.(reading)
    else box.scrollTop += now.top - was
  }
}

/** Changes what the diff shows, and gives it the screen, with the file being read where it was. */
export async function keepPlace(change: () => void) {
  await holdPlace(() => {
    change()
    toDiff()
  })
}

/** Changes what the diff shows, with the file being read where it was, and leaves the screen as it is. */
async function holdPlace(change: () => void) {
  const back = notePlace()
  change()
  await back()
}

/**
 * Ticks files viewed, or unticks them, from the diff, the files tree or the areas beside it, which stay on screen. A
 * viewed file's diff folds, and the file being read stays where it was. When that's the file that folds, as when it's
 * ticked from its header stuck at the top, it comes to the top, folded, with the next file right under it: left alone,
 * the files after it would move up past the screen.
 */
export const tickInPlace = (files: PullFile[]) => holdPlace(() => toggleViewed(files))
/**
 * Ticks a commit's files viewed from the commits list, or unticks them, with the file being read where it was. False
 * when GitHub couldn't give what the tick needs, so nothing changed.
 */
export const tickCommitInPlace = (oid: string) => commitTick(oid, holdPlace)
/** Folds a file's diff by hand, or opens it, with the file being read where it was, as ticking it does. */
export const foldInPlace = (file: PullFile, folded: boolean) => holdPlace(() => foldDiff(file, folded))

/**
 * Lines asked for, until their file, once on screen, shows them: a thread's, from the conversation, or a move's other
 * end, from the label on the end the reader is at.
 */
export const asked = shallowRef<ReviewThread | MoveEnd | null>(null)
watch(openSubjectKey, () => (asked.value = null))

/** Shows a thread's line in the diff. */
export function showThread(thread: ReviewThread) {
  showThreadsFile(thread)
  ask(thread)
}

/** Shows a move's other end in the diff. */
export function showEnd(end: MoveEnd) {
  revealFile(end.path)
  ask(end)
}

function ask(place: ReviewThread | MoveEnd) {
  toDiff()
  currentFile.value = place.path
  asked.value = place
}

// Where reveal() last left the diff, until the reader scrolls it: the header tells the reader's scrolling by it.
let revealedAt: number | null = null
/** Brings part of the diff into view on the diff's own account: a file, a change, or lines asked for. */
export function reveal(element: Element, block: ScrollLogicalPosition) {
  letGo?.()
  // Lines off screen aren't laid out (content-visibility), and Safari scrolls to where it guessed they'd be, and stops
  // what they animate: they're laid out while they're held in view.
  let lazy = element.parentElement
  while (lazy && getComputedStyle(lazy).contentVisibility !== 'auto') lazy = lazy.parentElement
  lazy?.style.setProperty('content-visibility', 'visible')
  element.scrollIntoView({ block })
  revealedAt = scroller.value?.scrollTop ?? null
  hold(element, block, () => lazy?.style.removeProperty('content-visibility'))
}

// What reveal() brought into view stays there while the files around it grow, till the reader scrolls or does anything
// else: files are drawn once near the screen, and Safari doesn't keep what's on it in place as they grow.
let letGo: (() => void) | null = null
watch(scroller, () => letGo?.())
function hold(element: Element, block: ScrollLogicalPosition, done: () => void) {
  const box = scroller.value
  if (!box) return done()
  // Scrolled the frame after a file grew: scrolling while sizes are told would size them again in the same frame.
  const observer = new ResizeObserver(() =>
    requestAnimationFrame(() => {
      if (letGo !== stop) return
      if (!element.isConnected || !scrolledBySelf()) return stop()
      element.scrollIntoView({ block })
      revealedAt = box.scrollTop
    }),
  )
  const input = new AbortController()
  const stop = () => {
    observer.disconnect()
    input.abort()
    done()
    if (letGo === stop) letGo = null
  }
  letGo = stop
  for (const child of box.children) observer.observe(child)
  for (const type of ['pointerdown', 'keydown', 'wheel', 'touchstart'])
    addEventListener(type, stop, { capture: true, passive: true, signal: input.signal })
}

/** Whether the diff is still where reveal() last put it, and the reader hasn't scrolled it since. */
export function scrolledBySelf() {
  const self = revealedAt !== null && scroller.value?.scrollTop === revealedAt
  if (!self) revealedAt = null
  return self
}
