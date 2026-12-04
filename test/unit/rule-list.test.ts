import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import RuleList from '@/components/RuleList.vue'
import { i18n } from '@/locale'
import { repos } from '@/stores/data'
import { putRule } from '@/stores/rules'
import { settings } from '@/stores/settings'
import type { Repo } from '@/types'

// jsdom has no media queries, nor scrolling.
vi.hoisted(() => {
  globalThis.matchMedia = () => ({ matches: true, addEventListener: () => {} }) as unknown as MediaQueryList
  Element.prototype.scrollIntoView = () => {}
})

// Nuxt UI's components need its Vite plugin. Plain stand-ins do here: a button with its label, a field that holds what's
// typed, and a menu as the browser's own, of the items it lists.
vi.mock('@nuxt/ui/components/Button.vue', async () => {
  const vue = await import('vue')
  return {
    default: vue.defineComponent({
      props: { label: { type: String, default: undefined } },
      setup: (props) => () => vue.h('button', { type: 'button' }, props.label),
    }),
  }
})
vi.mock('@nuxt/ui/components/Input.vue', async () => {
  const vue = await import('vue')
  return {
    default: vue.defineComponent({
      props: { modelValue: { type: String, default: '' } },
      emits: ['update:modelValue'],
      setup:
        (props, { emit }) =>
        () =>
          vue.h('input', {
            value: props.modelValue,
            onInput: (event: Event) => emit('update:modelValue', (event.target as HTMLInputElement).value),
          }),
    }),
  }
})
vi.mock('@nuxt/ui/components/Select.vue', async () => {
  const vue = await import('vue')
  return {
    default: vue.defineComponent({
      props: { modelValue: { type: String, default: '' }, items: { type: Array, default: () => [] } },
      emits: ['update:modelValue'],
      setup:
        (props, { emit }) =>
        () =>
          vue.h(
            'select',
            {
              role: 'combobox',
              value: props.modelValue,
              onChange: (event: Event) => emit('update:modelValue', (event.target as HTMLSelectElement).value),
            },
            (props.items.flat() as { value?: string; label: string }[])
              .filter((item) => item.value !== undefined)
              .map((item) =>
                vue.h('option', { value: item.value, selected: item.value === props.modelValue }, item.label),
              ),
          ),
    }),
  }
})
vi.mock('@nuxt/ui/components/Icon.vue', async () => {
  const vue = await import('vue')
  return { default: vue.defineComponent({ setup: () => () => vue.h('span') }) }
})
vi.mock('@nuxt/ui/components/Tooltip.vue', async () => {
  const vue = await import('vue')
  return {
    default: vue.defineComponent({
      setup:
        (_props, { slots }) =>
        () =>
          vue.h('span', slots.default?.()),
    }),
  }
})

enableAutoUnmount(afterEach)

function shown() {
  i18n.global.locale.value = 'en'
  return mount(RuleList, { global: { plugins: [i18n] }, attachTo: document.body })
}
type List = ReturnType<typeof shown>
const rows = (wrapper: List) =>
  wrapper
    .findAll('li')
    .map((row) => [
      row.find('bdi').text(),
      ...row.findAll('select').map((select) => (select.element as HTMLSelectElement).selectedOptions[0]?.text),
    ])
async function add(wrapper: List, pattern: string, does?: string, where?: string) {
  await wrapper.find('form input').setValue(pattern)
  const [doesBox, whereBox] = wrapper.findAll('form select')
  if (does) await doesBox.setValue(does)
  if (where) await whereBox.setValue(where)
  await wrapper.find('form').trigger('submit')
  await flushPromises()
}
const status = (wrapper: List) => wrapper.find('[role="status"]').text()

beforeEach(() => {
  settings.rules = []
  repos.value = new Map([['R1', { id: 'R1', fullName: 'acme/web' } as Repo]])
  document.body.innerHTML = ''
})

