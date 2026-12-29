import { describe, expect, it, vi } from 'vitest'

import {
  arrowsOf,
  diffFiles,
  GAP_STEP,
  revealed,
  splitRows,
  visibleBlocks,
  WORDS_MAX_EDITS,
  WORDS_MAX_MS,
  type Block,
  type Line,
} from '@/lib/diff'

const kinds = (lines: Line[]) => lines.map((line) => `${line.kind[0]}${line.old ?? ''}:${line.new ?? ''}`)
const text = (words: string[]) => words.join(' ')
/** What each line of a one-line change marks as changed in it, or null when it shows whole. */
const marks = (old: string, next: string) =>
  diffFiles({ old: `${old}\n`, new: `${next}\n` }).lines.map(
    (line) => line.words?.map((span) => line.text.slice(span.from, span.to)) ?? null,
  )

describe('diffFiles', () => {
  it('numbers each side, and counts and finds the changes', () => {
    const diff = diffFiles({ old: 'a\nb\nc\nd\n', new: 'a\nB\nc\nd\ne\n' })
    expect(kinds(diff.lines)).toEqual(['s1:1', 'd2:', 'a:2', 's3:3', 's4:4', 'a:5'])
    expect(diff.changes).toEqual([1, 5])
    expect([diff.additions, diff.deletions]).toEqual([2, 1])
  })

  it('shows a new file as all added and a removed one as all removed', () => {
    expect(kinds(diffFiles({ old: null, new: 'x\ny' }).lines)).toEqual(['a:1', 'a:2'])
    expect(kinds(diffFiles({ old: 'x\ny', new: null }).lines)).toEqual(['d1:', 'd2:'])
  })

  it('can leave out changes in whitespace alone', () => {
    const old = 'if (a) {\n  go()\n}\n'
    const next = 'if (a) {\n    go()\n}\n'
    expect(diffFiles({ old, new: next }).changes).toHaveLength(1)
    expect(diffFiles({ old, new: next, ignoreSpace: true }).changes).toEqual([])
  })

  it('marks the words that changed in a changed line', () => {
    expect(marks('const width = 10', 'const width = 12')).toEqual([['10'], ['12']])
  })

  it('marks words in a file for a tenth of a second at most, and shows its other changed lines whole', () => {
    // Each read of the clock, once as the file starts and once before each line it marks, comes later.
    let clock = 0
    const now = vi.spyOn(performance, 'now').mockImplementation(() => (clock += WORDS_MAX_MS * 0.4))
    const { lines } = diffFiles({ old: 'a 1\nx\nb 1\nx\nc 1\nx\nd 1\n', new: 'a 2\nx\nb 2\nx\nc 2\nx\nd 2\n' })
    now.mockRestore()
    const marked = lines.filter((line) => line.kind !== 'same').map((line) => line.words !== null)
    expect(marked).toEqual([true, true, true, true, false, false, false, false])
  })

  describe('on long lines', () => {
    // A paragraph of thousands of characters, no two of its words alike.
    const words = Array.from({ length: WORDS_MAX_EDITS + 200 }, (_, index) => `word${index}`)
    // The paragraph with words 100 up to `end` rewritten: each is removed and added, twice the edits a word diff looks
    // through.
    const end = 100 + WORDS_MAX_EDITS
    const rewritten = words.map((word, index) => (index >= 100 && index < end ? `new${index}` : word))

    it('marks the words that changed', () => {
      expect(marks(text(words), text(words.with(40, 'changed').with(250, 'again')))).toEqual([
        ['word40', 'word250'],
        ['changed', 'again'],
      ])
    })

    it('marks a stretch rewritten past what a word diff looks through as one, between what the lines share', () => {
      expect(marks(text(words), text(rewritten))).toEqual([
        [text(words.slice(100, end))],
        [text(rewritten.slice(100, end))],
      ])
    })

    it('marks what a line gained after punctuation from where it goes on', () => {
      const old = '<% set_meta_tags('
      expect(marks(old, `${old}${text(words)}) %>`)).toEqual([[], [`${text(words)}) %>`]])
    })

    // Words and characters that start alike, or end alike, as a reader sees them: each a word or one character.
    const startAlike = [
      ['كتابٌ', 'كتبٌ'],
      ['كتابٌ', 'كتابٍ'],
      ['كَتَبَ', 'كَتَمَ'],
      ['foo_bar', 'foo_baz'],
      ['𝐚𝐛', '𝐚𝐜'],
      ['😀', '😃'],
      ['❤️', '❤︎'],
      ['👍🏽', '👍🏻'],
      ['👩‍💻', '👩‍🔬'],
      ['🇺🇸', '🇺🇦'],
    ]
    const endAlike = [
      ['x_foo', 'y_foo'],
      ['-foo', 'xfoo'],
      ['a\u0301', 'e\u0301'],
      ['🔥', '🤥'],
      ['❤️', '☀️'],
      ['👍🏽', '👎🏽'],
      ['👨‍💻', '👩‍💻'],
      ['🇦🇺', '🇪🇺'],
    ]

    it('keeps that stretch to whole words in any script, and to whole characters, at its start and its end', () => {
      for (const [at, pairs] of [
        [100, startAlike],
        [end, endAlike],
      ] as const) {
        for (const [was, now] of pairs) {
          const old = [...words.slice(0, at), was, ...words.slice(at)]
          const edited = [...rewritten.slice(0, at), now, ...rewritten.slice(at)]
          expect(marks(text(old), text(edited))).toEqual([
            [text(old.slice(100, end + 1))],
            [text(edited.slice(100, end + 1))],
          ])
        }
      }
    })

    it("doesn't start that stretch inside a word that only one of the lines has whole", () => {
      const tail = text(words)
      expect(marks('const x = foo', `const x = foobar ${tail}`)).toEqual([['foo'], [`foobar ${tail}`]])
    })

    it('shows lines whole that share under 40% of the shorter one', () => {
      const shouted = words.map((word, index) => (index < 50 ? word : word.toUpperCase()))
      expect(marks(text(words), text(shouted))).toEqual([null, null])
    })

    it('shows lines whole that share only part of a run of spaces', () => {
      expect(marks('  >', `      d="M76 ${text(words)}"`)).toEqual([null, null])
    })
  })

  it('shows a line facing an empty one whole', () => {
    expect(marks('', 'const width = 12')).toEqual([null, null])
    expect(marks('const width = 10', '')).toEqual([null, null])
  })

  it('shows a change to the line end after the last line, and marks the side without one', () => {
    const removed = diffFiles({ old: 'hello\n', new: 'hello', ignoreSpace: false })
    expect(kinds(removed.lines)).toEqual(['d1:', 'a:1'])
    expect([removed.additions, removed.deletions, removed.changes]).toEqual([1, 1, [0]])
    expect(removed.lines.map((line) => [line.text, line.noEnd])).toEqual([
      ['hello', undefined],
      ['hello', true],
    ])
    const added = diffFiles({ old: 'a\nhello', new: 'a\nhello\n' })
    expect(kinds(added.lines)).toEqual(['s1:1', 'd2:', 'a:2'])
    expect(added.lines.map((line) => line.noEnd)).toEqual([undefined, true, undefined])
  })

  it('marks only changed last lines without a line end, and ignores the line end with white space', () => {
    expect(diffFiles({ old: 'a\nb', new: 'a\nb' }).lines.some((line) => line.noEnd)).toBe(false)
    const changed = diffFiles({ old: 'a\nb', new: 'a\nc' })
    expect(changed.lines.map((line) => [line.kind, line.text, line.noEnd])).toEqual([
      ['same', 'a', undefined],
      ['del', 'b', true],
      ['add', 'c', true],
    ])
    expect(diffFiles({ old: 'hello\n', new: 'hello', ignoreSpace: true }).changes).toEqual([])
    expect(diffFiles({ old: '', new: '' }).lines).toEqual([])
  })

  it('counts a line end removed since the last visit as new', () => {
    const diff = diffFiles({ old: 'hello\n', new: 'hello', visited: 'hello\n' })
    expect(diff.lines.find((line) => line.kind === 'add')?.seen).toBe(false)
  })

  it('shows lines without their Windows line end, but a change of line ends still shows', () => {
    const same = diffFiles({ old: 'a\r\nb\r\n', new: 'a\r\nc\r\n' })
    expect(same.lines.map((line) => line.text)).toEqual(['a', 'b', 'c'])
    expect(diffFiles({ old: 'a\r\n', new: 'a\n' }).changes).toHaveLength(1)
  })

  describe('since the last visit', () => {
    const old = 'one\ntwo\nthree\n'
    const visited = 'one\nTWO\nthree\n'
    const next = 'one\nTWO\nthree\nfour\n'

    it('says nothing without a visit', () => {
      expect(diffFiles({ old, new: next }).lines.map((line) => line.seen)).toEqual([null, null, null, null, null])
    })

    it('marks the changes the last visit already had as seen, and the rest as new', () => {
      const seen = diffFiles({ old, new: next, visited }).lines.map((line) => [line.text, line.seen])
      expect(seen).toEqual([
        ['one', null],
        ['two', true],
        ['TWO', true],
        ['three', null],
        ['four', false],
      ])
    })

    it('counts every line added as new when the file wasn’t there then, and its old lines as already gone', () => {
      const lines = diffFiles({ old, new: next, visited: null }).lines.filter((line) => line.kind !== 'same')
      expect(lines.map((line) => [line.kind, line.seen])).toEqual([
        ['del', true],
        ['add', false],
        ['add', false],
      ])
    })
  })
})

