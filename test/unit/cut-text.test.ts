import { mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cloneVNode, defineComponent, h, nextTick, ref } from 'vue'

import { SHOWS_WHOLE, useWholeText } from '@/components/cut'
import CutText from '@/components/CutText.vue'

// Nuxt UI's tooltip needs its Vite plugin. A stand-in does here: while open, it says what its content slot holds, in
// the look asked of its content.
vi.mock('@nuxt/ui/components/Tooltip.vue', async () => {
  const vue = await import('vue')
  return {
    default: vue.defineComponent({
      props: { open: Boolean, ui: { type: Object, default: () => ({}) } },
      setup:
        (props, { slots }) =>
        () =>
          props.open
            ? vue.h('div', { 'data-tip': '', class: props.ui.content }, slots.content?.({ ui: { text: () => '' } }))
            : null,
    }),
  }
})

const WHOLE = 'Count a crowded second in a repository only as its own search finds it'
let wrapper: VueWrapper
let page: HTMLElement

/** A page of the given markup, with something else on it to move to. */
function draw(html: string) {
  page = document.createElement('div')
  page.innerHTML = `${html}<p id="elsewhere">elsewhere</p>`
  document.body.append(page)
  return (selector: string) => page.querySelector<HTMLElement>(selector)!
}
/** jsdom lays nothing out: an element's text is cut on one line, or after a few, or fits. */
function lay(el: HTMLElement, cut: 'line' | 'lines' | false) {
  Object.defineProperties(el, {
    clientWidth: { value: 100 },
    scrollWidth: { value: cut === 'line' ? 400 : 100 },
    clientHeight: { value: 40 },
    scrollHeight: { value: cut === 'lines' ? 120 : 40 },
  })
  return el
}
/** A row: a link around an icon and the given text, cut on one line. */
function row(text = WHOLE, link = '<a href="#">') {
  const at = draw(`${link}<span class="icon"></span><span class="truncate">${text}</span></a>`)
  return { link: at('a'), icon: at('.icon'), span: lay(at('.truncate'), 'line'), elsewhere: at('#elsewhere') }
}
const pointer = (type: string, target: Element, init: PointerEventInit = {}) =>
  target.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: 'mouse', ...init }))
const tooltip = () => document.querySelector('[data-tip]')?.textContent ?? null
/** What the tooltip says, once a moment has passed. */
async function shown() {
  vi.advanceTimersByTime(400)
  await nextTick()
  return tooltip()
}

beforeEach(() => {
  vi.useFakeTimers()
  wrapper = mount(CutText, { attachTo: document.body })
})
afterEach(() => {
  wrapper.unmount()
  page?.remove()
  vi.useRealTimers()
})

