import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The post as GitHub renders it when it's read again.
const { postHtml } = vi.hoisted(() => ({ postHtml: vi.fn<(id: string) => Promise<string | null>>() }))
vi.mock('@/stores/data', async (original) => ({ ...(await original<object>()), postHtml }))

const { default: IssueText } = await import('@/components/IssueText.vue')
const { i18n } = await import('@/locale')
const { settings } = await import('@/stores/settings')

const LINK = 'https://github.com/acme/web/issues/12'
const SHOT = 'https://private-user-images.githubusercontent.com/1/2-abc.png'
// How GitHub renders an uploaded screenshot: the image in a link to itself, both signed.
const screenshot = (jwt: string, alt = 'A screenshot') =>
  `<p>See:</p><p><a target="_blank" rel="noopener noreferrer" href="${SHOT}?jwt=${jwt}"><img src="${SHOT}?jwt=${jwt}" alt="${alt}"></a></p>`

// A post with a section the reader can open, the screenshot in it.
const section = (jwt: string) => `<p>Seen in Safari</p><details><summary>Safari</summary>${screenshot(jwt)}</details>`

// Two screenshots, each its own file.
const two = (jwt: string) => screenshot(jwt) + screenshot(jwt).replaceAll('2-abc', '3-def')

let wrapper: VueWrapper | null = null
const show = (html: string, id = 'IC_1', link = LINK) => {
  wrapper = mount(IssueText, {
    props: { html, link, id },
    global: { plugins: [i18n] },
    attachTo: document.body,
  })
  return wrapper
}

// jsdom loads no images. Here they all have, unless a test says otherwise.
let loads = true
beforeEach(() => {
  loads = true
  vi.spyOn(HTMLImageElement.prototype, 'complete', 'get').mockReturnValue(true)
  vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockImplementation(() => (loads ? 640 : 0))
})
afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  vi.restoreAllMocks()
})

