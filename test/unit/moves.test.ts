import { describe, expect, it } from 'vitest'

import { diffFiles, type LineKind } from '@/lib/diff'
import { findMoves, type MoveEnd } from '@/lib/moves'

const text = (...lines: string[]) => `${lines.join('\n')}\n`

// Each file's old and new text, as a pull request changes them.
type Change = Record<string, [old: string | null, next: string | null]>

const end = (at: MoveEnd) => `${at.path} ${at.side} ${at.from}–${at.to}`

/**
 * The moves a change makes: each once, from where it was to where it is, ± when edited. And the words marked in a
 * moved file's line, by its text: null where it has none.
 */
function movesIn(change: Change, ignoreSpace = true) {
  const files = Object.entries(change).map(([path, [old, next]]) => ({
    path,
    diff: diffFiles({ old, new: next, ignoreSpace }),
  }))
  const found = findMoves(files)
  const moves: string[] = []
  for (const { marks } of found.values())
    for (const mark of marks.values())
      if (mark.here.side === 'new' && mark.first)
        moves.push(`${end(mark.other)} → ${end(mark.here)}${mark.changed ? ' ±' : ''}`)
  const marked = (path: string, kind: LineKind, said: string) => {
    const line = found.get(path)!.lines.find((each) => each.kind === kind && each.text === said)!
    return line.words?.map((span) => said.slice(span.from, span.to)) ?? null
  }
  return { found, moves: moves.toSorted(), marked }
}

const TOTAL = [
  'function totalOf(items) {',
  '  let total = 0',
  '  for (const item of items) total += item.price',
  "  console.log('counted', items.length, 'items')",
  '  return total',
  '}',
]
const START = ['import { readFile } from "node:fs/promises"', 'export const settingsPath = "settings.json"']

// Many of one line on both sides, as in a JSON fixture or a test's assertions: each could be the twin of each.
const fixture = (lines: string[]) => text('[', ...lines, '  null', ']')
const EMPTY = Array<string>(1000).fill('  {},')
const calls = (path: string) =>
  Array.from({ length: 1000 }, (_, n) => [`await get("${path}/${n}")`, 'expect(response.status).toBe(200)']).flat()

// Moved lines, each with 3 edited ones after it but the last.
const settings = (edits: number, value: number) =>
  Array.from({ length: edits / 3 + 1 }, (_, n) => [
    `export const setting${n} = readSetting("setting-${n}")`,
    ...(n < edits / 3 ? [1, 2, 3].map((k) => `limits.at${n}x${k} = ${value}`) : []),
  ]).flat()

