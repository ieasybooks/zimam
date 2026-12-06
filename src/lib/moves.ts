// Lines a change moved: removed in one place and added in another, the same or nearly, in one file or across files.
// Found by git's --color-moved walk (diff.c, mark_color_as_moved) over Zimam's own diffs, and kept only where the move
// is sure: the moved region spans 2 or more lines, and holds at least 20 letters and digits in lines that appear exactly
// once among all the old texts and once among all the new ones. A region joins blocks that carry on the same run after
// up to 3 edited lines, so a moved function with an edit inside it is one move "with changes". A change with so many of
// one line that the walk would keep the page busy shows no moves.
import {
  changeAt,
  markWords,
  squeezeSpace,
  pairsOf,
  wordSpans,
  WORDS_MAX_CHANGE,
  type FileDiff,
  type Line,
  type Span,
} from '@/lib/diff'

/** One end of a move: its lines on one side of a file, old numbers for the removed end, new for the added. */
export interface MoveEnd {
  path: string
  side: 'old' | 'new'
  from: number
  to: number
}

/** What a moved line says: the end it's in, the other end, and whether lines were edited on the way. */
export interface MoveMark {
  here: MoveEnd
  other: MoveEnd
  /** The first line of its end, where the label goes. */
  first: boolean
  changed: boolean
}

/** A file's part in the moves. */
export interface FileMoves {
  /** The diff they were found in. */
  diff: FileDiff
  /** By the line's index in the diff. */
  marks: Map<number, MoveMark>
  /**
   * The diff's lines, their word marks redone: a moved line's against its twin, and the rest of each change with moved
   * lines paired anew without them, so no line is marked against a moved one.
   */
  lines: Line[]
}

export interface MoveInput {
  path: string
  diff: FileDiff
}

/** Files whose leading white space means something, as YAML's or Python's: a line moved to another level isn't the same. */
const INDENTED = /\.(ya?ml|py|pyi|haml|slim|pug|sass|coffee|mk)$|(^|\/)(GNUmakefile|Makefile)$/i

/** git's least a block's lines hold, in letters and digits, to count as moved (COLOR_MOVED_MIN_ALNUM_COUNT). */
const BLOCK_MIN_ALNUM = 20
/** The least a move's lines found once on each side hold, in letters and digits, for the move to be sure. */
const SURE_MIN_ALNUM = 20
/** The most edited lines in a row inside a move. */
const MAX_GAP = 3
/**
 * The most steps finding the moves may take, each a twin run carried on or started. Pull requests of a few thousand
 * changed lines take under half a million; this many take about a tenth of a second.
 */
const MAX_STEPS = 4_000_000
const ALNUM = /[\p{L}\p{N}]/gu
const alnumOf = (text: string) => text.match(ALNUM)?.length ?? 0
const tally = (map: Map<string, number>, key: string) => map.set(key, (map.get(key) ?? 0) + 1)

const indentOf = (text: string) => /^\s*/.exec(text)![0].length
const shift = (list: Span[], by: number) => list.map((span) => ({ from: span.from + by, to: span.to + by }))
/**
 * Word marks for an edited line in a move and its twin, by their text past the indentation: a move found without
 * indentation often changed it, and its marks leave it out. Where indentation counts, a change in it is marked whole.
 */
function movedSpans(old: string, next: string, bare: boolean): [Span[], Span[]] | null {
  const a = indentOf(old)
  const b = indentOf(next)
  const spans = wordSpans(old.slice(a), next.slice(b))
  if (!spans) return null
  const indent = !bare && old.slice(0, a) !== next.slice(0, b)
  const marked = (list: Span[], by: number) => [...(indent && by ? [{ from: 0, to: by }] : []), ...shift(list, by)]
  return [marked(spans[0], a), marked(spans[1], b)]
}

/** A changed line of the whole change, or a break between changes. */
type Entry =
  | {
      kind: 'del' | 'add'
      file: number
      /** The line's index in its file's diff. */
      index: number
      /** Its old number when removed, its new number when added. */
      number: number
      text: string
      key: string
    }
  | { kind: 'ctx' }
type Changed = Extract<Entry, { kind: 'del' | 'add' }>

