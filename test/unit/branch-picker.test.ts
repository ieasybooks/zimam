import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

import BranchPicker from '@/components/pull/BranchPicker.vue'
import { i18n } from '@/locale'
import { branches } from '@/stores/compare'
import { client } from '@/stores/data'
import { settings } from '@/stores/settings'
import { showCompare } from '@/stores/view'

// Nuxt UI's components need its Vite plugin. Plain stand-ins do here: a field that holds what's typed, and the picker's
// popover, open, showing its content in place.
const { stand } = vi.hoisted(() => ({
  stand: (tag: string) => async () => {
    const vue = await import('vue')
    return {
      default: vue.defineComponent({
        props: { label: { type: String, default: undefined }, modelValue: { type: String, default: undefined } },
        emits: ['update:modelValue'],
        setup:
          (props, { slots, emit }) =>
          () =>
            tag === 'input'
              ? vue.h('input', {
                  value: props.modelValue,
                  onInput: (event: Event) => emit('update:modelValue', (event.target as HTMLInputElement).value),
                })
              : vue.h(tag, [props.label ?? slots.default?.(), ...(slots.content?.() ?? [])]),
      }),
    }
  },
}))
vi.mock('@nuxt/ui/components/Avatar.vue', stand('span'))
vi.mock('@nuxt/ui/components/Button.vue', stand('button'))
vi.mock('@nuxt/ui/components/Icon.vue', stand('span'))
vi.mock('@nuxt/ui/components/Input.vue', stand('input'))
vi.mock('@nuxt/ui/components/Popover.vue', stand('div'))

// GitHub: acme/web has more branches than its first list holds, so the picker searches for the rest by name. Each
// search waits until the test answers it or fails it. Whatever else is asked, as the workspace's sync, is turned down.
interface Search {
  text: string
  answer: (names: string[]) => void
  fail: () => void
}
const searches = vi.hoisted(() => [] as Search[])
// GitHub's answer listing branches: a page of them, of `total` in all.
const { refs } = vi.hoisted(() => ({
  refs: (names: string[], total = names.length) => {
    const author = { name: 'ali', avatarUrl: '', user: { login: 'ali' } }
    const nodes = names.map((name) => ({ name, target: { committedDate: '2026-11-01T00:00:00Z', author } }))
    return {
      data: { repository: { defaultBranchRef: { name: 'main' }, refs: { totalCount: total, nodes } } },
      errors: [],
    }
  },
}))
vi.mock('@/lib/github', async (original) => {
  const real = await original<typeof import('@/lib/github')>()
  const refused = () => Promise.reject(new real.GitHubError('Bad credentials', 'auth'))
  return {
    ...real,
    createGitHub: (token: string) => ({
      token,
      scopes: () => ['repo'],
      rate: () => null,
      query: refused,
      rest: refused,
      restKept: refused,
      probe: async () => 'failed',
      request: (_text: string, variables: Record<string, unknown> = {}) => {
        if (!('query' in variables)) return refused()
        // The first list: two of 150 branches.
        if (variables.query === null) return Promise.resolve(refs(['main', 'docs'], 150))
        return new Promise((resolve, reject) =>
          searches.push({
            text: variables.query as string,
            answer: (names) => resolve(refs(names)),
            fail: () => reject(new real.GitHubError('Network error', 'network')),
          }),
        )
      },
    }),
  }
})

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const DEBOUNCE = 250

let wrapper: VueWrapper | null = null

beforeAll(async () => {
  i18n.global.locale.value = 'en'
  settings.workspaces = [
    { id: 'ws', name: 'acme', token: 't', sources: [{ kind: 'org', name: 'acme' }], views: [], pinned: [] },
  ]
  settings.activeWorkspaceId = 'ws'
  await nextTick()
  expect(client.value).not.toBeNull()
  // The compare page of acme/web, whose branches load from GitHub.
  showCompare({ repo: 'acme/web', base: 'main', head: null })
  await vi.waitFor(() => expect(branches.value).toMatchObject({ repo: 'acme/web', complete: false }))
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  searches.length = 0
})

function picker() {
  wrapper = mount(BranchPicker, { props: { which: 'head' }, global: { plugins: [i18n] } })
  return wrapper
}
const listedBranches = () => wrapper!.findAll('li button bdi').map((name) => name.text())
const typed = async (text: string) => wrapper!.get('input').setValue(text)

describe('searching the branches', () => {
  it('keeps the last answer when an earlier search for the same name fails after it', async () => {
    picker()
    // The head's picker leaves out main, the base.
    expect(listedBranches()).toEqual(['docs'])
    await typed('feat')
    await pause(DEBOUNCE + 50)
    // The reader clears the field and types the same again: a second search goes out while the first is still out.
    await typed('')
    await typed('feat')
    await pause(DEBOUNCE + 50)
    expect(searches.map((search) => search.text)).toEqual(['feat', 'feat'])
    searches[1].answer(['feat/new'])
    await flushPromises()
    expect(listedBranches()).toEqual(['feat/new'])
    searches[0].fail()
    await flushPromises()
    expect(listedBranches()).toEqual(['feat/new'])
    expect(wrapper!.text()).not.toContain("Couldn't look through every branch.")
  })
})