describe('text read again', () => {
  it("takes a screenshot's freshly signed link, and keeps the image that loaded", async () => {
    const text = show(screenshot('expired'))
    const image = text.find('img').element
    await text.setProps({ html: screenshot('fresh') })
    expect(text.find('a').attributes('href')).toBe(`${SHOT}?jwt=fresh`)
    expect(text.find('img').element).toBe(image)
    expect(text.findAll('img')).toHaveLength(1)
  })

  it('renews only the links when nothing else changed, so what the reader did stays', async () => {
    const text = show(section('expired'))
    const details = text.find('details').element as HTMLDetailsElement
    details.open = true
    const link = text.find('a').element as HTMLAnchorElement
    link.focus()
    const words = text.find('p').element
    document.getSelection()!.selectAllChildren(words)
    const image = text.find('img').element
    expect(document.activeElement).toBe(link)
    for (const jwt of ['fresh', 'fresher']) {
      await text.setProps({ html: section(jwt) })
      expect(text.find('a').attributes('href')).toBe(`${SHOT}?jwt=${jwt}`)
      expect(text.find('img').element).toBe(image)
      // Loaded, it isn't loaded again.
      expect(text.find('img').attributes('src')).toBe(`${SHOT}?jwt=expired`)
      expect(text.find('details').element).toBe(details)
      expect(details.open).toBe(true)
      expect(document.activeElement).toBe(link)
      expect(document.getSelection()!.toString()).toBe('Seen in Safari')
    }
  })

  it('gives each link its own fresh address', async () => {
    const text = show(two('old'))
    await text.setProps({ html: two('new') })
    expect(text.findAll('a').map((a) => a.attributes('href'))).toEqual([
      `${SHOT}?jwt=new`,
      `${SHOT.replace('2-abc', '3-def')}?jwt=new`,
    ])
  })

  it("gives an image that didn't load its fresh link", async () => {
    loads = false
    const text = show(screenshot('expired'))
    const image = text.find('img').element
    await text.setProps({ html: screenshot('fresh') })
    expect(text.find('img').element).toBe(image)
    expect(text.find('img').attributes('src')).toBe(`${SHOT}?jwt=fresh`)
    await text.setProps({ html: `<p>Edited</p>${screenshot('fresher')}` })
    expect(text.find('img').attributes('src')).toBe(`${SHOT}?jwt=fresher`)
  })

  it('keeps the images that loaded when the text around them changed', async () => {
    const text = show(`<p>before</p>${screenshot('expired')}`)
    const image = text.find('img').element
    await text.setProps({ html: `<p>after</p>${screenshot('fresh')}` })
    expect(text.find('p').text()).toBe('after')
    expect(text.find('a').attributes('href')).toBe(`${SHOT}?jwt=fresh`)
    expect(text.find('img').element).toBe(image)
    // Then read again with only new signatures: the new text stays as placed.
    const words = text.find('p').element
    await text.setProps({ html: `<p>after</p>${screenshot('fresher')}` })
    expect(text.find('p').element).toBe(words)
    expect(text.find('a').attributes('href')).toBe(`${SHOT}?jwt=fresher`)
    expect(text.find('img').element).toBe(image)
  })

  it('places an image anew when anything but its signature changed', async () => {
    const text = show(screenshot('expired'))
    await text.setProps({ html: screenshot('fresh', 'The new screenshot') })
    expect(text.find('img').attributes('alt')).toBe('The new screenshot')
    expect(text.find('img').attributes('src')).toBe(`${SHOT}?jwt=fresh`)
  })

  it('keeps each of two copies of an image once', async () => {
    const text = show(screenshot('old') + screenshot('old'))
    const images = text.findAll('img').map((image) => image.element)
    await text.setProps({ html: screenshot('new') + screenshot('new') })
    expect(text.findAll('img').map((image) => image.element)).toEqual(images)
    expect(text.findAll('a').map((a) => a.attributes('href'))).toEqual([`${SHOT}?jwt=new`, `${SHOT}?jwt=new`])
    await text.setProps({ html: `<p>Edited</p>${screenshot('newer')}${screenshot('newer')}` })
    expect(text.findAll('img').map((image) => image.element)).toEqual(images)
    expect(text.findAll('a').map((a) => a.attributes('href'))).toEqual([`${SHOT}?jwt=newer`, `${SHOT}?jwt=newer`])
  })

  it('takes a new jwt in an address elsewhere for an edit', async () => {
    const OTHER = 'https://camo.githubusercontent.com/abc'
    const picture = (jwt: string) => `<p><img src="${OTHER}?jwt=${jwt}" alt="A picture"></p>`
    const text = show(picture('old'))
    const image = text.find('img').element
    await text.setProps({ html: picture('new') })
    expect(text.find('img').attributes('src')).toBe(`${OTHER}?jwt=new`)
    expect(text.find('img').element).not.toBe(image)
  })

  it('shows text that changed only in a jwt=', async () => {
    const text = show('<p><code>https://example.com/?jwt=old</code></p>')
    await text.setProps({ html: '<p><code>https://example.com/?jwt=new</code></p>' })
    expect(text.text()).toBe('https://example.com/?jwt=new')
  })

  it('shows text that changed', async () => {
    const text = show('<p>before</p>')
    await text.setProps({ html: '<p>after</p>' })
    expect(text.text()).toBe('after')
  })
})

// How GitHub renders an uploaded video, signed.
const CLIP = 'https://private-user-images.githubusercontent.com/1/4-clip.mp4'
const OTHER_CLIP = CLIP.replace('4-clip', '5-take')
const clip = (jwt: string, at = CLIP) =>
  `<details open><summary><span>clip.mp4</span></summary><video src="${at}?jwt=${jwt}" controls muted></video></details>`

// What the video was asked to play.
let play = vi.fn(() => Promise.resolve())

/**
 * The video shown, where it is in it, whether it plays, and how much of it the browser has. As in a browser, a new
 * link starts it over.
 */