interface Block {
  from: number
  to: number
  /** Where each candidate twin run starts on the other side. */
  partners: number[]
}

/** A block of a move, with where its twin starts on the other side. */
interface Part {
  from: number
  to: number
  twin: number
}
/** Where a part's twin ends. */
const twinEnd = (part: Part) => part.twin + part.to - part.from

/**
 * A region's parts in the pieces no other move took a line of: a line another move took, moved or edited, as a brace or
 * a blank line two moves both claim, stays that move's, and splits the region around it.
 */
function untaken(parts: Part[], taken: (at: number) => boolean): Part[][] {
  const pieces: Part[][] = []
  let piece: Part[] = []
  const split = () => {
    if (piece.length) pieces.push(piece)
    piece = []
  }
  parts.forEach((part, n) => {
    const before = parts[n - 1]
    if (before) {
      let gap = false
      for (let at = before.to; at < part.from; at++) gap ||= taken(at)
      for (let at = twinEnd(before); at < part.twin; at++) gap ||= taken(at)
      if (gap) split()
    }
    let from: number | null = null
    const keep = (to: number) => from !== null && piece.push({ from, to, twin: part.twin + from - part.from })
    for (let at = part.from; at < part.to; at++) {
      if (!taken(at) && !taken(part.twin + at - part.from)) {
        from ??= at
        continue
      }
      keep(at)
      from = null
      split()
    }
    keep(part.to)
  })
  split()
  return pieces
}

/**
 * The whole change as git reads it: each file's removed and added lines, broken by what's the same. Anchors are lines
 * whose text is there once in all the old texts and once in all the new ones. A file's lines compare as its diff
 * compared them: without white space, but for indentation where it counts, or with it and their line ends.
 */
function sequenceOf(files: MoveInput[]) {
  const seq: Entry[] = []
  const olds = new Map<string, number>()
  const news = new Map<string, number>()
  // Whether each file's lines compare without their indentation, which their word marks then leave out too.
  const bare = files.map(({ path, diff }) => diff.ignoreSpace && !INDENTED.test(path))
  files.forEach(({ diff }, file) => {
    // A line of spaces is blank, wherever indentation counts.
    const keyOf = ({ text, cr, noEnd }: Line) => {
      if (!diff.ignoreSpace) return `${text}${cr ? '\r' : ''}${noEnd ? '\n' : ''}`
      const squeezed = squeezeSpace(text)
      return bare[file] || !squeezed ? squeezed : text.slice(0, indentOf(text)) + squeezed
    }
    seq.push({ kind: 'ctx' })
    diff.lines.forEach((line, index) => {
      const key = keyOf(line)
      if (line.kind !== 'add') tally(olds, key)
      if (line.kind !== 'del') tally(news, key)
      if (line.kind === 'same') {
        if (seq.at(-1)!.kind !== 'ctx') seq.push({ kind: 'ctx' })
        return
      }
      const number = (line.kind === 'del' ? line.old : line.new)!
      seq.push({ kind: line.kind, file, index, number, text: line.text, key })
    })
  })
  const lineAt = (at: number) => seq[at] as Changed
  const anchor = (at: number) => olds.get(lineAt(at).key) === 1 && news.get(lineAt(at).key) === 1
  return { seq, lineAt, anchor, bare }
}

/** What finding the moves may still take, in steps. */
interface Budget {
  steps: number
}

