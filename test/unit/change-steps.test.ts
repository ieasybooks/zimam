import { describe, expect, it } from 'vitest'

import { changeTo } from '@/components/pull/steps'

// Three files' changes in reading order. The second file is being read: its first change is above where the lines
// start, its second just past it, its third further down. The others aren't laid out, so where they show isn't known.
const CHANGES = [
  { file: 0, y: null },
  { file: 0, y: null },
  { file: 1, y: -300 },
  { file: 1, y: 2 },
  { file: 1, y: 400 },
  { file: 2, y: null },
]

describe('the change keys', () => {
  it('go from where the lines start, to the next change below it or the last above', () => {
    expect(changeTo(1, CHANGES, 1, null)).toBe(4)
    expect(changeTo(-1, CHANGES, 1, null)).toBe(2)
  })

  it('go on to the next file’s first change, or back to the last file’s last, past the file being read', () => {
    const above = CHANGES.map((change) => (change.file === 1 ? { ...change, y: -500 } : change))
    expect(changeTo(1, above, 1, null)).toBe(5)
    const below = CHANGES.map((change) => (change.file === 1 ? { ...change, y: 500 } : change))
    expect(changeTo(-1, below, 1, null)).toBe(1)
  })

  it('go from the change they last went to while it’s in sight, one change at a time', () => {
    // Brought to the middle, the change is still below where the lines start: the next is the one after it.
    expect(changeTo(1, CHANGES, 1, 4)).toBe(5)
    expect(changeTo(-1, CHANGES, 1, 4)).toBe(3)
    expect(changeTo(-1, CHANGES, 1, 3)).toBe(2)
  })

  it('stay at either end', () => {
    expect(changeTo(1, CHANGES, 1, 5)).toBeNull()
    expect(changeTo(-1, CHANGES, 1, 0)).toBeNull()
    expect(changeTo(1, [], 0, null)).toBeNull()
  })
})