function playing(text: VueWrapper, { at = 0, paused = false, ready = 0, which = 0 } = {}) {
  const video = text.findAll('video')[which].element as HTMLVideoElement
  let time = at
  const own = { configurable: true }
  Object.defineProperty(video, 'currentTime', {
    ...own,
    get: () => time,
    set: (value: number) => {
      time = value
    },
  })
  const setAttribute = video.setAttribute.bind(video)
  video.setAttribute = (name: string, value: string) => {
    if (name === 'src') time = 0
    setAttribute(name, value)
  }
  Object.defineProperty(video, 'src', {
    ...own,
    get: () => video.getAttribute('src'),
    set: (value: string) => {
      video.setAttribute('src', value)
    },
  })
  Object.defineProperty(video, 'paused', { ...own, get: () => paused })
  Object.defineProperty(video, 'readyState', { ...own, get: () => ready })
  play = vi.fn(() => Promise.resolve())
  video.play = play
  return video
}

const fail = async (media: Element) => {
  media.dispatchEvent(new Event('error'))
  await flushPromises()
}

// A read of the post that answers when the test says.
function hold() {
  const reading: { answer?: (html: string | null) => void } = {}
  postHtml.mockReturnValueOnce(new Promise((resolve) => (reading.answer = resolve)))
  return (html: string | null) => reading.answer!(html)
}