/** git's walk, over the whole change: the added blocks whose lines match a run of removed ones. Null past the budget. */
function walk(seq: Entry[], budget: Budget): Block[] | null {
  const dels = new Map<string, number[]>()
  const adds = new Map<string, number[]>()
  seq.forEach((entry, at) => {
    if (entry.kind === 'ctx') return
    const map = entry.kind === 'del' ? dels : adds
    const list = map.get(entry.key)
    if (list) list.push(at)
    else map.set(entry.key, [at])
  })
  const nextOf = (at: number) => (at + 1 < seq.length && seq[at + 1].kind === seq[at].kind ? at + 1 : null)
  const blocks: Block[] = []
  let runs: { at: number; start: number }[] = []
  let length = 0
  let kind: 'del' | 'add' | null = null
  let last: { start: number }[] = []

  // A block too short of letters and digits isn't kept, and the walk starts again from its second line, but for one
  // that ended at a line no run can carry on to: a walk started inside it would end there too, with fewer. A removed
  // block is walked as git does, for where the walk goes on from, but only added ones are kept.
  const close = (end: number) => {
    let count = 0
    for (let n = 1; n <= length && count < BLOCK_MIN_ALNUM; n++) count += alnumOf((seq[end - n] as Changed).text)
    if (count < BLOCK_MIN_ALNUM) return false
    if (seq[end - 1].kind === 'add')
      blocks.push({ from: end - length, to: end, partners: last.map((run) => run.start) })
    return true
  }

  for (let n = 0; n < seq.length; n++) {
    const line = seq[n]
    const match = line.kind === 'add' ? dels.get(line.key) : line.kind === 'del' ? adds.get(line.key) : undefined
    if (runs.length && (!match || line.kind !== kind)) {
      close(n)
      runs = []
      length = 0
    }
    if (!match) continue
    if ((budget.steps -= runs.length) < 0) return null
    const { key } = line as Changed
    const before = runs
    runs = []
    for (const run of before) {
      const next = nextOf(run.at)
      if (next !== null && (seq[next] as Changed).key === key) runs.push({ at: next, start: run.start })
    }
    if (!runs.length) {
      const kept = close(n)
      if (!kept && length > 1) n -= length
      else {
        if ((budget.steps -= match.length) < 0) return null
        runs = match.map((at) => ({ at, start: at }))
        kind = (line as Changed).kind
      }
      length = 0
    }
    if (runs.length) {
      length++
      last = runs
    }
  }
  close(seq.length)
  return blocks
}

