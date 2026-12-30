import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import MediaDiff from '@/components/pull/MediaDiff.vue'
import type { Picture } from '@/lib/media'
import { i18n } from '@/locale'

// Nuxt UI's button needs its Vite plugin: a plain one stands in, saying its label.
vi.mock('@nuxt/ui/components/Button.vue', async () => {
  const vue = await import('vue')
  return {
    default: vue.defineComponent({
      props: { label: String, loading: Boolean },
      setup:
        (props, { attrs }) =>
        () =>
          vue.h('button', { ...attrs, disabled: props.loading }, props.label),
    }),
  }
})

// jsdom keeps no bytes behind an address: each blob gets one of its own, and what's let go is noted.
let made = 0
const released: string[] = []
URL.createObjectURL = () => `blob:${++made}`
URL.revokeObjectURL = (url: string) => void released.push(url)

/** A side's page on GitHub, by its blob. */
const page = (id: string) => `https://github.com/acme/web/blob/${id}`
/** An image of `bytes` bytes, read as soon as asked, or held until let go. */
function picture(id: string, bytes = 3, gate?: Promise<void>, type = 'image/png'): Picture {
  return {
    kind: 'image',
    id,
    link: page(id),
    read: async () => {
      await gate
      return new Blob(['x'.repeat(bytes)], { type })
    },
  }
}
/** A read held until let go. */
function held() {
  const gate: { open?: () => void } = {}
  const promise = new Promise<void>((resolve) => (gate.open = resolve))
  return { promise, open: () => gate.open?.() }
}
const failing = (id: string, kind: Picture['kind'] = 'image'): Picture => ({
  kind,
  id,
  link: page(id),
  read: () => Promise.reject(new Error('network')),
})

/** The browser draws an image, `width` by `height`. */
async function draw(image: ReturnType<ReturnType<typeof mount>['find']>, width: number, height: number) {
  Object.defineProperty(image.element, 'naturalWidth', { value: width, configurable: true })
  Object.defineProperty(image.element, 'naturalHeight', { value: height, configurable: true })
  await image.trigger('load')
}

const show = (old: Picture | null, next: Picture | null) =>
  mount(MediaDiff, {
    props: { old, new: next, name: 'logo.png' },
    global: { plugins: [i18n] },
  })

enableAutoUnmount(afterEach)
beforeEach(() => {
  made = 0
  released.length = 0
})

describe('a changed image', () => {
  it('shows the old one beside the new one, each with its sides’ word, its size in pixels and its bytes', async () => {
    const diff = show(picture('a', 3), picture('b', 2048))
    await flushPromises()
    const images = diff.findAll('img')
    expect(images.map((each) => [each.attributes('src'), each.attributes('alt')])).toEqual([
      ['blob:1', 'logo.png, Before'],
      ['blob:2', 'logo.png, After'],
    ])
    await draw(images[0], 180, 180)
    await draw(images[1], 1200, 630)
    expect(diff.findAll('figcaption').map((each) => each.findAll('span').map((part) => part.text()))).toEqual([
      ['Before', '180 × 180 px', '3 B'],
      ['After', '1,200 × 630 px', '2 KB'],
    ])
    expect(diff.findAll('.image-frame').map((each) => each.classes())).toEqual([
      ['image-frame', 'media-del'],
      ['image-frame', 'media-add'],
    ])
  })

  it('shows an added or removed image alone, in its side’s color, and one renamed with the same bytes once', async () => {
    const added = show(null, picture('b'))
    const removed = show(picture('a'), null)
    const renamed = show(picture('a'), picture('a'))
    await flushPromises()
    expect(added.findAll('.image-frame').map((each) => each.classes())).toEqual([['image-frame', 'media-add']])
    expect(removed.findAll('.image-frame').map((each) => each.classes())).toEqual([['image-frame', 'media-del']])
    expect(renamed.findAll('.image-frame').map((each) => each.classes())).toEqual([['image-frame']])
    for (const diff of [added, removed, renamed]) {
      expect(diff.find('img').attributes('alt')).toBe('logo.png')
      expect(diff.text()).not.toMatch(/Before|After/)
    }
  })

  it('says so when GitHub can’t give an image, or the browser can’t draw it, and keeps no bytes it can’t show', async () => {
    const diff = show(failing('a'), picture('b'))
    await flushPromises()
    expect(diff.text()).toContain("GitHub couldn't give this image.")
    await diff.find('img').trigger('error')
    expect(diff.text()).toContain("This image can't be shown here.")
    expect(diff.find('img').exists()).toBe(false)
    expect(released).toEqual(['blob:1'])
    expect(diff.findAll('figcaption')[1].text()).toContain('3 B')
  })

  it('shows an SVG from a data address, which no page of Zimam’s is, rather than from the page’s memory', async () => {
    const diff = show(null, picture('b', 3, undefined, 'image/svg+xml'))
    await vi.waitFor(() => expect(diff.find('img').exists()).toBe(true))
    expect(diff.find('img').attributes('src')).toBe(`data:image/svg+xml;base64,${btoa('xxx')}`)
    expect(made).toBe(0)
  })

  it('draws an image at its own width, an SVG with none at one of its own, and says no pixels for an SVG', async () => {
    const diff = show(picture('a', 3), picture('b', 3, undefined, 'image/svg+xml'))
    await vi.waitFor(() => expect(diff.findAll('img')).toHaveLength(2))
    const [png, svg] = diff.findAll('img')
    await draw(png, 640, 480)
    await draw(svg, 0, 0)
    expect([png.attributes('width'), svg.attributes('width')]).toEqual(['640', '192'])
    await draw(svg, 150, 150)
    expect(svg.attributes('width')).toBe('150')
    expect(diff.findAll('figcaption').map((each) => each.findAll('span').map((part) => part.text()))).toEqual([
      ['Before', '640 × 480 px', '3 B'],
      ['After', '3 B'],
    ])
  })

  it('sends an image too big for GitHub to give to GitHub, without asking for it', async () => {
    const read = vi.fn(() => Promise.reject(new Error('too big')))
    const diff = show(null, { kind: 'image', id: 'b', link: page('b'), bytes: 101 * 1024 * 1024, read })
    await flushPromises()
    expect(read).not.toHaveBeenCalled()
    expect(diff.text()).toContain('Too big to show here.')
    expect(diff.find('a').attributes('href')).toBe(page('b'))
    expect(diff.find('figcaption').text()).toBe('101 MB')
  })

  it('lets go of an image’s bytes once another shows in its place, or it’s gone', async () => {
    const diff = show(picture('a'), picture('b'))
    await flushPromises()
    await diff.setProps({ new: picture('c') })
    await flushPromises()
    expect(released).toEqual(['blob:2'])
    expect(diff.findAll('img').map((each) => each.attributes('src'))).toEqual(['blob:1', 'blob:3'])
    diff.unmount()
    expect(released).toEqual(['blob:2', 'blob:1', 'blob:3'])
  })

  it('shows nothing of an image that came after another took its place', async () => {
    const gate = held()
    const slow = picture('b', 3, gate.promise)
    const diff = show(picture('a'), slow)
    await flushPromises()
    await diff.setProps({ new: picture('c') })
    await flushPromises()
    gate.open()
    await flushPromises()
    expect(diff.findAll('img').map((each) => each.attributes('src'))).toEqual(['blob:1', 'blob:2'])
    expect(made).toBe(2)
  })
})