describe('a video', () => {
  let clock = 0
  beforeEach(() => {
    postHtml.mockReset()
    clock = Date.parse('2026-12-08T12:00:00Z')
    vi.spyOn(Date, 'now').mockImplementation(() => clock)
  })

  it('that fails is given a fresh link from its post read again, and plays on from where it was', async () => {
    postHtml.mockResolvedValue(`<p>Edited since</p>${clip('fresh')}`)
    const text = show(clip('expired'))
    const video = playing(text, { at: 42 })
    video.dispatchEvent(new Event('error'))
    // As Chrome does, once it failed.
    Object.defineProperty(video, 'paused', { get: () => true })
    await flushPromises()
    expect(postHtml).toHaveBeenCalledWith('IC_1')
    expect(video.getAttribute('src')).toBe(`${CLIP}?jwt=fresh`)
    expect(video.currentTime).toBe(42)
    expect(play).toHaveBeenCalledOnce()
    expect(text.find('video').element).toBe(video)
  })

  it('stays paused when it was paused', async () => {
    postHtml.mockResolvedValue(clip('fresh'))
    const text = show(clip('expired'))
    const video = playing(text, { at: 7, paused: true })
    await fail(video)
    expect(video.getAttribute('src')).toBe(`${CLIP}?jwt=fresh`)
    expect(play).not.toHaveBeenCalled()
  })

  it('takes its own fresh link, of the post’s videos', async () => {
    postHtml.mockResolvedValue(clip('fresh') + clip('fresh', OTHER_CLIP))
    const text = show(clip('expired') + clip('expired', OTHER_CLIP))
    const second = playing(text, { which: 1 })
    await fail(second)
    expect(second.getAttribute('src')).toBe(`${OTHER_CLIP}?jwt=fresh`)
    expect(text.findAll('video')[0].attributes('src')).toBe(`${CLIP}?jwt=expired`)
  })

  it('is given a fresh link each time it fails a minute or more after the last', async () => {
    postHtml.mockResolvedValueOnce(clip('fresh')).mockResolvedValueOnce(clip('fresher'))
    const text = show(clip('expired'))
    const video = playing(text)
    await fail(video)
    clock += 6 * 60_000
    await fail(video)
    expect(video.getAttribute('src')).toBe(`${CLIP}?jwt=fresher`)
  })

  it('is read for once while its post is read, and not once its text is closed', async () => {
    const answer = hold()
    const text = show(clip('expired'))
    const video = playing(text)
    video.dispatchEvent(new Event('error'))
    video.dispatchEvent(new Event('error'))
    answer(clip('fresh'))
    await flushPromises()
    expect(postHtml).toHaveBeenCalledOnce()
    expect(video.getAttribute('src')).toBe(`${CLIP}?jwt=fresh`)

    const closed = show(clip('expired'))
    const gone = playing(closed)
    closed.unmount()
    await fail(gone)
    expect(postHtml).toHaveBeenCalledOnce()
  })

  it('gives way to a link to GitHub when its fresh link fails within a minute, even the same link', async () => {
    // GitHub can sign the same link twice within a second, and a link can fail for more than its age.
    for (const jwt of ['fresh', 'failed']) {
      postHtml.mockResolvedValueOnce(clip(jwt))
      const text = show(clip('failed'))
      const video = playing(text)
      await fail(video)
      clock += 30_000
      await fail(video)
      expect(text.find('video').exists()).toBe(false)
      expect(text.find('details a').attributes('href')).toBe(LINK)
      expect(text.find('details a').text()).toBe('Watch the video on GitHub')
      wrapper?.unmount()
    }
    expect(postHtml).toHaveBeenCalledTimes(2)
  })

  it('gives way to a link to GitHub at once when GitHub doesn’t sign its link', async () => {
    const OLD = 'https://user-images.githubusercontent.com/1/clip.mp4'
    const text = show(`<p><video src="${OLD}"></video></p>`)
    await fail(playing(text))
    expect(postHtml).not.toHaveBeenCalled()
    expect(text.find('video').exists()).toBe(false)
    expect(text.find('a').attributes('href')).toBe(LINK)
  })

  it('gives way to a link to GitHub when its post no longer has it, or can’t be read', async () => {
    const answers = [() => Promise.resolve('<p>The clip was taken out</p>'), () => Promise.reject(new Error('offline'))]
    for (const answer of answers) {
      postHtml.mockImplementationOnce(answer)
      const text = show(clip('expired'))
      await fail(playing(text))
      expect(text.find('video').exists()).toBe(false)
      expect(text.find('details a').attributes('href')).toBe(LINK)
      wrapper?.unmount()
    }
  })

  it('that left the page while its post was read stays as it was', async () => {
    const answer = hold()
    const text = show(clip('expired'))
    const video = playing(text)
    video.dispatchEvent(new Event('error'))
    text.unmount()
    answer(clip('fresh'))
    await flushPromises()
    expect(video.getAttribute('src')).toBe(`${CLIP}?jwt=expired`)
    expect(play).not.toHaveBeenCalled()
  })

  it('that took a fresh link with the rest of its post while its own read ran keeps it, whatever that read answers', async () => {
    for (const late of [null, clip('stale')]) {
      const answer = hold()
      const text = show(clip('expired'))
      const video = playing(text)
      await fail(video)
      await text.setProps({ html: clip('fresh') })
      // Played on since.
      video.currentTime = 12
      answer(late)
      await flushPromises()
      expect(text.find('video').element).toBe(video)
      expect(video.getAttribute('src')).toBe(`${CLIP}?jwt=fresh`)
      expect(video.currentTime).toBe(12)
      expect(play).not.toHaveBeenCalled()
      wrapper?.unmount()
    }
  })

  it('whose fresh link, taken with the rest of its post while its own read ran, fails too is read for again', async () => {
    const answer = hold()
    postHtml.mockResolvedValueOnce(clip('fresher'))
    const text = show(clip('expired'))
    const video = playing(text)
    await fail(video)
    await text.setProps({ html: clip('fresh') })
    await fail(video)
    expect(postHtml).toHaveBeenCalledTimes(2)
    expect(video.getAttribute('src')).toBe(`${CLIP}?jwt=fresher`)
    answer(clip('stale'))
    await flushPromises()
    expect(video.getAttribute('src')).toBe(`${CLIP}?jwt=fresher`)
  })

  it('keeps the fresh link of its own read, and its place, while it loads it and its post is read again', async () => {
    postHtml.mockResolvedValue(clip('fresh'))
    const text = show(clip('expired'))
    const video = playing(text, { at: 42 })
    await fail(video)
    for (const html of [clip('fresher'), `<p>Edited since</p>${clip('freshest')}`]) {
      await text.setProps({ html })
      expect(text.find('video').element).toBe(video)
      expect(video.getAttribute('src')).toBe(`${CLIP}?jwt=fresh`)
      expect(video.currentTime).toBe(42)
    }
  })

  it('that failed after it loaded keeps its place while its post is read, though its text is placed anew', async () => {
    const answer = hold()
    const text = show(`<p>before</p>${clip('expired')}`)
    const video = playing(text, { at: 42, ready: 1 })
    await fail(video)
    await text.setProps({ html: `<p>after</p>${clip('fresh')}` })
    expect(text.find('p').text()).toBe('after')
    expect(text.find('video').element).toBe(video)
    answer(clip('fresher'))
    await flushPromises()
    expect(video.getAttribute('src')).toBe(`${CLIP}?jwt=fresher`)
    expect(video.currentTime).toBe(42)
    expect(play).toHaveBeenCalledOnce()
  })

  it('that gave way to a link takes no fresh link when its post is read again', async () => {
    postHtml.mockResolvedValue('<p>The clip was taken out</p>')
    const text = show(clip('expired'))
    const video = playing(text)
    await fail(video)
    await text.setProps({ html: clip('fresh') })
    expect(video.getAttribute('src')).toBe(`${CLIP}?jwt=expired`)
  })

  it('that loaded keeps its link and its place when its post is read again', async () => {
    const text = show(`<p>before</p>${clip('expired')}`)
    const video = playing(text, { at: 30, ready: 4 })
    await text.setProps({ html: `<p>before</p>${clip('fresh')}` })
    await text.setProps({ html: `<p>after</p>${clip('fresher')}` })
    expect(text.find('p').text()).toBe('after')
    expect(text.find('video').element).toBe(video)
    expect(video.getAttribute('src')).toBe(`${CLIP}?jwt=expired`)
  })

  it('that hasn’t loaded takes the fresh link when its post is read again', async () => {
    const text = show(clip('expired'))
    const video = playing(text)
    await text.setProps({ html: clip('fresh') })
    expect(text.find('video').element).toBe(video)
    expect(video.getAttribute('src')).toBe(`${CLIP}?jwt=fresh`)
  })
})