const range = (from: number, to: number) => Array.from({ length: to - from }, (_, index) => from + index)
// Blocks as [from, to], and a gap's bar too: its id, and its fold where it has one.
const shape = (blocks: Block[]) =>
  blocks.map((block) =>
    block.kind === 'gap'
      ? [block.from, block.to, block.id, ...(block.fold ? [block.fold] : [])]
      : [block.from, block.to],
  )

describe('visibleBlocks', () => {
  const lines = Array.from({ length: 20 }, (_, index) => `line ${index}`)
  const diff = diffFiles({ old: lines.join('\n'), new: lines.with(10, 'changed').join('\n') })

  it('shows each change with the lines around it, and folds the rest, each fold with its bar', () => {
    const blocks = visibleBlocks(diff, 2, {})
    expect(shape(blocks)).toEqual([
      [0, 8, 0, { from: 0, to: 8, shown: 0 }],
      [8, 14],
      [14, 21, 14, { from: 14, to: 21, shown: 0 }],
    ])
    expect(blocks.flatMap((block) => (block.kind === 'gap' ? [[block.first, block.last]] : []))).toEqual([
      [true, false],
      [false, true],
    ])
  })

  it('shows an anchor with the same lines around it, and lines unfolded by hand alone', () => {
    const blocks = visibleBlocks(diff, 2, { anchors: [1], open: [19] })
    expect(blocks.filter((block) => block.kind === 'lines').map((block) => [block.from, block.to])).toEqual([
      [0, 4],
      [8, 14],
      [19, 20],
    ])
  })

  it("keeps a fold's bar, with how many of its lines show, as they show from either end and fold back", () => {
    expect(shape(visibleBlocks(diff, 2, { open: [...range(14, 17), 20] }))).toEqual([
      [0, 8, 0, { from: 0, to: 8, shown: 0 }],
      [8, 17],
      [17, 20, 14, { from: 14, to: 21, shown: 4 }],
      [20, 21],
    ])
  })

  it('keeps the bar of a fold shown whole, a gap of no lines at its top', () => {
    expect(shape(visibleBlocks(diff, 2, { open: range(0, 8) }))).toEqual([
      [0, 0, 0, { from: 0, to: 8, shown: 8 }],
      [0, 14],
      [14, 21, 14, { from: 14, to: 21, shown: 0 }],
    ])
  })

  it('gives a fold to its first gap alone, should lines in its middle show', () => {
    expect(shape(visibleBlocks(diff, 2, { open: [17] }))).toEqual([
      [0, 8, 0, { from: 0, to: 8, shown: 0 }],
      [8, 14],
      [14, 17, 14, { from: 14, to: 21, shown: 1 }],
      [17, 18],
      [18, 21, 18],
    ])
  })
})

