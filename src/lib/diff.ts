// Zimam's own diff of two whole files, with what the reader saw at their last visit marked.
import { diffArrays, diffWordsWithSpace } from 'diff'

export type LineKind = 'same' | 'add' | 'del'

/** A stretch of a line that changed within it, as character offsets. */
export interface Span {
  from: number
  to: number
}

export interface Line {
  kind: LineKind
  /** Line numbers, from 1, on each side. */
  old: number | null
  new: number | null
  text: string
  /** What changed inside a changed line that has a partner on the other side. */
  words: Span[] | null
  /** For a changed line, once there is a last visit: whether it was already there then. */
  seen: boolean | null
  /** A changed line that is its side's last, without a line end after it. */
  noEnd?: true
  /** A line with a carriage return before its end, as a Windows line end has, which its text leaves out. */
  cr?: true
}

export interface FileDiff {
  /** Every line of the file, old and new interleaved: what's the same, then each change's removed and added lines. */
  lines: Line[]
  /** Where each change starts, as indexes into `lines`. */
  changes: number[]
  additions: number
  deletions: number
  /** Too many changes to diff line by line in time: shown as all removed, then all added. */
  rewritten: boolean
  /** Whether changes in white space alone were left out. */
  ignoreSpace: boolean
}

// Lines keep a Windows line end for the comparison, so a file that only changed its line ends shows as changed, but a
// line's text leaves it out, as the syntax highlighter's lines do. A last line without a line end after it carries a
// mark instead, so adding or removing the file's last line end shows as a change too, as Git shows it.
const NO_END = '\u0000'
const splitLines = (text: string) => {
  const lines = text.split('\n')
  if (lines.at(-1) === '') lines.pop()
  else lines[lines.length - 1] += NO_END
  return lines
}
/** A line's text, and whether a carriage return before its end was left out of it. */
const lineOf = (line: string): Pick<Line, 'text' | 'cr'> => {
  const body = line.endsWith(NO_END) ? line.slice(0, -1) : line
  return body.endsWith('\r') ? { text: body.slice(0, -1), cr: true } : { text: body }
}

// Ignoring white space ignores the last line end too.
export const squeezeSpace = (line: string) => line.replace(NO_END, '').trim().replace(/\s+/g, ' ')

type Op = { kind: LineKind; count: number }

// jsdiff's Myers diff is quadratic in the edit size, so the common start and end are taken off first, and a diff that
// runs too long is given up on.
function lineOps(a: string[], b: string[], ignoreSpace: boolean): Op[] | null {
  const ka = ignoreSpace ? a.map(squeezeSpace) : a
  const kb = ignoreSpace ? b.map(squeezeSpace) : b
  let start = 0
  while (start < ka.length && start < kb.length && ka[start] === kb[start]) start++
  let end = 0
  while (end < ka.length - start && end < kb.length - start && ka[ka.length - 1 - end] === kb[kb.length - 1 - end])
    end++
  const ops: Op[] = []
  if (start) ops.push({ kind: 'same', count: start })
  const middleA = ka.slice(start, ka.length - end)
  const middleB = kb.slice(start, kb.length - end)
  if (middleA.length || middleB.length) {
    const parts = diffArrays(middleA, middleB, { timeout: 1500 })
    if (!parts) return null
    for (const part of parts)
      ops.push({ kind: part.added ? 'add' : part.removed ? 'del' : 'same', count: part.count ?? part.value.length })
  }
  if (end) ops.push({ kind: 'same', count: end })
  return ops
}

/** Which lines of `b` are new against `a`, and which lines of `a` are gone in `b`, by line number. */
function delta(a: string[], b: string[]): { added: Set<number>; removed: Set<number> } | null {
  const ops = lineOps(a, b, false)
  if (!ops) return null
  const added = new Set<number>()
  const removed = new Set<number>()
  let ia = 1
  let ib = 1
  for (const op of ops) {
    for (let index = 0; index < op.count; index++) {
      if (op.kind === 'add') added.add(ib++)
      else if (op.kind === 'del') removed.add(ia++)
      else {
        ia++
        ib++
      }
    }
  }
  return { added, removed }
}

// Word highlights only where they help, in changes of a sensible size.
export const WORDS_MAX_CHANGE = 60
/**
 * The most edits, removed and added, a line's word diff looks through. jsdiff counts a word of Latin letters and
 * digits, or a run of spaces, as one edit, but any other character as one of its own, as each Arabic letter is. Its
 * cost grows with the square of the edits it looks through, not with the line's length, so a paragraph of 10,000
 * characters gives up in a few milliseconds as a short line does.
 */
