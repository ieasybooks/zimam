import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { keptNumber } from '@/components/kept'

const positive = (value: number) => value > 0

beforeEach(() => localStorage.clear())
afterEach(() => vi.restoreAllMocks())

describe('a number kept between visits', () => {
  it('comes back, or the fallback when none is or it is not valid', () => {
    expect(keptNumber('k', 5, positive).value.value).toBe(5)
    keptNumber('k', 5, positive).set(7)
    expect(keptNumber('k', 5, positive).value.value).toBe(7)
    keptNumber('k', 5, positive).set(-1)
    expect(keptNumber('k', 5, positive).value.value).toBe(5)
  })

  it('is kept only when asked, as once a drag ends', () => {
    const number = keptNumber('k', 5, positive)
    number.set(7, false)
    expect(number.value.value).toBe(7)
    expect(keptNumber('k', 5, positive).value.value).toBe(5)
  })

  it('still holds while the browser keeps nothing', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('private')
    })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('private')
    })
    const number = keptNumber('k', 5, Number.isFinite)
    expect(number.value.value).toBe(5)
    number.set(7)
    expect(number.value.value).toBe(7)
  })
})