describe('an image', () => {
  let clock = 0
  beforeEach(() => {
    postHtml.mockReset()
    loads = false
    clock = Date.parse('2026-12-30T12:00:00Z')
    vi.spyOn(Date, 'now').mockImplementation(() => clock)
  })

  it('that fails is given a fresh link from its post read again, and so is the link to it in full', async () => {
    postHtml.mockResolvedValue(`<p>Edited since</p>${screenshot('fresh')}`)
    const text = show(screenshot('expired'))
    const image = text.find('img').element
    await fail(image)
    expect(postHtml).toHaveBeenCalledWith('IC_1')
    expect(image.getAttribute('src')).toBe(`${SHOT}?jwt=fresh`)
    expect(text.find('a').attributes('href')).toBe(`${SHOT}?jwt=fresh`)
    expect(text.find('img').element).toBe(image)
  })

  it('shows nothing while its post is read, and stays as the browser shows it when that read finds no fresh link', async () => {
    for (const late of [null, '<p>The screenshot was taken out</p>']) {
      const answer = hold()
      const text = show(screenshot('expired'))
      const image = text.find('img').element
      await fail(image)
      expect(image.hasAttribute('data-renewing')).toBe(true)
      answer(late)
      await flushPromises()
      expect(image.hasAttribute('data-renewing')).toBe(false)
      expect(text.find('img').element).toBe(image)
      expect(image.getAttribute('src')).toBe(`${SHOT}?jwt=expired`)
      wrapper?.unmount()
    }
  })

  it('that fails again with a newer link while its post is read shows nothing till that link is read for', async () => {
    const first = hold()
    const second = hold()
    const text = show(screenshot('expired'))
    const image = text.find('img').element
    await fail(image)
    await text.setProps({ html: screenshot('fresh') })
    await fail(image)
    expect(postHtml).toHaveBeenCalledTimes(2)
    first(screenshot('stale'))
    await flushPromises()
    expect(image.hasAttribute('data-renewing')).toBe(true)
    second(screenshot('fresher'))
    await flushPromises()
    expect(image.hasAttribute('data-renewing')).toBe(false)
    expect(image.getAttribute('src')).toBe(`${SHOT}?jwt=fresher`)
  })

  it('of a post that fail together read it once, each taking its own fresh link', async () => {
    postHtml.mockResolvedValue(two('fresh'))
    const text = show(two('expired'))
    const [first, second] = text.findAll('img').map((each) => each.element)
    first.dispatchEvent(new Event('error'))
    second.dispatchEvent(new Event('error'))
    await flushPromises()
    expect(postHtml).toHaveBeenCalledOnce()
    expect(first.getAttribute('src')).toBe(`${SHOT}?jwt=fresh`)
    expect(second.getAttribute('src')).toBe(`${SHOT.replace('2-abc', '3-def')}?jwt=fresh`)
  })

  it('stays as it is when GitHub doesn’t sign its link, or its fresh link fails within a minute', async () => {
    const text = show('<p><img src="https://user-images.githubusercontent.com/1/old.png" alt="Old"></p>')
    await fail(text.find('img').element)
    expect(postHtml).not.toHaveBeenCalled()
    expect(text.find('img').exists()).toBe(true)
    wrapper?.unmount()

    postHtml.mockResolvedValue(screenshot('fresh'))
    const again = show(screenshot('expired'))
    const image = again.find('img').element
    await fail(image)
    clock += 30_000
    await fail(image)
    expect(postHtml).toHaveBeenCalledOnce()
    expect(again.find('img').element).toBe(image)
    expect(image.hasAttribute('data-renewing')).toBe(false)
    clock += 60_000
    await fail(image)
    expect(postHtml).toHaveBeenCalledTimes(2)
  })
})