export const WORDS_MAX_EDITS = 150

const WORD = /[\p{L}\p{M}\p{N}_]/u
const SPACE = /\s/u
const FLAG = /\p{Regional_Indicator}/u
// What carries on the character before it: combining marks and variation selectors, skin tones, joiners, emoji tags.
const EXTEND = /[\p{M}\p{Emoji_Modifier}\u200D\u{E0020}-\u{E007F}]/u
const LOW_SURROGATE = /[\uDC00-\uDFFF]/

/**
 * Whether a mark may start or end at `at`: not inside a character as a reader sees it, however many code units and
 * code points make it, nor inside a word or a run of spaces.
 */
function edge(text: string, at: number) {
  if (at === 0 || at === text.length) return true
  if (LOW_SURROGATE.test(text[at])) return false
  const before = String.fromCodePoint(text.codePointAt(LOW_SURROGATE.test(text[at - 1]) ? at - 2 : at - 1)!)
  const after = String.fromCodePoint(text.codePointAt(at)!)
  if (EXTEND.test(after) || before === '\u200D') return false
  return ![WORD, SPACE, FLAG].some((kind) => kind.test(before) && kind.test(after))
}

/** Two lines as one change in jsdiff's parts, between the start and end they share, each kept to whole words. */
function oneStretch(a: string, b: string) {
  const most = Math.min(a.length, b.length)
  let start = 0
  while (start < most && a[start] === b[start]) start++
  while (start > 0 && !(edge(a, start) && edge(b, start))) start--
  let end = 0
  while (end < most - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++
  while (end > 0 && !(edge(a, a.length - end) && edge(b, b.length - end))) end--
  return [
    { value: a.slice(0, start) },
    { value: a.slice(start, a.length - end), removed: true },
    { value: b.slice(start, b.length - end), added: true },
    { value: a.slice(a.length - end) },
  ].filter((part) => part.value)
}

export function wordSpans(a: string, b: string): [Span[], Span[]] | null {
  // jsdiff gives up past the budget.
  const parts = diffWordsWithSpace(a, b, { maxEditLength: WORDS_MAX_EDITS }) ?? oneStretch(a, b)
  const left: Span[] = []
  const right: Span[] = []
  let ia = 0
  let ib = 0
  let same = 0
  for (const part of parts) {
    const size = part.value.length
    if (part.added) right.push({ from: ib, to: (ib += size) })
    else if (part.removed) left.push({ from: ia, to: (ia += size) })
    else {
      ia += size
      ib += size
      same += size
    }
  }
  // Lines that share almost nothing read better whole, as does a line facing an empty one.
  if (same < Math.min(a.length, b.length) * 0.4 || (!same && a !== b)) return null
  return [left, right]
}

/** A change's removed and added lines that face each other, by index: one of a pair may be missing. */
export type Pair = [del: number | null, add: number | null]
/** Lines kept apart, by index. */
export type Apart = { has(index: number): boolean }

/** A change's removed lines from `at`, then its added ones, by index, and where the change ends. */
export function changeAt(lines: Line[], at: number, to = lines.length) {
  const dels: number[] = []
  const adds: number[] = []
  while (at < to && lines[at].kind === 'del') dels.push(at++)
  while (at < to && lines[at].kind === 'add') adds.push(at++)
  return { dels, adds, end: at }
}

/**
 * How a change's removed and added lines face each other: in order, but for those kept apart, as moved lines, which
 * face nothing.
 */
export function pairsOf(dels: number[], adds: number[], apart?: Apart): Pair[] {
  const pairs: Pair[] = []
  let d = 0
  let a = 0
  while (d < dels.length || a < adds.length) {
    const del = dels[d]
    const add = adds[a]
    if (del !== undefined && (add === undefined || apart?.has(del))) pairs.push([dels[d++], null])
    else if (add !== undefined && (del === undefined || apart?.has(add))) pairs.push([null, adds[a++]])
    else pairs.push([dels[d++], adds[a++]])
  }
  return pairs
}

/**
 * How long marking words may take over one file. Each line's diff is quick, but a file of hundreds of long lines, each
 * changed throughout, would hold the page for seconds; past this, its other changed lines show whole.
 */
export const WORDS_MAX_MS = 100

/**
 * Marks the words that changed in the lines that face each other, in a change of a sensible size, while the clock is
 * before `until`.
 */
export function markWords(lines: Line[], pairs: Pair[], until = Infinity) {
  const sides = [0, 1].map((side) => pairs.filter((pair) => pair[side] !== null).length)
  if (sides.some((count) => count > WORDS_MAX_CHANGE)) return
  for (const [del, add] of pairs) {
    if (del === null || add === null) continue
    if (performance.now() > until) return
    const spans = wordSpans(lines[del].text, lines[add].text)
    if (!spans) continue
    lines[del] = { ...lines[del], words: spans[0] }
    lines[add] = { ...lines[add], words: spans[1] }
  }
}

export interface DiffInput {
  old: string | null
  new: string | null
  ignoreSpace?: boolean
  /** The new side as it was at the last visit: undefined without a visit, null when the file wasn't there then. */
  visited?: string | null
}

export function diffFiles({ old, new: next, ignoreSpace = false, visited }: DiffInput): FileDiff {
  const a = old === null ? [] : splitLines(old)
  const b = next === null ? [] : splitLines(next)
  let ops = lineOps(a, b, ignoreSpace)
  const rewritten = !ops
  ops ??= [
    { kind: 'del', count: a.length },
    { kind: 'add', count: b.length },
  ]

  // What changed since the visit, against the new side then. A removed line counts as seen when it was already gone.
  let sinceVisit: { added: Set<number>; removed: Set<number> } | null = null
  let goneAtVisit: Set<number> | null = null
  if (visited !== undefined) {
    const then = visited === null ? [] : splitLines(visited)
    sinceVisit = delta(then, b)
    goneAtVisit = delta(a, then)?.removed ?? null
  }

  const lines: Line[] = []
  const changes: number[] = []
  const wordsUntil = performance.now() + WORDS_MAX_MS
  let ia = 0
  let ib = 0
  let additions = 0
  let deletions = 0
  const pushDel = () => {
    const number = ++ia
    const seen = visited === undefined ? null : goneAtVisit ? goneAtVisit.has(number) : false
    const line: Line = { kind: 'del', old: number, new: null, ...lineOf(a[number - 1]), words: null, seen }
    if (a[number - 1].endsWith(NO_END)) line.noEnd = true
    lines.push(line)
    deletions++
  }
  const pushAdd = () => {
    const number = ++ib
    const seen = visited === undefined ? null : sinceVisit ? !sinceVisit.added.has(number) : false
    const line: Line = { kind: 'add', old: null, new: number, ...lineOf(b[number - 1]), words: null, seen }
    if (b[number - 1].endsWith(NO_END)) line.noEnd = true
    lines.push(line)
    additions++
  }
  for (let index = 0; index < ops.length; index++) {
    const op = ops[index]
    if (op.kind === 'same') {
      for (let n = 0; n < op.count; n++) {
        lines.push({ kind: 'same', old: ia + 1, new: ib + 1, ...lineOf(b[ib]), words: null, seen: null })
        ia++
        ib++
      }
      continue
    }
    if (lines.at(-1)?.kind !== 'del' || op.kind === 'del') changes.push(lines.length)
    const start = lines.length
    for (let n = 0; n < op.count; n++) (op.kind === 'del' ? pushDel : pushAdd)()
    const nextOp = ops[index + 1]
    if (op.kind === 'del' && nextOp?.kind === 'add') {
      const dels = Array.from({ length: op.count }, (_, n) => start + n)
      const adds = Array.from({ length: nextOp.count }, (_, n) => start + op.count + n)
      for (let n = 0; n < nextOp.count; n++) pushAdd()
      markWords(lines, pairsOf(dels, adds), wordsUntil)
      index++
    }
  }
  return { lines, changes, additions, deletions, rewritten, ignoreSpace }
}

/** A run of unchanged lines the diff folds away till some are unfolded by hand, and how many are. */
export interface Fold {
  from: number
  to: number
  shown: number
}

/**
 * A run of lines still folded away, its bar's place in the file, and on the bar of a fold, the fold, to fold back its
 * lines shown by hand. A fold shown whole keeps its bar, a gap of no lines at its top.
 */
export interface Gap {
  from: number
  to: number
  /** Whether it starts or ends the file. */
  first: boolean
  last: boolean
  /** The same for a fold's bar as its lines show and fold back, and unlike any other bar's. */
  id: number
  fold?: Fold
}

/** A run of lines shown, or a gap. */
export type Block = { kind: 'lines'; from: number; to: number } | ({ kind: 'gap' } & Gap)

function* runs(of: Uint8Array, from: number, to: number) {
  while (from < to) {
    const start = from
    while (from < to && of[from] === of[start]) from++
    yield { from: start, to: from, set: of[start] === 1 }
  }
}

/**
 * Which lines show: every change and every anchor, like a thread's line, with `context` lines around it, and the lines
 * unfolded by hand. Both by index into the diff's lines.
 */
export function visibleBlocks(
  diff: FileDiff,
  context: number,
  { anchors = [], open = [] }: { anchors?: Iterable<number>; open?: Iterable<number> },
): Block[] {
  const total = diff.lines.length
  const kept = new Uint8Array(total)
  const around = (index: number) => {
    for (let n = Math.max(0, index - context); n <= Math.min(total - 1, index + context); n++) kept[n] = 1
  }
  for (let index = 0; index < total; index++) if (diff.lines[index].kind !== 'same') around(index)
  for (const index of anchors) around(index)
  const opened = new Uint8Array(total)
  for (const index of open) if (index < total) opened[index] = 1

  const blocks: Block[] = []
  const show = (from: number, to: number) => {
    const last = blocks.at(-1)
    if (last?.kind === 'lines' && last.to === from) last.to = to
    else blocks.push({ kind: 'lines', from, to })
  }
  const gap = (from: number, to: number, fold: Fold | undefined) =>
    blocks.push({ kind: 'gap', from, to, first: from === 0, last: to === total, id: fold?.from ?? from, fold })
  for (const run of runs(kept, 0, total)) {
    if (run.set) {
      show(run.from, run.to)
      continue
    }
    const { from, to } = run
    let fold: Fold | undefined = { from, to, shown: opened.subarray(from, to).reduce((sum, bit) => sum + bit, 0) }
    if (fold.shown === to - from) {
      gap(from, from, fold)
      fold = undefined
    }
    for (const part of runs(opened, from, to)) {
      if (part.set) show(part.from, part.to)
      else {
        gap(part.from, part.to, fold)
        fold = undefined
      }
    }
  }
  return blocks
}

/** How many folded lines an arrow shows at a time. */
export const GAP_STEP = 20

/** What showing more of a gap shows: the lines below the change above it, those above the change below it, or all. */
export type Reveal = 'below' | 'above' | 'all'

/**
 * The arrows a gap has besides showing all: none when a step would show all anyway, and none toward a file's start or
 * end, where there's no change to show lines next to.
 */
export function arrowsOf(gap: Gap): Exclude<Reveal, 'all'>[] {
  if (gap.to - gap.from <= GAP_STEP) return []
  return [...(gap.first ? [] : ['below' as const]), ...(gap.last ? [] : ['above' as const])]
}

/** The lines a gap shows more of, by index into the diff's lines. */
export function revealed(gap: Gap, reveal: Reveal): { from: number; to: number } {
  return {
    from: reveal === 'above' ? Math.max(gap.from, gap.to - GAP_STEP) : gap.from,
    to: reveal === 'below' ? Math.min(gap.to, gap.from + GAP_STEP) : gap.to,
  }
}

/** One row of a split view: the old line on the left, the new on the right, each with its index in `lines`. */
export interface SplitRow {
  left: Line | null
  right: Line | null
  leftAt: number | null
  rightAt: number | null
  /** The index of the row's first line, for keys and folding. */
  at: number
  /** The row is a change's first. */
  start: boolean
}

/** A change's lines kept `apart`, as moved ones, take a row of their own rather than face the other side's line. */
export function splitRows(lines: Line[], from: number, to: number, apart?: Apart): SplitRow[] {
  const rows: SplitRow[] = []
  let index = from
  while (index < to) {
    const line = lines[index]
    if (line.kind === 'same') {
      rows.push({ left: line, right: line, leftAt: index, rightAt: index, at: index, start: false })
      index++
      continue
    }
    const { dels, adds, end } = changeAt(lines, index, to)
    index = end
    pairsOf(dels, adds, apart).forEach(([leftAt, rightAt], n) =>
      rows.push({
        left: leftAt === null ? null : lines[leftAt],
        right: rightAt === null ? null : lines[rightAt],
        leftAt,
        rightAt,
        at: (leftAt ?? rightAt)!,
        start: n === 0,
      }),
    )
  }
  return rows
}
