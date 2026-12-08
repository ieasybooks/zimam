import { mount } from '@vue/test-utils'
import { afterAll, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick, ref } from 'vue'

import { useKeys } from '@/components/keys'
import { columnOpen } from '@/components/pull/column'
import { sheetOpen, showPart, toggleColumn } from '@/components/pull/parts'
import { commitsOnScreen } from '@/stores/pull'
import { stackOnScreen } from '@/stores/stack'
import { large } from '@/stores/ui'
import { openPull, pullPart } from '@/stores/view'

// jsdom has no media queries.
vi.hoisted(() => {
  globalThis.matchMedia = () => ({ matches: true, addEventListener: () => {} }) as unknown as MediaQueryList
})

afterAll(() => {
  openPull.value = null
})

it("tells the stack it's on screen while its part is, in the column or on a phone in the sheet", async () => {
  // A pull request the address opens on its stack, before its page is read.
  openPull.value = { repo: 'acme/web', number: 1 }
  large.value = true
  showPart('stack')
  await nextTick()
  expect(stackOnScreen.value).toBe(true)
  columnOpen.value = false
  await nextTick()
  expect(stackOnScreen.value).toBe(false)

  large.value = false
  showPart('stack')
  await nextTick()
  expect(stackOnScreen.value).toBe(true)
  pullPart.value = 'files'
  await nextTick()
  expect(stackOnScreen.value).toBe(false)
  sheetOpen.value = false
})

it("tells the commits list it's on screen while its part is", async () => {
  openPull.value = { repo: 'acme/web', number: 1 }
  large.value = true
  showPart('commits')
  await nextTick()
  expect(commitsOnScreen.value).toBe(true)
  pullPart.value = 'files'
  await nextTick()
  expect(commitsOnScreen.value).toBe(false)
})

// The command key and b, pressed where `target` is.
const press = (target: Element) => {
  const event = new KeyboardEvent('keydown', { key: 'b', code: 'KeyB', ctrlKey: true, bubbles: true, cancelable: true })
  target.dispatchEvent(event)
  return event.defaultPrevented
}

it('opens and hides the column with the command key and b, at each press, and in the sheet, a dialog, too', () => {
  const sheet = document.createElement('div')
  sheet.setAttribute('role', 'dialog')
  const inSheet = sheet.appendChild(document.createElement('button'))
  document.body.append(sheet)
  const part = mount(
    defineComponent(() => {
      useKeys({ column: toggleColumn }, { root: ref(sheet) })
      return () => h('div')
    }),
    { attachTo: document.body },
  )
  large.value = true
  columnOpen.value = true
  expect([press(document.body), columnOpen.value]).toEqual([true, false])
  expect([press(document.body), columnOpen.value]).toEqual([true, true])
  large.value = false
  sheetOpen.value = true
  expect([press(inSheet), sheetOpen.value]).toEqual([true, false])
  part.unmount()
  sheet.remove()
})