describe('an image placed again', () => {
  let clock = 0
  beforeEach(() => {
    postHtml.mockReset()
    loads = false
    settings.locale = 'en'
    clock = Date.parse('2026-12-30T12:00:00Z')
    vi.spyOn(Date, 'now').mockImplementation(() => clock)
  })
  afterEach(() => {
    settings.locale = 'en'
  })
  // A video GitHub doesn't host shows as a link, in the reader's language.
  const OUTSIDE = '<p><video src="https://example.com/clip.mp4"></video></p>'

  it('keeps the fresh link renew gave it, and the link around it, from the same answer in another language', async () => {
    for (const [before, loading] of [
      ['', true],
      ['', false],
      [OUTSIDE, false],
    ] as const) {
      settings.locale = 'en'
      await flushPromises()
      postHtml.mockResolvedValueOnce(before + screenshot('fresh'))
      const text = show(before + screenshot('expired'))
      await fail(text.find('img').element)
      loads = !loading
      settings.locale = 'ar'
      await flushPromises()
      const image = text.find('img').element
      await fail(image)
      expect([
        before,
        loading,
        image.getAttribute('src'),
        text.find('img').element.closest('a')?.getAttribute('href'),
      ]).toEqual([before, loading, `${SHOT}?jwt=fresh`, `${SHOT}?jwt=fresh`])
      wrapper?.unmount()
    }
    expect(postHtml).toHaveBeenCalledTimes(3)
  })

  it('of a post read for is read for once, though the language changed meanwhile', async () => {
    const answer = hold()
    const text = show(two('expired'))
    const [first, second] = text.findAll('img').map((each) => each.element)
    await fail(first)
    settings.locale = 'ar'
    await flushPromises()
    await fail(second)
    expect(postHtml).toHaveBeenCalledOnce()
    answer(two('fresh'))
    await flushPromises()
    expect(second.getAttribute('src')).toBe(`${SHOT.replace('2-abc', '3-def')}?jwt=fresh`)
  })

  it('given its fresh link with the rest of its post while its own read runs, shows at once and stays when the post is edited', async () => {
    const answer = hold()
    const text = show(`<p>before</p>${screenshot('expired')}`)
    const image = text.find('img').element
    await fail(image)
    await text.setProps({ html: `<p>before</p>${screenshot('fresh')}` })
    expect(image.getAttribute('src')).toBe(`${SHOT}?jwt=fresh`)
    expect(image.hasAttribute('data-renewing')).toBe(false)
    loads = true
    await text.setProps({ html: `<p>after</p>${screenshot('fresher')}` })
    expect(text.find('p').text()).toBe('after')
    expect(text.find('img').element).toBe(image)
    answer(screenshot('stale'))
    await flushPromises()
    expect(image.getAttribute('src')).toBe(`${SHOT}?jwt=fresh`)
  })

  it('and a video of a post that fail within a minute of each other take their links from one read', async () => {
    postHtml.mockResolvedValue(screenshot('fresh') + clip('fresh'))
    const text = show(screenshot('expired') + clip('expired'))
    await fail(text.find('img').element)
    clock += 100
    const video = playing(text, { paused: true })
    await fail(video)
    expect(video.getAttribute('src')).toBe(`${CLIP}?jwt=fresh`)
    expect(postHtml).toHaveBeenCalledOnce()
    // A read that failed is asked again.
    postHtml.mockReset()
    postHtml.mockResolvedValueOnce(null).mockResolvedValueOnce(two('fresh'))
    const again = show(two('expired'))
    const [first, second] = again.findAll('img').map((each) => each.element)
    await fail(first)
    await fail(second)
    expect(postHtml).toHaveBeenCalledTimes(2)
    expect(second.getAttribute('src')).toBe(`${SHOT.replace('2-abc', '3-def')}?jwt=fresh`)
  })
})