/** The moves across the files given, by path. A file without any isn't in it; past the budget, no file is. */
export function findMoves(files: MoveInput[]): Map<string, FileMoves> {
  const sorted = files.toSorted((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  const { seq, lineAt, anchor, bare } = sequenceOf(sorted)
  const budget: Budget = { steps: MAX_STEPS }
  const blocks = walk(seq, budget)
  if (!blocks) return new Map()

  // Runs: lines of one kind, one after another. A block carries on another, from twin `pa` to twin `pb`, when both
  // sides continue the same run after up to MAX_GAP edited lines.
  const runOf = new Int32Array(seq.length)
  // The sequence starts with a break.
  for (let at = 1, run = 0; at < seq.length; at++) {
    if (seq[at].kind === 'ctx') continue
    if (seq[at - 1].kind !== seq[at].kind) run++
    runOf[at] = run
  }
  const joins = (a: Block, pa: number, b: Block, pb: number) => {
    const gapAdd = b.from - a.to
    const gapDel = pb - (pa + a.to - a.from)
    return (
      runOf[a.from] === runOf[b.from] &&
      runOf[pa] === runOf[pb] &&
      gapAdd >= 0 &&
      gapAdd <= MAX_GAP &&
      gapDel >= 0 &&
      gapDel <= MAX_GAP
    )
  }

  // Regions: each added block joins the one before when it carries on one of the twin runs the region could still
  // have. Each keeps the twins it could have, and the region takes one run through them all, from its end.
  type Joined = { block: Block; twins: number[] }
  /**
   * A block's twins that carry on one of the block before's, each from up to MAX_GAP lines past it. Both lists are in
   * the sequence's order, so the block before's are passed over once.
   */
  const carrying = (before: Joined, block: Block) => {
    const length = before.block.to - before.block.from
    const twins: number[] = []
    let at = 0
    for (const pb of block.partners) {
      while (at < before.twins.length && before.twins[at] < pb - length - MAX_GAP) at++
      for (let k = at; k < before.twins.length && before.twins[k] <= pb - length; k++)
        if (joins(before.block, before.twins[k], block, pb)) {
          twins.push(pb)
          break
        }
    }
    return twins
  }
  const regions: Joined[][] = []
  for (const block of blocks) {
    const before = regions.at(-1)?.at(-1)
    const twins = before ? carrying(before, block) : []
    if (twins.length) regions.at(-1)!.push({ block, twins })
    else regions.push([{ block, twins: block.partners }])
  }
  const partsOf = (region: Joined[]) => {
    const parts: Part[] = []
    for (let n = region.length - 1; n >= 0; n--) {
      const { block, twins } = region[n]
      const next = parts.at(-1)
      const twin = next ? twins.find((pa) => joins(block, pa, region[n + 1].block, next.twin))! : twins[0]
      parts.push({ from: block.from, to: block.to, twin })
    }
    return parts.toReversed()
  }

  // Each moved line's mark, and the word marks of the lines in moves, by their place in the sequence.
  const marks = new Map<number, MoveMark>()
  const words = new Map<number, Span[] | null>()
  // A region's pieces are found once the regions before it took their lines.
  for (const region of regions)
    for (const parts of untaken(partsOf(region), (at) => marks.has(at))) {
      let anchored = 0
      let count = 0
      for (const part of parts)
        for (let at = part.from; at < part.to; at++) {
          count++
          if (anchor(at)) anchored += alnumOf(lineAt(at).text)
        }
      if (anchored < SURE_MIN_ALNUM || count < 2) continue
      const last = parts.at(-1)!
      const added = { from: parts[0].from, to: last.to }
      const removed = { from: parts[0].twin, to: twinEnd(last) }

      // Moved lines have nothing to mark. Edited ones, between the parts, pair in order with the other side's, and are
      // marked word by word where a change of as many lines would be.
      const edited = Math.max(added.to - added.from, removed.to - removed.from) - count
      const changed = edited > 0
      const worded = edited <= WORDS_MAX_CHANGE
      parts.forEach((part, n) => {
        for (let at = part.from; at < part.to; at++) {
          words.set(at, null)
          words.set(part.twin + at - part.from, null)
        }
        const next = parts[n + 1]
        if (!next) return
        const gapAdd = next.from - part.to
        const gapDel = next.twin - twinEnd(part)
        for (let k = 0; k < Math.max(gapAdd, gapDel); k++) {
          const add = k < gapAdd ? part.to + k : null
          const del = k < gapDel ? twinEnd(part) + k : null
          const spans =
            worded && add !== null && del !== null
              ? movedSpans(lineAt(del).text, lineAt(add).text, bare[lineAt(del).file] && bare[lineAt(add).file])
              : null
          if (add !== null) words.set(add, spans?.[1] ?? null)
          if (del !== null) words.set(del, spans?.[0] ?? null)
        }
      })

      const endOf = ({ from, to }: { from: number; to: number }, side: MoveEnd['side']): MoveEnd => ({
        path: sorted[lineAt(from).file].path,
        side,
        from: lineAt(from).number,
        to: lineAt(to - 1).number,
      })
      const ends = { new: endOf(added, 'new'), old: endOf(removed, 'old') }
      for (const [range, here, other] of [
        [added, ends.new, ends.old],
        [removed, ends.old, ends.new],
      ] as const)
        for (let at = range.from; at < range.to; at++) marks.set(at, { here, other, first: at === range.from, changed })
    }

  const out = new Map<string, FileMoves>()
  for (const [at, mark] of marks) {
    const { file, index } = lineAt(at)
    const { path, diff } = sorted[file]
    let moves = out.get(path)
    if (!moves) out.set(path, (moves = { diff, marks: new Map(), lines: [...diff.lines] }))
    moves.marks.set(index, mark)
    moves.lines[index] = { ...moves.lines[index], words: words.get(at)! }
  }
  for (const moves of out.values()) pairRest(moves)
  return out
}

/** The rest of each change with moved lines, its word marks paired anew without them. */
function pairRest({ diff, marks, lines }: FileMoves) {
  for (const start of diff.changes) {
    const { dels, adds } = changeAt(lines, start)
    const [restDels, restAdds] = [dels, adds].map((list) => list.filter((index) => !marks.has(index)))
    if (restDels.length === dels.length && restAdds.length === adds.length) continue
    for (const index of [...restDels, ...restAdds]) lines[index] = { ...lines[index], words: null }
    markWords(lines, pairsOf(restDels, restAdds))
  }
}
