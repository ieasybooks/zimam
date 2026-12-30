import { describe, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'

// The page open, by its key.
const open = ref<string | null>('acme/web#1')
vi.mock('@/stores/view', () => ({ openSubjectKey: open }))

const { isRendered, showRendered } = await import('@/components/pull/rendered')

describe('files shown rendered', () => {
  it('are picked file by file, and forgotten once another pull request opens', async () => {
    showRendered('README.md', true)
    showRendered('logo.svg', true)
    showRendered('logo.svg', false)
    expect([isRendered('README.md'), isRendered('logo.svg')]).toEqual([true, false])
    open.value = 'acme/web#2'
    await nextTick()
    expect(isRendered('README.md')).toBe(false)
  })
})
