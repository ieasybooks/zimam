import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { ref, shallowRef } from 'vue'

import type { Layer, Stack } from '@/lib/stack'
import { i18n } from '@/locale'

// Nuxt UI's components need its Vite plugin. Plain stand-ins do here.
const { stand } = vi.hoisted(() => ({
  stand: (tag: string) => async () => {
    const vue = await import('vue')
    return {
      default: vue.defineComponent({
        setup:
          (_, { slots }) =>
          () =>
            vue.h(tag, slots.default?.()),
      }),
    }
  },
}))
vi.mock('@nuxt/ui/components/Icon.vue', stand('span'))
vi.mock('@nuxt/ui/components/Skeleton.vue', stand('div'))
vi.mock('@nuxt/ui/components/Tooltip.vue', stand('span'))

// The stack the open pull request is in, as the stack's store holds it.
const stack = shallowRef<Stack | null>(null)
const open = ref<Layer | null>(null)
vi.mock('@/stores/stack', () => ({
  openStack: stack,
  openLayer: open,
  progress: ref(new Map()),
  showLayer: () => {},
  viewedIn: () => null,
  layerLink: (each: Layer) => `/${each.ref.repo}/pull/${each.ref.number}/stack`,
}))

const { default: StackList } = await import('@/components/pull/StackList.vue')

function layer(position: number): Layer {
  return {
    ref: { repo: 'o/r', number: 10 + position },
    id: `P${position}`,
    position,
    title: `Layer ${position}`,
    url: '',
    state: 'open',
    review: 'optional',
    checks: null,
    merge: null,
    additions: 1,
    deletions: 0,
    updatedAt: '2026-12-01T10:00:00Z',
    base: position === 1 ? 'main' : `layer-${position - 1}`,
    head: `layer-${position}`,
    baseOid: 'a',
    headOid: 'b',
  }
}

describe('the stack part', () => {
  it('lists the base, then the layers up to the top, as the commits read, oldest first', () => {
    const layers = [1, 2, 3].map(layer)
    stack.value = { number: 9, size: 3, base: 'main', layers }
    open.value = layers[1]
    const list = mount(StackList, { global: { plugins: [i18n] } }).find('ol')
    const rows = list.findAll(':scope > li')
    expect(rows.map((row) => (row.find('a').exists() ? row.find('a bdi').text() : row.find('code').text()))).toEqual([
      'main',
      'Layer 1',
      'Layer 2',
      'Layer 3',
    ])
    // Each layer is a link to its page in Zimam, which a new tab opens too.
    expect(rows.slice(1).map((row) => row.find('a').attributes('href'))).toEqual([
      '/o/r/pull/11/stack',
      '/o/r/pull/12/stack',
      '/o/r/pull/13/stack',
    ])
    // The rail runs from the base down to the top layer's node, and no further.
    const rails = rows.slice(1).map((row) => row.find('[aria-hidden] > span').classes())
    expect(rails.map((rail) => rail.includes('bottom-0'))).toEqual([true, true, false])
  })
})
