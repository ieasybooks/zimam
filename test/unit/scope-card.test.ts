import { enableAutoUnmount, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'

import type { Commit } from '@/lib/commits'

// Nuxt UI's components need its Vite plugin, and the commit's author, date and ID read more than this needs: plain
// stand-ins do here.
const { stand } = vi.hoisted(() => ({
  stand: (tag: string) => async () => {
    const vue = await import('vue')
    return {
      default: vue.defineComponent({
        setup:
          (_, { slots }) =>
          () =>
            vue.h(tag, slots.default?.({ ago: '' })),
      }),
    }
  },
}))
vi.mock('@nuxt/ui/components/Button.vue', stand('button'))
vi.mock('@nuxt/ui/components/Icon.vue', stand('span'))
vi.mock('@nuxt/ui/components/Tooltip.vue', stand('span'))
vi.mock('@/components/CopyText.vue', stand('span'))
vi.mock('@/components/PersonLink.vue', stand('span'))
vi.mock('@/components/TimeAgo.vue', stand('span'))

// The commit shown alone, as the pull request's store holds it.
const scope = ref<{ commits: Commit[]; from: number; to: number; key: string } | null>(null)
const subject = ref<{ commits: Commit[] } | null>(null)
// How many of its oldest commits a very long pull request leaves out.
const earlierCommits = ref(0)
vi.mock('@/stores/pull', () => ({
  commitLink: () => '',
  filesCapped: ref(false),
  filesState: ref('ready'),
  earlierCommits,
  scope,
  showAllChanges: () => {},
  shownTotals: ref({ additions: 1, deletions: 0 }),
  subject,
}))

// jsdom lays nothing out: the message takes as many lines of 20px as a test says, at the width it has, and the browser
// tells of a change in its size, as it does once it starts watching.
let lines = 1
const told: (() => void)[] = []
vi.stubGlobal(
  'ResizeObserver',
  class {
    told: () => void
    constructor(callback: () => void) {
      this.told = callback
    }
    observe() {
      told.push(this.told)
      queueMicrotask(this.told)
    }
    disconnect() {
      told.splice(told.indexOf(this.told), 1)
    }
  },
)
const style = getComputedStyle
vi.stubGlobal('getComputedStyle', (el: Element) => Object.assign(style(el), { lineHeight: '20px' }))
Object.defineProperty(HTMLParagraphElement.prototype, 'scrollHeight', { get: () => lines * 20, configurable: true })
// The page's fonts, which tell once one loads.
Object.defineProperty(document, 'fonts', { value: new EventTarget(), configurable: true })

const { default: ScopeCard } = await import('@/components/pull/ScopeCard.vue')
const { i18n } = await import('@/locale')

// A paragraph of 443 characters: four lines on a wide screen, nine on a phone.
const PARAGRAPH = `Each tool had its own four running slots, so the server could run eight jobs at once. ${'The tools now share four slots. '.repeat(11)}`
const commit = (body: string, oid = 'a') =>
  ({ oid, short: oid, headline: 'Share four running jobs across the tools', body, at: '' }) as Commit
function show(each: Commit) {
  subject.value = { commits: [each] }
  scope.value = { commits: [each], from: 0, to: 0, key: each.oid }
}
const flush = async () => {
  await nextTick()
  await new Promise((resolve) => setTimeout(resolve))
}
/** The button for the rest of the message, once the message is measured: what it says, or null. */
async function button(card: ReturnType<typeof mount>) {
  await flush()
  const found = card.findAll('button').find((each) => /message|less/.test(each.text()))
  return found?.text() ?? null
}
/** The message's width changes, and it takes this many lines. */
async function relay(taken: number) {
  lines = taken
  for (const each of told) each()
}

enableAutoUnmount(afterEach)
beforeEach(() => (lines = 1))

describe('a commit message shown alone', () => {
  it('has no button for the rest while it shows whole, however long its paragraph', async () => {
    lines = 4
    show(commit(PARAGRAPH))
    expect(PARAGRAPH.length).toBeGreaterThan(400)
    expect(await button(mount(ScopeCard, { global: { plugins: [i18n] } }))).toBeNull()
  })

  it('offers the rest of a message cut after four lines, and takes it back', async () => {
    lines = 6
    show(commit(PARAGRAPH))
    const card = mount(ScopeCard, { global: { plugins: [i18n] } })
    expect(await button(card)).toBe('Show the whole message')
    await card
      .findAll('button')
      .find((each) => each.text() === 'Show the whole message')!
      .trigger('click')
    expect(await button(card)).toBe('Show less')
  })

  it('is measured again as its width changes, as a short message cut on a phone', async () => {
    const short = 'At 320px with 200% text the file row shrank to one character, and the count ran past its panel.'
    lines = 2
    show(commit(short))
    const card = mount(ScopeCard, { global: { plugins: [i18n] } })
    expect(await button(card)).toBeNull()
    await relay(6)
    expect(await button(card)).toBe('Show the whole message')
    await relay(3)
    expect(await button(card)).toBeNull()
  })

  it('is measured again once a font loads, which wraps it anew though its cut height stays', async () => {
    lines = 4
    show(commit(PARAGRAPH))
    const card = mount(ScopeCard, { global: { plugins: [i18n] } })
    expect(await button(card)).toBeNull()
    lines = 5
    document.fonts.dispatchEvent(new Event('loadingdone'))
    expect(await button(card)).toBe('Show the whole message')
  })

  it('is measured again for another commit', async () => {
    lines = 2
    show(commit('A short message.'))
    const card = mount(ScopeCard, { global: { plugins: [i18n] } })
    expect(await button(card)).toBeNull()
    lines = 7
    show(commit(PARAGRAPH, 'b'))
    expect(await button(card)).toBe('Show the whole message')
  })
})

describe('where the commits shown are among all of them', () => {
  it('counts a very long pull request’s commits left out before those listed', async () => {
    const first = commit('', 'c501')
    subject.value = { commits: [first, commit('', 'c502')] }
    scope.value = { commits: [first], from: 0, to: 0, key: 'c501' }
    const card = mount(ScopeCard, { global: { plugins: [i18n] } })
    expect(card.text()).toContain('Commit 1 of 2')
    earlierCommits.value = 500
    await nextTick()
    expect(card.text()).toContain('Commit 501 of 502')
    scope.value = { commits: subject.value.commits, from: 0, to: 1, key: 'c500..c502' }
    await nextTick()
    expect(card.text()).toContain('Commits 501–502 of 502')
    earlierCommits.value = 0
  })
})