describe('findMoves', () => {
  it('finds a block moved to another file, and marks each end with the other', () => {
    const { found, moves } = movesIn({
      'cart.ts': [text(...START, ...TOTAL), text(...START)],
      'total.ts': [null, text(...TOTAL)],
    })
    expect(moves).toEqual(['cart.ts old 3–8 → total.ts new 1–6'])

    // Each removed line points to the other end, and only the first carries the label.
    const { marks, diff } = found.get('cart.ts')!
    const removed = [...marks].map(
      ([index, mark]) => `${diff.lines[index].old} → ${end(mark.other)}${mark.first ? ' ⌃' : ''}`,
    )
    expect(removed.toSorted()).toEqual(
      [3, 4, 5, 6, 7, 8].map((line) => `${line} → total.ts new 1–6${line === 3 ? ' ⌃' : ''}`),
    )
  })

  it('finds a block moved within a file', () => {
    const rest = Array.from({ length: 8 }, (_, n) => `export const limit${n} = readLimit("limit-${n}")`)
    expect(movesIn({ 'cart.ts': [text(...TOTAL, ...rest), text(...rest, ...TOTAL)] }).moves).toEqual([
      'cart.ts old 1–6 → cart.ts new 9–14',
    ])
  })

  // Two moves out of one file, with the blank line between the two blocks at the end of one and the start of the other.
  const SHIP = [
    'function shippingOf(order) {',
    '  const zone = zoneOf(order.address)',
    '  return priceTable[zone]',
    '}',
  ]
  const split = (ship: string, total: string): Change => ({
    'all.ts': [text(...TOTAL, '', ...SHIP), null],
    [ship]: [null, text('', ...SHIP)],
    [total]: [null, text(...TOTAL, '')],
  })

  it.each([
    ['ship.ts', 'total.ts', ['all.ts old 1–6 → total.ts new 1–6', 'all.ts old 7–11 → ship.ts new 1–5']],
    ['b-ship.ts', 'a-total.ts', ['all.ts old 1–7 → a-total.ts new 1–7', 'all.ts old 8–11 → b-ship.ts new 2–5']],
  ])(
    'leaves a line two moves both claim to the first file, and keeps the rest of the other: %s, %s',
    (ship, total, found) => {
      expect(movesIn(split(ship, total)).moves).toEqual(found.toSorted())
    },
  )

  it('splits a move around lines another move took, and keeps each piece sure on its own', () => {
    // Q was between P1 and P2, and moved on its own; P1 and P2 moved together, with an edit between them.
    const p1 = ['export const firstLimit = readLimit("first")', 'export const firstTimeout = readTimeout("first")']
    const q = ['export const queueName = process.env.QUEUE_NAME', 'export const queueSize = Number(process.env.SIZE)']
    const p2 = ['export const lastLimit = readLimit("last")', 'export const lastTimeout = readTimeout("last")']
    expect(
      movesIn({
        'a.ts': [text(...p1, ...q, ...p2), null],
        'b.ts': [null, text(...q)],
        'c.ts': [null, text(...p1, '// limits', ...p2)],
      }).moves,
    ).toEqual(['a.ts old 1–2 → c.ts new 1–2', 'a.ts old 3–4 → b.ts new 1–2', 'a.ts old 5–6 → c.ts new 4–5'])
  })

  it('gives the same moves whatever order the files come in', () => {
    const change = split('ship.ts', 'total.ts')
    const reversed = Object.fromEntries(Object.entries(change).toReversed())
    expect(movesIn(reversed).moves).toEqual(movesIn(change).moves)
  })

  it('splits a block whose twin runs part ways, rather than lose it', () => {
    // B is removed twice: once after A, and once before C, with a line kept between. Added as A, B, C with an edit
    // between each, A and B carry on one run and C another, so A–B is one move and C another.
    const a = ['export function cartTotal(cart) {', '  const items = cart.items.filter((item) => item.kept)']
    const b = ['  const total = items.reduce((sum, item) => sum + item.price, 0)', '  const taxed = total * TAX_RATE']
    const c = ['  return Math.round(taxed * 100) / 100', '} // cartTotal']
    const kept = 'export const TAX_RATE = 1.2'
    expect(
      movesIn({
        'cart.ts': [text(...a, ...b, kept, ...b, ...c), text(kept)],
        'total.ts': [null, text(...a, '  // kept items', ...b, '  // rounded', ...c)],
      }).moves,
    ).toEqual(['cart.ts old 1–4 → total.ts new 1–5 ±', 'cart.ts old 8–9 → total.ts new 7–8'])
  })

  it("ends a move before an edit with too little after it to count, as a function's closing brace", () => {
    const edited = TOTAL.with(4, '  return total * 2')
    expect(
      movesIn({ 'a.ts': [text(...START, ...TOTAL), text(...START)], 'b.ts': [null, text(...edited)] }).moves,
    ).toEqual(['a.ts old 3–6 → b.ts new 1–4'])
  })

  it("doesn't join moved lines across a line that stayed", () => {
    const [a, b] = [TOTAL.slice(0, 2), TOTAL.slice(2, 4)]
    const kept = 'export const CURRENCY = "USD"'
    expect(
      movesIn({
        'a.ts': [text(...a, '// totals', ...b), text('// moved out')],
        'b.ts': [text(kept), text(...a, kept, ...b)],
      }).moves,
    ).toEqual(['a.ts old 1–2 → b.ts new 1–2', 'a.ts old 4–5 → b.ts new 4–5'])
  })

  it('leaves out a block too short to be sure of: fewer than 20 letters and digits, or a single line', () => {
    const brief = ['if (ready) {', '  go()', '}']
    expect(
      movesIn({ 'a.ts': [text(...START, ...brief), text(...START)], 'b.ts': [null, text(...brief)] }).moves,
    ).toEqual([])
    const single = 'export const answerToEverything = computeTheAnswer(42)'
    expect(movesIn({ 'a.ts': [text(...START, single), text(...START)], 'b.ts': [null, text(single)] }).moves).toEqual(
      [],
    )
  })

  it("leaves out lines that aren't once on each side: a block copied twice, or one that's still there elsewhere", () => {
    const removed = { 'a.ts': [text(...START, ...TOTAL), text(...START)] } satisfies Change
    expect(movesIn({ ...removed, 'b.ts': [null, text(...TOTAL)], 'c.ts': [null, text(...TOTAL)] }).moves).toEqual([])
    expect(
      movesIn({ ...removed, 'b.ts': [null, text(...TOTAL)], 'kept.ts': [text(...TOTAL), text(...TOTAL)] }).moves,
    ).toEqual([])
  })

  it('joins the pieces of a block edited inside into one move with changes, and marks the edit against its twin', () => {
    const line = '  for (const item of items) total += item.price * item.count'
    const { moves, marked } = movesIn({
      'a.ts': [text(...START, ...TOTAL), text(...START)],
      'b.ts': [null, text(...TOTAL.with(2, line))],
    })
    expect(moves).toEqual(['a.ts old 3–8 → b.ts new 1–6 ±'])
    expect(marked('b.ts', 'add', line)).toEqual([' * item.count'])
    // The lines moved as they were have nothing to mark.
    expect(marked('b.ts', 'add', TOTAL[0])).toBeNull()
  })

  it('splits a block edited in more than 3 lines in a row into two moves', () => {
    const before = [
      'export function shippingOf(order) {',
      '  const weight = order.items.reduce((sum, item) => sum + item.weight, 0)',
      '  const zone = zoneOf(order.address)',
      '  const base = order.express ? 12 : 5',
      '  const extra = weight > 10 ? 3 : 0',
      '  const discount = order.coupon ? 2 : 0',
      '  return priceTable[zone] + base + extra - discount',
      '}',
    ]
    const after = before.map((line, index) => (index >= 2 && index <= 5 ? `${line} // checked` : line))
    expect(
      movesIn({ 'a.ts': [text(...START, ...before), text(...START)], 'b.ts': [null, text(...after)] }).moves,
    ).toEqual(['a.ts old 3–4 → b.ts new 1–2', 'a.ts old 9–10 → b.ts new 7–8'])
  })

  it('takes a move to another indentation as one, but not where indentation means something, as in YAML', () => {
    const steps = ['- name: Install the dependencies', '  run: bun install --frozen-lockfile']
    const nested = steps.map((line) => `    ${line}`)
    const job = ['build:', '  runs-on: ubuntu-latest']
    const change = (ext: string): Change => ({
      [`a.${ext}`]: [text(...job, ...nested), text(...job)],
      [`b.${ext}`]: [null, text(...steps)],
    })
    expect(movesIn(change('ts')).moves).toEqual(['a.ts old 3–4 → b.ts new 1–2'])
    expect(movesIn(change('yml')).moves).toEqual([])
    // Changes in spacing shown: the lines aren't the same.
    expect(movesIn(change('ts'), false).moves).toEqual([])
    // The same indentation in YAML is the same line.
    expect(
      movesIn({ 'a.yml': [text(...job, ...nested), text(...job)], 'b.yml': [null, text('jobs:', ...nested)] }).moves,
    ).toEqual(['a.yml old 3–4 → b.yml new 2–3'])
  })

  it('leaves out the indentation a move changed from the edits it marks', () => {
    const outer = [
      'function loadSettings() {',
      '  const saved = storage.read("settings")',
      '  if (!saved) return { ...defaults }',
      '  const parsed = JSON.parse(saved)',
      '  return { ...defaults, ...parsed }',
      '}',
    ]
    const before = '    if (!saved) return defaults'
    const { moves, marked } = movesIn({
      'a.ts': [
        text('export class Settings {', ...outer.map((line) => `  ${line}`).with(2, before), '}'),
        text('export class Settings {', '}'),
      ],
      'b.ts': [null, text(...outer)],
    })
    expect(moves).toEqual(['a.ts old 2–7 → b.ts new 1–6 ±'])
    expect(marked('b.ts', 'add', outer[2])).toEqual(['{ ...', ' }'])
    expect(marked('a.ts', 'del', before)).toEqual([])
  })

  it('marks a change of indentation inside a move where it counts: in Python, or with white space shown', () => {
    // Sending the receipt left the `if`: an edit as much as a changed word.
    const before = [
      'def finalize_order(order):',
      '    charge_credit_card(order)',
      '    ',
      '    if order.requires_receipt:',
      '        audit_receipt_request(order)',
      '        send_receipt_email(order)',
      '    record_order_completion(order)',
      '    return order.identifier',
    ]
    // And an editor took the spaces off the blank line.
    const after = before.with(2, '').with(5, '    send_receipt_email(order)')
    const change = (ext: string): Change => ({
      [`a.${ext}`]: [text('import os', ...before), text('import os')],
      [`b.${ext}`]: [null, text(...after)],
    })
    for (const ignoreSpace of [true, false]) {
      const { moves, marked } = movesIn(change('py'), ignoreSpace)
      expect(moves).toEqual(['a.py old 2–9 → b.py new 1–8 ±'])
      expect(marked('a.py', 'del', before[5])).toEqual(['        '])
      expect(marked('b.py', 'add', after[5])).toEqual(['    '])
      // A blank line is blank whatever spaces it holds, unless white space is shown.
      expect(marked('a.py', 'del', before[2])).toEqual(ignoreSpace ? null : ['    '])
    }
    expect(movesIn(change('ts'), false).marked('b.ts', 'add', after[5])).toEqual(['    '])
    // Where it doesn't count, the line moved as it was.
    expect(movesIn(change('ts')).moves).toEqual(['a.ts old 2–9 → b.ts new 1–8'])
  })

  it('pairs the rest of a change anew without its moved lines, for its word marks', () => {
    const { moves, marked } = movesIn({
      'a.ts': [text(...START, ...TOTAL, 'const discount = 0.1'), text(...START, 'const discount = 0.2')],
      'b.ts': [null, text(...TOTAL)],
    })
    expect(moves).toEqual(['a.ts old 3–8 → b.ts new 1–6'])
    expect(marked('a.ts', 'del', 'const discount = 0.1')).toEqual(['1'])
    expect(marked('a.ts', 'add', 'const discount = 0.2')).toEqual(['2'])
  })

  it('leaves out the files a move doesn’t touch', () => {
    const { found } = movesIn({
      'cart.ts': [text(...START, ...TOTAL), text(...START)],
      'total.ts': [null, text(...TOTAL)],
      'other.ts': [text('const limit = 10'), text('const limit = 12')],
    })
    expect([...found.keys()].toSorted()).toEqual(['cart.ts', 'total.ts'])
  })

  it('takes a change of line ends alone for no move, with spacing shown', () => {
    const crlf = TOTAL.map((line) => `${line}\r`)
    expect(movesIn({ 'a.ts': [text(...crlf), text(...TOTAL)] }, false).moves).toEqual([])
  })

  it.each([
    [
      'a long run of one line, walked once',
      { 'a.json': [fixture(EMPTY), fixture([])], 'b.json': [fixture([]), fixture(EMPTY)] },
    ],
    [
      'blocks that could each be the twin of any other, joined in time',
      { 'a.test.ts': [text(...calls('/old')), null], 'b.test.ts': [null, text(...calls('/new'))] },
    ],
  ] as [string, Change][])(
    'finds the moves beside many of one line: %s',
    (_, change) => {
      expect(movesIn({ ...change, ...split('ship.ts', 'total.ts') }).moves).toEqual([
        'all.ts old 1–6 → total.ts new 1–6',
        'all.ts old 7–11 → ship.ts new 1–5',
      ])
    },
    // Each takes under a tenth of a second; trying every twin against every twin of the block before took seconds.
    1000,
  )

  it('stops at its budget of steps, showing no moves, where the walk would keep the page busy', () => {
    // The run of `{},` ends at a line the other side has too, so the walk starts again from each of its lines.
    const named = '  {"name": "the first entry of the list"},'
    const { moves } = movesIn({
      'a.json': [fixture([...EMPTY, named]), fixture([])],
      'b.json': [fixture([]), fixture([named, ...EMPTY])],
      ...split('ship.ts', 'total.ts'),
    })
    expect(moves).toEqual([])
  })

  it('marks the words edited in a move only where a change of as many lines would have them: up to 60', () => {
    for (const [edits, marked] of [
      [60, ['20']],
      [63, null],
    ] as const) {
      const found = movesIn({
        'a.ts': [text(...settings(edits, 10)), null],
        'b.ts': [null, text(...settings(edits, 20))],
      })
      expect(found.moves).toEqual([`a.ts old 1–${(edits * 4) / 3 + 1} → b.ts new 1–${(edits * 4) / 3 + 1} ±`])
      expect(found.marked('b.ts', 'add', 'limits.at0x1 = 20')).toEqual(marked)
    }
  })
})