describe('another post placed in the same text', () => {
  beforeEach(() => {
    postHtml.mockReset()
    loads = false
  })

  it('reads its own post, and keeps nothing of the last one', async () => {
    const answer = hold()
    postHtml.mockResolvedValueOnce(screenshot('fresh-2'))
    const text = show(two('expired'), 'IC_1')
    await fail(text.findAll('img')[0].element)
    await text.setProps({ id: 'IC_2', html: screenshot('expired-2'), link: `${LINK}#issuecomment-2` })
    const image = text.find('img').element
    await fail(image)
    expect(postHtml.mock.calls).toEqual([['IC_1'], ['IC_2']])
    expect(image.getAttribute('src')).toBe(`${SHOT}?jwt=fresh-2`)
    answer(two('from-1'))
    await flushPromises()
    expect(image.getAttribute('src')).toBe(`${SHOT}?jwt=fresh-2`)

    postHtml.mockResolvedValueOnce('<p>The clip was taken out</p>')
    const videos = show(clip('expired'), 'IC_1')
    await fail(playing(videos))
    expect(videos.find('video').exists()).toBe(false)
    await videos.setProps({ id: 'IC_2', html: clip('expired-2'), link: `${LINK}#issuecomment-2` })
    expect(videos.find('video').exists()).toBe(true)
  })
})

describe('links in the text', () => {
  it('lead to the pull request, issue or branches they name in Zimam, and any other to its own site', async () => {
    const { page, openIssue, openPull, openCompare, pullPart, go } = await import('@/stores/view')
    const text = show(
      '<p><a href="https://github.com/acme/web/pull/7">#7</a> <a href="https://github.com/acme/web/issues/5">#5</a>' +
        ' <a href="https://github.com/acme/web/compare/main...feat">main...feat</a>' +
        ' <a href="https://github.com/acme/web/commit/abc1234">abc1234</a></p>',
    )
    const [pull, issue, compare, away] = text.findAll('a')
    expect([pull, issue, compare].map((link) => [link.attributes('href'), link.attributes('target')])).toEqual([
      ['/acme/web/pull/7', undefined],
      ['/acme/web/issues/5', undefined],
      ['/acme/web/compare/main...feat', undefined],
    ])
    expect(away.attributes()).toMatchObject({ href: 'https://github.com/acme/web/commit/abc1234', target: '_blank' })

    // A click with a key held is the browser's: it opens a new tab.
    await pull.trigger('click', { metaKey: true })
    expect(page.value).toBe('items')
    await pull.trigger('click')
    expect([page.value, openPull.value, pullPart.value]).toEqual([
      'pull',
      { repo: 'acme/web', number: 7 },
      'conversation',
    ])
    await issue.trigger('click')
    expect([page.value, openIssue.value]).toEqual(['items', { repo: 'acme/web', number: 5 }])
    await compare.trigger('click')
    expect([page.value, openCompare.value]).toEqual(['compare', { repo: 'acme/web', base: 'main', head: 'feat' }])
    go('items')
    history.replaceState(null, '', '/')
  })
})
