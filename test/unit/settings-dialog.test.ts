import { mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

import SettingsDialog from '@/components/settings/SettingsDialog.vue'
import { i18n } from '@/locale'
import { deleteWorkspace, reloadWorkspace } from '@/stores/data'
import { settings } from '@/stores/settings'
import { openSettings, phone, settingsTab, ui } from '@/stores/ui'

// jsdom has no media queries: a wide screen, unless a test says it's a phone.
vi.hoisted(() => {
  globalThis.matchMedia = () => ({ matches: false, addEventListener: () => {} }) as unknown as MediaQueryList
})

const { stand } = vi.hoisted(() => ({
  stand: (tag: string) => async () => {
    const vue = await import('vue')
    return {
      default: vue.defineComponent({
        props: { label: { type: String, default: undefined } },
        setup:
          (props, { slots }) =>
          () =>
            vue.h(tag, props.label ?? slots.default?.()),
      }),
    }
  },
}))

// The popup's own content, drawn in place while it's open, named by its title. Reka's focus scope calls the popup's
// handler once it opens, as this does once it's drawn.
vi.mock('@nuxt/ui/components/Modal.vue', async () => {
  const vue = await import('vue')
  return {
    default: vue.defineComponent({
      props: { open: Boolean, title: String, fullscreen: Boolean, content: Object },
      setup: (props, { slots }) => {
        vue.watch(
          () => props.open,
          async (open) => {
            if (!open) return
            await vue.nextTick()
            ;(props.content as { onOpenAutoFocus?: (event: Event) => void } | undefined)?.onOpenAutoFocus?.(
              new Event('focus'),
            )
          },
          { immediate: true },
        )
        return () =>
          props.open
            ? vue.h('div', { role: 'dialog', 'aria-label': props.title, 'data-fullscreen': props.fullscreen }, [
                slots.content?.(),
              ])
            : null
      },
    }),
  }
})
vi.mock('@nuxt/ui/components/Button.vue', stand('button'))
vi.mock('@nuxt/ui/components/FieldGroup.vue', stand('div'))
vi.mock('@nuxt/ui/components/Icon.vue', stand('span'))
vi.mock('@nuxt/ui/components/Input.vue', async () => {
  const vue = await import('vue')
  return {
    default: vue.defineComponent({
      props: { modelValue: String },
      setup: (props) => () => vue.h('input', { value: props.modelValue }),
    }),
  }
})
vi.mock('@nuxt/ui/components/Switch.vue', async () => {
  const vue = await import('vue')
  return {
    default: vue.defineComponent({
      props: { modelValue: Boolean },
      emits: ['update:modelValue'],
      setup:
        (props, { emit }) =>
        () =>
          vue.h('button', {
            role: 'switch',
            'aria-checked': props.modelValue,
            onClick: () => emit('update:modelValue', !props.modelValue),
          }),
    }),
  }
})
vi.mock('@nuxt/ui/composables', () => ({ useToast: () => ({ add: () => {} }) }))
vi.mock('@/components/CodeThemePicker.vue', stand('div'))
vi.mock('@/components/RuleList.vue', stand('div'))
vi.mock('@/stores/data', () => ({ deleteWorkspace: vi.fn(), reloadWorkspace: vi.fn() }))
vi.mock('@/pwa', async () => {
  const vue = await import('vue')
  return { install: vi.fn(), installed: vue.ref(false), installPrompt: vue.ref(null), manualInstall: null }
})

const WORKSPACE = {
  id: 'w1',
  name: 'Vue',
  token: '',
  sources: [{ kind: 'repo' as const, name: 'vuejs/core' }],
  views: [],
  pinned: [],
}

let dialog: VueWrapper | null = null
const show = () => (dialog = mount(SettingsDialog, { attachTo: document.body, global: { plugins: [i18n] } }))
const tabs = () => dialog!.findAll('[role=tab]')
const picked = () => dialog!.find('[role=tab][aria-selected=true]')
const press = async (key: string, held: KeyboardEventInit = {}) => {
  await dialog!.get('[role=tablist]').trigger('keydown', { key, ...held })
  await nextTick()
}
const button = (label: string) =>
  dialog!.findAll('button').find((each) => each.text() === label || each.attributes('aria-label') === label)!

beforeEach(() => {
  settings.locale = 'en'
  settings.workspaces = [structuredClone(WORKSPACE)]
  settings.activeWorkspaceId = 'w1'
  phone.value = false
})
afterEach(() => {
  dialog?.unmount()
  dialog = null
  ui.settingsOpen = false
})

describe('Settings', () => {
  it('opens on the tab asked for, named over its settings, with its tabs down the side', async () => {
    ui.menuOpen = true
    openSettings('pull')
    expect(ui).toMatchObject({ settingsOpen: true, menuOpen: false })
    show()
    await nextTick()
    expect(dialog!.get('[role=tablist]').attributes('aria-orientation')).toBe('vertical')
    expect(tabs().map((tab) => tab.text())).toEqual([
      'General',
      'Lists',
      'Pull requests',
      'Code colors',
      'Rules',
      'Workspace',
    ])
    expect(picked().text()).toBe('Pull requests')
    expect(picked().attributes('tabindex')).toBe('0')
    expect(dialog!.get('[role=tabpanel] h3').text()).toBe('Pull requests')
    expect(dialog!.get('[role=tabpanel]').attributes('aria-labelledby')).toBe(picked().attributes('id'))
    expect(dialog!.text()).toContain('Diff view')
    expect(dialog!.text()).toContain('Phones always show it unified.')
  })

  it('goes from tab to tab with the arrow keys, round from either end, and to the ends with Home and End', async () => {
    openSettings('general')
    show()
    await press('ArrowDown')
    expect(picked().text()).toBe('Lists')
    expect(document.activeElement).toBe(picked().element)
    await press('ArrowUp')
    await press('ArrowUp')
    expect(picked().text()).toBe('Workspace')
    await press('ArrowDown')
    expect(picked().text()).toBe('General')
    await press('End')
    expect(picked().text()).toBe('Workspace')
    await press('Home')
    expect(picked().text()).toBe('General')
    expect(document.activeElement).toBe(picked().element)
    expect(settingsTab.value).toBe('general')
    // Keys that aren't the tabs' own are left alone.
    await press('ArrowRight')
    expect(picked().text()).toBe('General')
  })

  it('lays its tabs across the top on a phone, where the arrows go the way the page reads', async () => {
    phone.value = true
    openSettings('general')
    show()
    expect(dialog!.get('[role=dialog]').attributes('data-fullscreen')).toBe('true')
    expect(dialog!.get('[role=tablist]').attributes('aria-orientation')).toBe('horizontal')
    await press('ArrowRight')
    expect(picked().text()).toBe('Lists')
    await press('ArrowDown')
    expect(picked().text()).toBe('Lists')

    settings.locale = 'ar'
    await nextTick()
    await press('ArrowLeft')
    expect(picked().text()).toBe(i18n.global.t('settings.tabs.pull'))
  })

  it('has a tab for the workspace open, which says its settings are that workspace’s alone', async () => {
    openSettings('workspace')
    show()
    await nextTick()
    expect(dialog!.text()).toContain('Only for “Vue”. The other tabs apply in every workspace.')
    expect(dialog!.text()).toContain('Delete workspace')

    ;(picked().element as HTMLElement).focus()
    settings.workspaces = []
    await nextTick()
    await nextTick()
    expect(tabs().map((tab) => tab.text())).not.toContain('Workspace')
    expect(picked().text()).toBe('General')
    expect(document.activeElement).toBe(picked().element)

    // A workspace coming back, as from a settings file imported on General, leaves General open.
    settings.workspaces = [structuredClone(WORKSPACE)]
    await nextTick()
    expect(tabs().map((tab) => tab.text())).toContain('Workspace')
    expect(picked().text()).toBe('General')
  })

  it('changes a setting as its choice is picked or its switch turned', async () => {
    settings.diffView = 'split'
    openSettings('pull')
    show()
    await nextTick()
    await button('Unified').trigger('click')
    expect(settings.diffView).toBe('unified')

    settings.show.labels = true
    await tabs()[1].trigger('click')
    expect(picked().text()).toBe('Lists')
    await dialog!.get('[role=switch]').trigger('click')
    expect(settings.show.labels).toBe(false)

    settings.theme = 'system'
    await tabs()[0].trigger('click')
    await button('Dark').trigger('click')
    expect(settings.theme).toBe('dark')
  })

  it('renames the workspace open, fetches it again, and deletes it only once that’s confirmed', async () => {
    openSettings('workspace')
    show()
    await nextTick()
    const name = dialog!.get('input')
    expect(dialog!.get(`label[for="${name.attributes('id')}"]`).text()).toBe('Workspace name')
    expect((name.element as HTMLInputElement).value).toBe('Vue')
    ;(name.element as HTMLInputElement).value = 'Vue core'
    await name.trigger('change')
    expect(settings.workspaces[0].name).toBe('Vue core')
    // A name cleared is the first source's, and the field shows it, the second time too.
    for (const time of [1, 2]) {
      ;(name.element as HTMLInputElement).value = ''
      await name.trigger('change')
      expect([time, settings.workspaces[0].name, (name.element as HTMLInputElement).value]).toEqual([
        time,
        'vuejs/core',
        'vuejs/core',
      ])
    }

    await button('Fetch again').trigger('click')
    expect(reloadWorkspace).toHaveBeenCalledOnce()
    expect(ui.settingsOpen).toBe(false)

    ui.settingsOpen = true
    await nextTick()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    await button('Delete').trigger('click')
    expect(confirm).toHaveBeenCalledWith('Delete “vuejs/core”? Its views go with it.')
    expect(deleteWorkspace).not.toHaveBeenCalled()
    expect(ui.settingsOpen).toBe(true)
    confirm.mockReturnValue(true)
    await button('Delete').trigger('click')
    expect(deleteWorkspace).toHaveBeenCalledOnce()
    expect(ui.settingsOpen).toBe(false)
    confirm.mockRestore()
  })

  it('opens with the keyboard on the open tab, and its close button last, outside the tab’s settings', async () => {
    openSettings('pull')
    show()
    await nextTick()
    await nextTick()
    expect(document.activeElement).toBe(picked().element)
    expect(dialog!.get('[role=dialog]').attributes('aria-label')).toBe('Settings')
    // The popup's name is its title's, and shows once.
    expect(dialog!.findAll('h2')).toHaveLength(0)
    const close = button('Close settings')
    expect(dialog!.get('[role=tabpanel]').element.contains(close.element)).toBe(false)
    expect(dialog!.findAll('button').at(-1)!.element).toBe(close.element)
    await close.trigger('click')
    expect(ui.settingsOpen).toBe(false)
    expect(dialog!.find('[role=dialog]').exists()).toBe(false)
  })

  it('leaves the arrows, Home and End held with another key to the browser', async () => {
    openSettings('lists')
    show()
    for (const [key, held] of [
      ['ArrowDown', { metaKey: true }],
      ['Home', { ctrlKey: true }],
      ['End', { shiftKey: true }],
      ['ArrowUp', { altKey: true }],
    ] as const) {
      await press(key, held)
      expect([key, picked().text()]).toEqual([key, 'Lists'])
    }
    phone.value = true
    await nextTick()
    await press('ArrowLeft', { altKey: true })
    expect(picked().text()).toBe('Lists')
  })

  it('opens each tab at its top', async () => {
    openSettings('lists')
    show()
    await nextTick()
    const scroller = dialog!.get('[role=tabpanel] .overflow-y-auto').element as HTMLElement
    scroller.scrollTop = 240
    await tabs()[0].trigger('click')
    expect(scroller.scrollTop).toBe(0)
  })

  it('turns a row’s switch from the row’s name too', async () => {
    settings.show.author = true
    openSettings('lists')
    show()
    await nextTick()
    const name = dialog!.findAll('label').find((label) => label.text() === 'Author')!
    const toggle = dialog!.get(`[role=switch][id="${name.attributes('for')}"]`)
    expect(toggle.attributes('aria-checked')).toBe('true')
    await name.trigger('click')
    expect(settings.show.author).toBe(false)
  })
})