describe('Settings’ rules', () => {
  it('adds one by its pattern, a bare extension as every file of that type, and keeps the keyboard on the pattern', async () => {
    const wrapper = shown()
    await add(wrapper, '.md')
    expect(settings.rules).toEqual([
      { id: expect.any(String), kind: 'lines', pattern: '*.md', repo: null, value: 'wrap' },
    ])
    expect(rows(wrapper)).toEqual([['*.md', 'Wrap long lines', 'Every repository']])
    expect(document.activeElement).toBe(wrapper.find('form input').element)
    await add(wrapper, '.txt')
    expect(wrapper.findAll('li').map((row) => row.classes().includes('bg-primary/10'))).toEqual([false, true])
  })

  it('says a pattern isn’t one, and adds nothing', async () => {
    const wrapper = shown()
    await add(wrapper, '[z-a]')
    expect(settings.rules).toEqual([])
    expect(wrapper.text()).toContain("Write a pattern, like *.vue, docs/** or a file's path")
  })

  it('shows patterns as they’re kept, the backslashes that keep signs as they are too', () => {
    putRule({ kind: 'area', pattern: 'app/blog/\\[slug\\]/**', repo: 'acme/web', value: 'frontend' })
    expect(rows(shown())[0][0]).toBe('app/blog/\\[slug\\]/**')
  })

  it('offers each of the workspace’s repositories once, whatever its case', () => {
    putRule({ kind: 'lines', pattern: '*.md', repo: 'Acme/Web', value: 'wrap' })
    putRule({ kind: 'lines', pattern: '*.txt', repo: 'acme/api', value: 'wrap' })
    const options = shown()
      .findAll('form select')[1]
      .findAll('option')
      .map((option) => option.text())
    expect(options).toEqual(['Every repository', 'acme/api', 'acme/web'])
  })

  it('says when a rule changed to say what another said takes its place, and Undo brings both back', async () => {
    putRule({ kind: 'lines', pattern: '*.md', repo: null, value: 'wrap' })
    putRule({ kind: 'lines', pattern: '*.md', repo: 'acme/web', value: 'scroll' })
    const wrapper = shown()
    await wrapper.findAll('li')[1].findAll('select')[1].setValue('*')
    await flushPromises()
    expect(rows(wrapper)).toEqual([['*.md', 'Scroll long lines', 'Every repository']])
    expect(status(wrapper)).toBe('Replaced your other rule for all ⁦.md⁩ files, in every repository. Undo')
    await wrapper.find('[role="status"] button').trigger('click')
    await flushPromises()
    expect(rows(wrapper)).toEqual([
      ['*.md', 'Wrap long lines', 'Every repository'],
      ['*.md', 'Scroll long lines', 'acme/web'],
    ])
    expect(status(wrapper)).toBe('')
    expect(document.activeElement).toBe(wrapper.findAll('li')[1].find('select').element)
  })

  it('says when a rule added for the same files and where takes another’s place, and not when it says the same', async () => {
    putRule({ kind: 'lines', pattern: '*.md', repo: 'acme/web', value: 'scroll' })
    const wrapper = shown()
    await add(wrapper, '*.md', 'lines:scroll', 'acme/web')
    expect(status(wrapper)).toBe('')
    await add(wrapper, '*.md', 'lines:wrap', 'acme/web')
    expect(rows(wrapper)).toEqual([['*.md', 'Wrap long lines', 'acme/web']])
    expect(status(wrapper)).toBe('Replaced your other rule for all ⁦.md⁩ files, in ⁦acme/web⁩. Undo')
  })

  it('names each rule’s Remove by what it does and where, as rules can share a pattern', () => {
    putRule({ kind: 'lines', pattern: '*.md', repo: null, value: 'wrap' })
    putRule({ kind: 'generated', pattern: '*.md', repo: 'acme/web', value: true })
    expect(
      shown()
        .findAll('li button')
        .map((button) => button.attributes('aria-label')),
    ).toEqual([
      'Remove the rule for *.md: Wrap long lines, in every repository',
      'Remove the rule for *.md: Generated, in ⁦acme/web⁩',
    ])
  })

  it('keeps the keyboard on the next rule after one goes, the one before after the last, or on the pattern', async () => {
    putRule({ kind: 'lines', pattern: '*.md', repo: null, value: 'wrap' })
    putRule({ kind: 'lines', pattern: '*.txt', repo: null, value: 'wrap' })
    putRule({ kind: 'lines', pattern: '*.css', repo: null, value: 'wrap' })
    const wrapper = shown()
    const remove = async (row: number) => {
      await wrapper.findAll('li')[row].find('button').trigger('click')
      await flushPromises()
    }
    await remove(0)
    expect(rows(wrapper).map((row) => row[0])).toEqual(['*.txt', '*.css'])
    expect(document.activeElement).toBe(wrapper.findAll('li')[0].find('button').element)
    await remove(1)
    expect(document.activeElement).toBe(wrapper.findAll('li')[0].find('button').element)
    await remove(0)
    expect(document.activeElement).toBe(wrapper.find('form input').element)
  })
})
