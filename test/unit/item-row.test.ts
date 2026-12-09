import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'

import ItemRow from '@/components/ItemRow.vue'
import { stackValue } from '@/lib/filters'
import { i18n } from '@/locale'
import { items, repos } from '@/stores/data'
import { filters, resetFilters } from '@/stores/view'
import type { Item, ItemState, Repo } from '@/types'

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
vi.mock('@nuxt/ui/components/Avatar.vue', stand('span'))
vi.mock('@nuxt/ui/components/Icon.vue', stand('span'))
vi.mock('@nuxt/ui/components/Popover.vue', stand('span'))
vi.mock('@nuxt/ui/components/Skeleton.vue', stand('div'))
vi.mock('@nuxt/ui/components/Tooltip.vue', stand('span'))

function layer(position: number, state: ItemState = 'open', size = 4): Item {
  return {
    id: `P${position}`,
    kind: 'pr',
    repoId: 'R1',
    number: 10 + position,
    title: `Layer ${position}`,
    url: '',
    state,
    notPlanned: false,
    author: null,
    assignees: [],
    labels: [],
    comments: 0,
    createdAt: '2026-11-20T10:00:00Z',
    updatedAt: '2026-11-20T10:00:00Z',
    review: 'optional',
    checks: null,
    merge: null,
    diff: null,
    stack: { number: 9, position, size },
  }
}

const row = (item: Item) => mount(ItemRow, { props: { item, repoName: 'web' }, global: { plugins: [i18n] } })
// The row's words, without the marks that keep each number whole in a sentence.
const words = (item: Item) =>
  row(item)
    .text()
    .replace(/[\u2066-\u2069]/g, '')

afterEach(resetFilters)

describe("a pull request's row in a stack", () => {
  repos.value = new Map([['R1', { id: 'R1', fullName: 'acme/web', owner: 'acme' } as Repo]])
  // The bottom one merged before the top one was put on, and isn't read again.
  const stack = [layer(1, 'merged', 3), layer(2), layer(3), layer(4)]
  items.value = new Map(stack.map((item) => [item.id, item]))

  it('says where it sits and waits on the open pull requests below it, not on those merged', () => {
    expect(words(stack[3])).toContain('4 of 4')
    expect(words(stack[3])).toContain('waits on #12, #13')
    expect(words(stack[1])).not.toContain('waits on')
    // A merged one waits on nothing, and sits in the stack as the list knows it now.
    expect(words(stack[0])).not.toContain('waits on')
    expect(words(stack[0])).toContain('1 of 4')
  })

  it("doesn't wait on one closed below it, which the list can't tell is still in the stack", () => {
    const closed = [stack[0], layer(2, 'closed'), stack[2], stack[3]]
    items.value = new Map(closed.map((item) => [item.id, item]))
    expect(words(closed[3])).toContain('waits on #13')
    expect(words(closed[3])).not.toContain('#12')
    items.value = new Map(stack.map((item) => [item.id, item]))
  })

  it('lists its whole stack, bottom first, when its place is clicked: merged layers, and in any repository', async () => {
    filters.q = 'something'
    const place = row(stack[2])
      .findAll('a')
      .find((link) => link.text().includes('3 of 4'))!
    const listed = new URLSearchParams(new URL(place.attributes('href')!, location.href).search)
    expect(listed.get('stack')).toBe(stackValue('acme/web', 9))
    expect(listed.get('q')).toBe(null)
    // With ⌘ or Ctrl, the browser opens it in a new tab, and this list stays as it is.
    await place.trigger('click', { metaKey: true })
    expect(filters.q).toBe('something')
    await place.trigger('click')
    expect(filters).toMatchObject({ stack: [stackValue('acme/web', 9)], sort: 'stack', state: [], status: [], q: '' })
  })
})

// An issue and a branch in the same repository as the layers.
const issue = (): Item => ({ ...layer(1), id: 'I1', kind: 'issue', stack: undefined })
const branch = () =>
  ({
    ...layer(1),
    id: 'b',
    kind: 'branch',
    branch: 'feat',
    head: 'c1',
    number: null,
    stack: undefined,
  }) as unknown as Item

describe('a row’s link', () => {
  it('leads to its page in Zimam: a pull request’s files, an issue beside the list, a branch compared', () => {
    repos.value = new Map([['R1', { id: 'R1', fullName: 'acme/web', isArchived: false } as Repo]])
    expect(
      row({ ...layer(1), stack: undefined })
        .get('a[data-row]')
        .attributes('href'),
    ).toBe('/acme/web/pull/11/files')
    expect(row(issue()).get('a[data-row]').attributes('href')).toBe('/acme/web/issues/11')
    expect(row(branch()).get('a[data-row]').attributes('href')).toBe('/acme/web/compare/feat')
  })

  it('opens it in place on a click, and in a new tab with a key held, on its title or anywhere on the row', async () => {
    repos.value = new Map([['R1', { id: 'R1', fullName: 'acme/web', isArchived: false } as Repo]])
    const shown = row(issue())
    const opened = vi.spyOn(window, 'open').mockReturnValue(null)
    await shown.trigger('click', { metaKey: true })
    expect(opened).toHaveBeenCalledWith('/acme/web/issues/11', '_blank', 'noopener')
    const title = shown.get('a[data-row]')
    const plain = new MouseEvent('click', { bubbles: true, cancelable: true })
    title.element.dispatchEvent(plain)
    expect(plain.defaultPrevented).toBe(true)
    expect(location.search).toBe('?issue=acme%2Fweb%2311')
    opened.mockRestore()
    history.replaceState(null, '', '/')
  })

  it('leads to GitHub while its repository isn’t loaded, in a tab of its own', () => {
    repos.value = new Map()
    const link = row({ ...layer(1), url: 'https://github.com/acme/web/pull/11', stack: undefined }).get('a[data-row]')
    expect(link.attributes()).toMatchObject({ href: 'https://github.com/acme/web/pull/11', target: '_blank' })
  })
})
