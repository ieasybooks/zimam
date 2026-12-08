import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, defineComponent, h, shallowRef } from 'vue'

import DiffRows, { type Row } from '@/components/pull/DiffRows.vue'
import { useGaps } from '@/components/pull/gaps'
import { scroller } from '@/components/pull/scroller'
import { diffFiles, GAP_STEP } from '@/lib/diff'
import { i18n } from '@/locale'

// jsdom has no media queries.
vi.hoisted(() => {
  globalThis.matchMedia = () => ({ matches: false, addEventListener: () => {} }) as unknown as MediaQueryList
})
// Nuxt UI's components need its Vite plugin. Plain stand-ins do here: a button is a button with what it holds, and a
// tooltip what it wraps.
const { stand } = vi.hoisted(() => ({
  stand: (tag: string) => async () => {
    const vue = await import('vue')
    return {
      default: vue.defineComponent({
        setup:
          (_props, { slots }) =>
          () =>
            vue.h(tag, slots.default?.()),
      }),
    }
  },
}))
vi.mock('@nuxt/ui/components/Avatar.vue', stand('span'))
vi.mock('@nuxt/ui/components/Button.vue', stand('button'))
vi.mock('@nuxt/ui/components/DropdownMenu.vue', stand('span'))
vi.mock('@nuxt/ui/components/Icon.vue', stand('span'))
vi.mock('@nuxt/ui/components/Popover.vue', stand('span'))
vi.mock('@nuxt/ui/components/Skeleton.vue', stand('span'))
vi.mock('@nuxt/ui/components/Tooltip.vue', stand('span'))

enableAutoUnmount(afterEach)

// A file whose one change is near its top: after it, a long run of unchanged lines folds away, with an arrow to show a
// step of it below the change.
const lines = Array.from({ length: 80 }, (_, index) => `line ${index}`)
const diff = diffFiles({ old: lines.join('\n'), new: lines.with(5, 'changed').join('\n') })

// The diff's scroller, as jsdom lays nothing out: each line drawn above an element is 20px, less what's scrolled.
let box: HTMLElement
function laidOut(this: HTMLElement) {
  const above = [...box.querySelectorAll('.diff-num')].filter(
    (line) => line.compareDocumentPosition(this) & Node.DOCUMENT_POSITION_FOLLOWING,
  )
  return { top: 20 * above.length - box.scrollTop } as DOMRect
}
beforeEach(() => {
  box = document.createElement('div')
  document.body.append(box)
  scroller.value = box
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(laidOut)
})
afterEach(() => {
  vi.restoreAllMocks()
  scroller.value = null
  box.remove()
})

/** The file's diff as FileDiff draws it, from the same folding state, with a number for each line. */
function file() {
  const Diff = defineComponent(() => {
    const { blocks, expand, foldBack } = useGaps(shallowRef(diff), () => [])
    const rows = computed(() =>
      blocks.value.flatMap((block): Row[] =>
        block.kind === 'gap'
          ? [{ ...block, key: `g${block.id}`, heading: '' }]
          : Array.from({ length: block.to - block.from }, (_, index) => {
              const at = block.from + index
              const number = { kind: 'num' as const, key: 'a', text: at, css: [], change: false, fresh: false }
              return { kind: 'line' as const, key: `l${at}`, at, cells: [number], threads: [] }
            }),
      ),
    )
    return () =>
      h(DiffRows, {
        rows: rows.value,
        mode: 'unified',
        wrap: false,
        old: null,
        new: null,
        onExpand: expand,
        onFold: foldBack,
      })
  })
  const wrapper = mount(Diff, { attachTo: box, global: { plugins: [i18n] } })
  const texts = () => wrapper.findAll('button').map((each) => each.text())
  const button = (text: string) => wrapper.findAll('button').find((each) => each.text() === text)!
  const lineCount = () => wrapper.findAll('.diff-num').length
  // The long run's bar, last in the file, and how many lines it folds at first.
  const folded = Number(/^(\d+) unchanged lines$/.exec(texts().at(-1)!)![1])
  return { wrapper, texts, button, lineCount, folded }
}
const showBelow = `button[aria-label="Show ${GAP_STEP} lines below"]`

describe('a bar of unchanged lines', () => {
  it('folds back the lines shown from it, and tells how many', async () => {
    const { wrapper, texts, button, lineCount, folded } = file()
    const before = { texts: texts(), lines: lineCount() }
    expect(texts().some((text) => text.startsWith('Fold'))).toBe(false)
    await wrapper.find(showBelow).trigger('click')
    expect(lineCount()).toBe(before.lines + GAP_STEP)
    expect(texts().slice(-2)).toEqual([`${folded - GAP_STEP} unchanged lines`, `Fold ${GAP_STEP} lines`])
    await button(`Fold ${GAP_STEP} lines`).trigger('click')
    await flushPromises()
    expect({ texts: texts(), lines: lineCount() }).toEqual(before)
  })

  it('has only its Fold over lines shown whole', async () => {
    const { button, texts, lineCount, folded } = file()
    const before = lineCount()
    await button(`${folded} unchanged lines`).trigger('click')
    expect(lineCount()).toBe(before + folded)
    expect(texts().at(-1)).toBe(`Fold ${folded} lines`)
    expect(texts()).not.toContain(`${folded} unchanged lines`)
  })

  it('stays where it is on screen as it folds the lines shown above it', async () => {
    const { wrapper, button } = file()
    await wrapper.find(showBelow).trigger('click')
    box.scrollTop = 1000
    const bar = button(`Fold ${GAP_STEP} lines`).element.parentElement!
    const top = bar.getBoundingClientRect().top
    await button(`Fold ${GAP_STEP} lines`).trigger('click')
    await flushPromises()
    expect(bar.isConnected).toBe(true)
    expect(bar.getBoundingClientRect().top).toBe(top)
  })

  it('keeps the focus on whichever undoes what its button did, once the button is gone', async () => {
    const { button, folded } = file()
    button(`${folded} unchanged lines`).element.focus()
    await button(`${folded} unchanged lines`).trigger('click')
    await flushPromises()
    expect(document.activeElement).toBe(button(`Fold ${folded} lines`).element)
    await button(`Fold ${folded} lines`).trigger('click')
    await flushPromises()
    expect(document.activeElement).toBe(button(`${folded} unchanged lines`).element)
  })
})
