// What a changed file that isn't text shows in place of its diff: an image, or a video once asked for, read from
// GitHub by its blob. And the images a Markdown file shows from its repository.
import type { GitHub } from './github'
import { isImmutableOid, warmOf } from './warm'

// Images up to this size are kept in the warm cache across reloads; larger ones and videos stream directly.
const MAX_CACHED_IMAGE = 2 * 1024 * 1024

interface StoredMedia {
  bytes: Uint8Array
  type: string
}

// The image types every browser Zimam runs in draws, by extension. An SVG is text, and shows as text till asked.
const IMAGES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  svg: 'image/svg+xml',
}

// The video types browsers play, by extension. A QuickTime movie is the same kind of file as an MP4, and plays as one
// where its codecs do.
const VIDEOS: Record<string, string> = {
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/mp4',
  webm: 'video/webm',
  ogv: 'video/ogg',
}

/** The largest file GitHub's REST API gives a blob's bytes of. */
export const LARGEST_BLOB = 100 * 1024 * 1024

const extension = (path: string) => /\.([^./]+)$/.exec(path)?.[1].toLowerCase() ?? ''

/**
 * An image or a video to show: which it is, what tells it apart, as its blob's id, how to read its bytes, their size
 * if known, and its page on GitHub.
 */
export interface Picture {
  kind: 'image' | 'video'
  id: string
  read: () => Promise<Blob>
  bytes?: number
  link: string
}

/** The type of image a file is by its name, or null for one that isn't. */
export const imageType = (path: string): string | null => IMAGES[extension(path)] ?? null

/** Whether a file is an image or a video by its name, and its type: null for one that's neither. */
export function mediaOf(path: string): { kind: Picture['kind']; type: string } | null {
  const image = imageType(path)
  if (image) return { kind: 'image', type: image }
  const video = VIDEOS[extension(path)]
  return video ? { kind: 'video', type: video } : null
}

/**
 * A blob's bytes, as a file of `type`: GitHub gives them untyped, and a browser draws an SVG only when it's told it is
 * one. Immutable images up to 2 MB are kept warm across reloads; videos never are.
 */
export async function readBlob(gh: GitHub, repo: string, oid: string, type: string): Promise<Blob> {
  const warm = warmOf(gh)
  const cacheable = !!warm && type.startsWith('image/') && isImmutableOid(oid)
  const key = `media:${repo.toLowerCase()}:blob:${oid}:${type}`
  if (cacheable) {
    const cached = await warm.get<StoredMedia>('git', key)
    if (cached) return new Blob([cached.bytes as BlobPart], { type: cached.type })
  }
  const load = async () => {
    const gen = warm?.generation()
    const bytes = await gh.raw(`/repos/${repo}/git/blobs/${oid}`)
    const blob = new Blob([bytes], { type })
    if (cacheable && blob.size <= MAX_CACHED_IMAGE) {
      const data = new Uint8Array(await blob.arrayBuffer())
      void warm.set('git', key, { bytes: data, type } satisfies StoredMedia, data.byteLength + 64, gen)
    }
    return blob
  }
  return cacheable ? warm.dedupe(key, load) : load()
}

/**
 * A file's bytes at a commit, as a file of `type`, as an image a Markdown file shows from the repository. A commit or a
 * path that would read anything else, as through a `..`, is no file there.
 */
export async function readFileAt(gh: GitHub, repo: string, commit: string, path: string, type: string): Promise<Blob> {
  const parts = path.split('/')
  if (!/^[0-9a-f]{40,64}$/.test(commit) || parts.some((part) => !part || part === '.' || part === '..'))
    throw new Error('No such file in the repository')
  const warm = warmOf(gh)
  const cacheable = !!warm && type.startsWith('image/')
  const key = `media:${repo.toLowerCase()}:at:${commit}:${path}:${type}`
  if (cacheable) {
    const cached = await warm.get<StoredMedia>('git', key)
    if (cached) return new Blob([cached.bytes as BlobPart], { type: cached.type })
  }
  const load = async () => {
    const gen = warm?.generation()
    const bytes = await gh.raw(`/repos/${repo}/contents/${parts.map(encodeURIComponent).join('/')}?ref=${commit}`)
    const blob = new Blob([bytes], { type })
    if (cacheable && blob.size <= MAX_CACHED_IMAGE) {
      const data = new Uint8Array(await blob.arrayBuffer())
      void warm.set('git', key, { bytes: data, type } satisfies StoredMedia, data.byteLength + 64, gen)
    }
    return blob
  }
  return cacheable ? warm.dedupe(key, load) : load()
}

/** Where the page shows a file's bytes from, and how to let them go once it doesn't. */
export interface Shown {
  url: string
  release: () => void
}

/**
 * Where the page shows a file's bytes from: its memory. An SVG is a document that can hold scripts: opened in a tab of
 * its own from the page's memory, it would be one of Zimam's pages, which keep the reader's token. It shows from a data
 * address instead, whose document is of no site.
 */
export async function shownAt(blob: Blob): Promise<Shown> {
  if (blob.type !== IMAGES.svg) {
    const url = URL.createObjectURL(blob)
    return { url, release: () => URL.revokeObjectURL(url) }
  }
  const url = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.addEventListener('load', () => resolve(reader.result as string))
    reader.addEventListener('error', () => reject(reader.error ?? new Error('Unreadable')))
    reader.readAsDataURL(blob)
  })
  return { url, release: () => {} }
}
