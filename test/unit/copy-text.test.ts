import { enableAutoUnmount, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { h } from 'vue'

import CopyText from '@/components/CopyText.vue'
import { i18n } from '@/locale'

// Nuxt UI's tooltip needs its Vite plugin: a span that says its text stands in.
vi.mock('@nuxt/ui/components/Tooltip.vue', async () => {
  const vue = await import('vue')
  return {
    default: vue.defineComponent({
      props: { text: { type: String, default: undefined } },
      setup:
        (props, { slots }) =>
        () =>
          vue.h('span', { 'data-tip': props.text }, slots.default?.()),
    }),
  }
})
const toasts = vi.hoisted(() => [] as { title: string; description?: string }[])
vi.mock('@nuxt/ui/composables', () => ({
  useToast: () => ({ add: (toast: (typeof toasts)[number]) => toasts.push(toast) }),
}))

const writeText = vi.fn<(text: string) => Promise<void>>()
Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })

const OID = '4a661df2b3c9e0f1a2b3c4d5e6f708192a3b4c5d'
enableAutoUnmount(afterEach)
function shown(text = OID) {
  return mount(CopyText, {
    props: { text, label: 'Copy commit ID' },
    slots: { default: () => h('span', '4a661df') },
    attachTo: document.body,
    global: { plugins: [i18n] },
  })
}
const flush = () => new Promise((resolve) => setTimeout(resolve))

beforeEach(() => {
  i18n.global.locale.value = 'en'
  writeText.mockReset().mockResolvedValue(undefined)
  toasts.length = 0
})
afterEach(() => {
  getSelection()?.removeAllRanges()
  document.body.innerHTML = ''
  vi.useRealTimers()
})

describe('CopyText', () => {
  it('copies the whole text it stands for, and says so for a moment', async () => {
    vi.useFakeTimers()
    const wrapper = shown()
    const text = wrapper.get('[role="button"]')
    expect(wrapper.get('[data-tip]').attributes('data-tip')).toBe('Copy commit ID')

    // A mouse's click, which shows the tooltip rather than a toast.
    text.element.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'mouse' }))
    await text.trigger('click')
    await vi.advanceTimersByTimeAsync(0)
    expect(writeText).toHaveBeenCalledWith(OID)
    expect(wrapper.get('[data-tip]').attributes('data-tip')).toBe('Copied')
    expect(wrapper.get('[aria-live]').text()).toBe('Copied')
    expect(toasts).toEqual([])

    await vi.advanceTimersByTimeAsync(1500)
    expect(wrapper.get('[data-tip]').attributes('data-tip')).toBe('Copy commit ID')
  })

  it('copies nothing when the click ends with text selected, so a part of it copies the usual way', async () => {
    const wrapper = shown()
    const text = wrapper.get('[role="button"]')
    getSelection()!.selectAllChildren(text.element)
    await text.trigger('click')
    await flush()
    expect(writeText).not.toHaveBeenCalled()
  })

  it('copies from the keyboard, without Space scrolling the page', async () => {
    const wrapper = shown()
    const text = wrapper.get('[role="button"]')
    expect(text.attributes('tabindex')).toBe('0')
    const space = new KeyboardEvent('keydown', { key: ' ', cancelable: true })
    text.element.dispatchEvent(space)
    await text.trigger('keydown', { key: 'Enter' })
    await flush()
    expect(space.defaultPrevented).toBe(true)
    expect(writeText).toHaveBeenCalledTimes(2)
  })

  it('copies from the keyboard while text elsewhere is selected', async () => {
    const elsewhere = document.createElement('p')
    elsewhere.textContent = 'a line of the diff'
    document.body.append(elsewhere)
    const wrapper = shown()
    getSelection()!.selectAllChildren(elsewhere)
    await wrapper.get('[role="button"]').trigger('keydown', { key: 'Enter' })
    await flush()
    expect(writeText).toHaveBeenCalledWith(OID)
  })

  it('says it copied only the text it copied, not other text put in its place', async () => {
    const wrapper = shown()
    await wrapper.get('[role="button"]').trigger('click')
    await flush()
    expect(wrapper.get('[data-tip]').attributes('data-tip')).toBe('Copied')
    await wrapper.setProps({ text: 'ffc03f9' })
    expect(wrapper.get('[data-tip]').attributes('data-tip')).toBe('Copy commit ID')
    expect(wrapper.get('[aria-live]').text()).toBe('')
  })

  it('says what it copied in a toast after a tap, where no tooltip shows', async () => {
    const wrapper = shown()
    const text = wrapper.get('[role="button"]')
    text.element.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch' }))
    await text.trigger('click')
    await flush()
    expect(toasts).toEqual([expect.objectContaining({ title: 'Copied', description: OID })])
  })

  it('says when the browser refuses to copy', async () => {
    writeText.mockRejectedValue(new DOMException('Denied', 'NotAllowedError'))
    const wrapper = shown()
    await wrapper.get('[role="button"]').trigger('click')
    await flush()
    expect(toasts).toEqual([expect.objectContaining({ title: "Couldn't copy" })])
    expect(wrapper.get('[data-tip]').attributes('data-tip')).toBe('Copy commit ID')
  })

  it('shows cut text whole in its tooltip', async () => {
    const wrapper = shown()
    const text = wrapper.get<HTMLElement>('[role="button"]').element
    Object.defineProperties(text, { scrollWidth: { value: 300 }, clientWidth: { value: 120 } })
    await wrapper.get('[data-tip]').trigger('pointerenter')
    expect(wrapper.get('[data-tip]').attributes('data-tip')).toBe(OID)
  })

  it('reads as its own text to a screen reader, with what a click does', () => {
    const wrapper = shown()
    const text = wrapper.get('[role="button"]')
    expect(text.text()).toBe('4a661df')
    expect(document.getElementById(text.attributes('aria-describedby')!)?.textContent).toBe('Copy commit ID')
  })
})