describe('a gap of folded lines', () => {
  const gap = { from: 10, to: 10 + GAP_STEP * 3, first: false, last: false, id: 10 }

  it('shows a step of lines below the change above it, a step above the change below it, or all', () => {
    expect(revealed(gap, 'below')).toEqual({ from: 10, to: 10 + GAP_STEP })
    expect(revealed(gap, 'above')).toEqual({ from: 10 + GAP_STEP * 2, to: 10 + GAP_STEP * 3 })
    expect(revealed(gap, 'all')).toEqual({ from: 10, to: 10 + GAP_STEP * 3 })
  })

  it('has an arrow toward each change next to it, and none when a step would show it all', () => {
    expect(arrowsOf(gap)).toEqual(['below', 'above'])
    expect(arrowsOf({ ...gap, first: true })).toEqual(['above'])
    expect(arrowsOf({ ...gap, last: true })).toEqual(['below'])
    expect(arrowsOf({ ...gap, to: 10 + GAP_STEP })).toEqual([])
  })
})

describe('splitRows', () => {
  it('pairs removed lines with added ones, and knows where each came from', () => {
    const { lines } = diffFiles({ old: 'a\nb\nc\n', new: 'a\nB\nC\nD\n' })
    const rows = splitRows(lines, 0, lines.length)
    expect(rows.map((row) => [row.left?.text ?? null, row.right?.text ?? null, row.leftAt, row.rightAt])).toEqual([
      ['a', 'a', 0, 0],
      ['b', 'B', 1, 3],
      ['c', 'C', 2, 4],
      [null, 'D', null, 5],
    ])
  })

  it('gives lines kept apart, as moved ones, rows of their own, and pairs the rest without them', () => {
    const { lines } = diffFiles({ old: 'x\na\nb\nc\n', new: 'x\nB\nC\nD\n' })
    const rows = splitRows(lines, 0, lines.length, new Set([5, 2]))
    expect(rows.map((row) => [row.left?.text ?? null, row.right?.text ?? null, row.start])).toEqual([
      ['x', 'x', false],
      ['a', 'B', true],
      ['b', null, false],
      [null, 'C', false],
      ['c', 'D', false],
    ])
  })
})