describe('cut-off text', () => {
  it('shows whole once the mouse rests on it, and goes when the mouse leaves', async () => {
    const { span, elsewhere } = row()
    pointer('pointerover', span)
    vi.advanceTimersByTime(200)
    await nextTick()
    expect(tooltip()).toBeNull()
    expect(await shown()).toBe(WHOLE)

    pointer('pointerover', elsewhere)
    await nextTick()
    expect(tooltip()).toBeNull()
  })

  it('shows whole from anywhere on the link that holds it, and stays as the mouse moves about it', async () => {
    const { icon, span } = row()
    pointer('pointerover', icon)
    expect(await shown()).toBe(WHOLE)
    pointer('pointerover', span)
    await nextTick()
    expect(tooltip()).toBe(WHOLE)
  })

  it('shows the text cut after a few lines', async () => {
    const at = draw(`<a href="#"><bdi class="line-clamp-2">${WHOLE}</bdi></a>`)
    pointer('pointerover', lay(at('bdi'), 'lines'))
    expect(await shown()).toBe(WHOLE)
  })

  it('shows, of two texts in a link, the one the mouse is on, or else the one that is cut', async () => {
    const at = draw(
      '<a href="#"><i></i><span class="truncate" id="name">Lint</span><span class="truncate">2 errors in 4 files</span></a>',
    )
    const [name, detail] = [lay(at('#name'), false), lay(at('#name + span'), 'line')]
    pointer('pointerover', at('i'))
    expect(await shown()).toBe('2 errors in 4 files')
    pointer('pointerover', name)
    await nextTick()
    expect(tooltip()).toBeNull()
    pointer('pointerover', detail)
    expect(await shown()).toBe('2 errors in 4 files')
  })

  it('shows what a sighted reader sees, on one line', async () => {
    const { span } = row('<span class="sr-only">Open issue:</span> Count a crowded second\n  in a repository')
    pointer('pointerover', span)
    expect(await shown()).toBe('Count a crowded second in a repository')
  })

  it('shows whole once the keyboard reaches it, and goes when the keyboard leaves', async () => {
    const { link } = row()
    link.focus()
    expect(await shown()).toBe(WHOLE)
    // Focusing a row can scroll it into view: the tooltip stays with it.
    document.dispatchEvent(new Event('scroll'))
    await nextTick()
    expect(tooltip()).toBe(WHOLE)

    link.blur()
    await nextTick()
    expect(tooltip()).toBeNull()
  })

  it('goes when the page scrolls from under the mouse, or the mouse presses', async () => {
    const { span, elsewhere } = row()
    pointer('pointerover', span)
    expect(await shown()).toBe(WHOLE)
    document.dispatchEvent(new Event('scroll'))
    await nextTick()
    expect(tooltip()).toBeNull()

    pointer('pointerover', elsewhere)
    pointer('pointerover', span)
    expect(await shown()).toBe(WHOLE)
    pointer('pointerdown', span)
    await nextTick()
    expect(tooltip()).toBeNull()
  })

  it('shows nothing for text that fits, or under a finger', async () => {
    const fits = draw(`<span class="truncate">${WHOLE}</span>`)('span')
    pointer('pointerover', lay(fits, false))
    expect(await shown()).toBeNull()
    page.remove()

    pointer('pointerover', row().span, { pointerType: 'touch' })
    expect(await shown()).toBeNull()
  })

  it('leaves the whole text to what already shows it', async () => {
    // The browser's own hint, a tooltip or a person's card of its own, a tooltip's own text, or a mark.
    for (const link of [
      '<a href="#" title="whole">',
      '<a href="#" data-grace-area-trigger>',
      `<a href="#" ${SHOWS_WHOLE}>`,
      '<div data-reka-popper-content-wrapper><span role="tooltip"></span><a>',
    ]) {
      pointer('pointerover', row(WHOLE, link).span)
      expect(await shown()).toBeNull()
      page.remove()
    }
    // A row that draws a tooltip of its own once the mouse is on it.
    const { link, span } = row()
    pointer('pointerover', span)
    link.setAttribute('data-grace-area-trigger', '')
    expect(await shown()).toBeNull()
  })

  it('lets the mouse through to the row under it, as it can cover the line under the text', async () => {
    const { span } = row()
    pointer('pointerover', span)
    expect(await shown()).toBe(WHOLE)
    expect(document.querySelector('[data-tip]')!.classList).toContain('pointer-events-none')
  })

  it('shows whole in a menu', async () => {
    pointer('pointerover', row(WHOLE, '<div data-reka-popper-content-wrapper><a href="#">').span)
    expect(await shown()).toBe(WHOLE)
  })
})

describe('cut-off text in a control with a tooltip of its own', () => {
  // Nuxt UI's tooltip, as far as this goes: it says its text unless it's disabled, and its trigger takes what's bound
  // to it.
  const Tooltip = defineComponent({
    inheritAttrs: false,
    props: { text: { type: String, default: '' }, disabled: Boolean },
    setup:
      (props, { attrs, slots }) =>
      () => [
        cloneVNode(slots.default!()[0], attrs),
        props.disabled ? null : h('p', { 'data-own-tip': '' }, props.text),
      ],
  })
  let host: VueWrapper
  afterEach(() => host.unmount())
  /** A control with its own tooltip, around a text. */
  function control(own: { text: string; disabled?: boolean }) {
    host = mount(
      defineComponent({
        setup() {
          const text = ref<HTMLElement | null>(null)
          const tip = useWholeText(text)
          return () =>
            h(Tooltip, tip(own, WHOLE), () => h('button', [h('span', { ref: text, class: 'truncate' }, WHOLE)]))
        },
      }),
      { attachTo: document.body },
    )
  }
  /** What the control's tooltip says once the mouse or the keyboard reaches it, with its text laid out so. */
  async function reach(cut: 'line' | false, by: 'pointerenter' | 'focus') {
    lay(host.find('span').element, cut)
    await host.find('button').trigger(by)
    return host.find('[data-own-tip]').text()
  }

  it('says what the control does while the text fits', async () => {
    control({ text: 'Pick commits' })
    expect(await reach(false, 'pointerenter')).toBe('Pick commits')
  })

  it('says the whole text instead while it is cut, once the mouse or the keyboard reaches the control', async () => {
    control({ text: 'Pick commits' })
    expect(await reach('line', 'pointerenter')).toBe(WHOLE)
    host.unmount()
    // Its own tooltip off, as the sync status's is before the first sync.
    control({ text: '', disabled: true })
    expect(await reach('line', 'focus')).toBe(WHOLE)
  })
})