const showVideo = (old: Picture | null, next: Picture | null) =>
  mount(MediaDiff, {
    props: { old, new: next, name: 'demo.mp4' },
    global: { plugins: [i18n] },
  })
/** A video of `bytes` bytes, as GitHub says before it's read, counting how many times it's read. */
function clip(id: string, bytes: number) {
  const reads = { count: 0 }
  const video: Picture = {
    kind: 'video',
    id,
    link: page(id),
    bytes,
    read: async () => {
      reads.count++
      return new Blob(['x'.repeat(Math.min(bytes, 10))], { type: 'video/mp4' })
    },
  }
  return { picture: video, reads }
}

describe('a changed video', () => {
  it('reads nothing till asked, then plays here, with its size in pixels and its bytes', async () => {
    const old = clip('a', 3 * 1024 * 1024)
    const next = clip('b', 12.4 * 1024 * 1024)
    const diff = showVideo(old.picture, next.picture)
    await flushPromises()
    expect(diff.findAll('button').map((each) => each.text())).toEqual(['Load the video', 'Load the video'])
    expect(diff.findAll('figcaption').map((each) => each.findAll('span').map((part) => part.text()))).toEqual([
      ['Before', '3 MB'],
      ['After', '12.4 MB'],
    ])
    expect([old.reads.count, next.reads.count, diff.find('video').exists()]).toEqual([0, 0, false])
    await diff.findAll('button')[1].trigger('click')
    await flushPromises()
    expect([old.reads.count, next.reads.count]).toEqual([0, 1])
    const video = diff.find('video')
    expect([video.attributes('src'), video.attributes('aria-label')]).toEqual(['blob:1', 'demo.mp4, After'])
    Object.defineProperty(video.element, 'videoWidth', { value: 1280 })
    Object.defineProperty(video.element, 'videoHeight', { value: 720 })
    await video.trigger('loadedmetadata')
    expect(
      diff
        .findAll('figcaption')[1]
        .findAll('span')
        .map((part) => part.text()),
    ).toEqual(['After', '1,280 × 720 px', '10 B'])
  })

  it('sends a version too big for GitHub to give here to its own page on GitHub', async () => {
    const diff = showVideo(clip('a', 101 * 1024 * 1024).picture, clip('b', 10).picture)
    await flushPromises()
    expect(diff.findAll('button')).toHaveLength(1)
    expect(diff.text()).toContain('Too big to play here.')
    expect(diff.find('a').attributes('href')).toBe(page('a'))
  })

  it('says so when GitHub can’t give a video, or the browser can’t play it', async () => {
    const diff = showVideo(failing('a', 'video'), clip('b', 10).picture)
    for (const button of diff.findAll('button')) await button.trigger('click')
    await flushPromises()
    expect(diff.text()).toContain("GitHub couldn't give this video.")
    await diff.find('video').trigger('error')
    expect(diff.text()).toContain("This video can't be played here.")
    expect(released).toEqual(['blob:1'])
  })

  it('asks again for another video in its place, and lets go of the bytes of one gone', async () => {
    const diff = showVideo(null, clip('a', 10).picture)
    await diff.find('button').trigger('click')
    await flushPromises()
    await diff.setProps({ new: clip('b', 20).picture })
    await flushPromises()
    expect(released).toEqual(['blob:1'])
    expect(diff.find('video').exists()).toBe(false)
    expect(diff.find('button').text()).toBe('Load the video')
    await diff.find('button').trigger('click')
    await flushPromises()
    diff.unmount()
    expect(released).toEqual(['blob:1', 'blob:2'])
  })
})
