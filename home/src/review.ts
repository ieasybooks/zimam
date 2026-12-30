// A pull request read in Zimam, rebuilt: mastodon/mastodon#41558, with the lines, areas, moves and what's new since a
// visit that Zimam's own code found in it. Everything the story shows here works by hand too.
import { tools } from '../kit/index.js'
import { icon } from './icons'
import { r as t } from './strings'

type Row =
  | [kind: 's' | 'a' | 'd', old: number, now: number, html: string, flags: number]
  | [kind: 'g', lines: number]
  | [kind: 'm', path: string, from: number, to: number, changed: 0 | 1]
interface File {
  path: string
  status: 'a' | 'm' | 'd' | 'r'
  area: Area
  add: number
  del: number
  fresh: boolean
  rows: Row[]
}
const { clamp, mix, smooth } = tools
type Area = 'b' | 'f' | 'l' | 't'
const AREAS: Area[] = ['b', 'f', 'l', 't']
const MOVED = 1
const NEW = 2

// The bottom of a stack of nuxt/ui, as GitHub had it on 6 December 2026.
const STACK = [
  {
    n: 7544,
    at: 2,
    title: 'feat(theme)!: darken the dark mode page to 950',
    add: 115,
    del: 69,
    ok: true,
    read: 6,
    of: 9,
  },
  {
    n: 7543,
    at: 1,
    title: 'feat(theme)!: make the neutral fills and borders translucent',
    add: 2150,
    del: 1808,
    ok: false,
    read: 79,
    of: 123,
  },
]
const THEME_ROWS: Row[] = [
  ['g', 266],
  ['s', 267, 269, '--ui-text-strong: <i class=c>white</i>;', 0],
  ['s', 268, 270, '--ui-text-contrast: <i class=f>var</i>(--ui-color-neutral-900);', 0],
  ['s', 269, 271, '', 0],
  ['d', 270, 0, '--ui-bg-default: <i class=f>var</i>(--ui-color-neutral-<mark>900</mark>);', 0],
  ['a', 0, 272, '--ui-bg-default: <i class=f>var</i>(--ui-color-neutral-<mark>950</mark>);', 0],
  ['s', 273, 278, '', 0],
  ['s', 279, 284, '--ui-chart-1: <i class=f>var</i>(--ui-primary);', 0],
]

const ACCOUNTS = 'app/controllers/admin/accounts/moderation_actions_controller.rb'
// The two ends of its biggest move.
const ENDS = ['app/controllers/admin/reports/actions_controller.rb', ACCOUNTS]

const short = (path: string) => path.split('/').pop()!
const size = (add: number, del: number) =>
  `<span class="size" dir="ltr"><span class="a">+${add.toLocaleString('en')}</span> <span class="d">−${del.toLocaleString('en')}</span></span>`

// A label over lines that moved says where the other end is: over removed lines where they went, over added ones where
// they came from.
const lineHTML = (row: Row, next?: Row, brief = false) => {
  if (row[0] === 'g') return `<div class="r-gap" dir="auto">${t.same(row[1])}</div>`
  if (row[0] === 'm') {
    const words = t.moved[next?.[0] === 'd' ? 'to' : 'from'][brief ? 0 : row[4]]
    return `<div class="r-moved" dir="${document.dir || 'ltr'}">${words}${brief ? ` ${t.linesAt}` : ''} <button type="button" data-jump="${row[1]}" data-line="${row[2]}" dir="ltr">${brief ? '' : `${short(row[1])}:`}${row[2]}–${row[3]}</button></div>`
  }
  const [k, old, now, html, flags] = row
  return `<div class="r-line ${k === 's' ? '' : k}${flags & MOVED ? ' mv' : ''}${flags & NEW ? ' nw' : ''}" data-now="${now}" data-old="${old}"><span>${old || ''}</span><span>${now || ''}</span><span>${k === 'a' ? '+' : k === 'd' ? '−' : ''}</span><code>${html || ' '}</code></div>`
}

const rowsHTML = (rows: Row[]) => rows.map((row, i) => lineHTML(row, rows[i + 1])).join('')

export interface Review {
  show: (step: number) => void
  /** How far the moved lines are on their way from the file they were in to the one they're in now. */
  move: (p: number) => void
}

export function mountReview(root: HTMLElement, files: File[], narrow: boolean): Review {
  const byPath = new Map(files.map((f) => [f.path, f]))
  const read = new Set<string>()
  let area: Area | null = null
  let open = files[0]
  let tab: 'areas' | 'files' | 'stack' = 'areas'
  let stacked = false
  // The two ends of a move on the screen at once, one file under the other.
  let both = false
  let moved = 0

  root.innerHTML = `<i class="look at-side"></i><i class="look at-main"></i><i class="look at-both"></i><div class="r-head"></div><div class="r-body"><div class="r-side"><div class="r-tabs"></div><div class="r-pane"></div></div><div class="r-main"><div class="r-visit"><i></i><b>${t.since}</b><span>${t.sinceWhat}</span></div><div class="r-path" dir="ltr"></div><div class="r-diff" dir="ltr" tabindex="0" role="region" aria-label="${t.diff}"></div></div></div>`
  const q = (s: string) => root.querySelector<HTMLElement>(s)!
  const [head, tabs, pane, path, diff] = ['.r-head', '.r-tabs', '.r-pane', '.r-path', '.r-diff'].map(q)

  const sums = (a: Area | null) => {
    const list = files.filter((f) => !a || f.area === a)
    return {
      list,
      add: list.reduce((x, f) => x + f.add, 0),
      del: list.reduce((x, f) => x + f.del, 0),
      read: list.filter((f) => read.has(f.path)).length,
    }
  }
  const drawHead = () => {
    head.innerHTML = stacked
      ? `<span class="ic open">${icon('git_pull_request')}</span><h3 dir="ltr">${STACK[0].title} <span class="num">#7544</span></h3>${narrow ? '' : `${size(115, 69)}<span class="pill"><span class="ok">${icon('check_circle_fill')}</span>${t.approved}</span>`}`
      : `<span class="ic">${icon('git_merge')}</span><h3 dir="ltr">Change the account actions new page to handle moderation actions and unify their quick-actions <span class="num">#41558</span></h3>${narrow ? '' : `${size(405, 254)}<span class="pill"><span class="ok">${icon('check_circle_fill')}</span>${t.approved}</span>`}`
  }
  const drawSide = () => {
    tabs.innerHTML = (['areas', 'files', 'stack'] as const)
      .filter((k) => (k === 'stack') === stacked || (k === 'stack' && stacked))
      .map(
        (k) =>
          `<button type="button" data-tab="${k}" aria-pressed="${tab === k}">${t[k]}${k === 'files' ? ` <span class="num">${read.size}/${files.length}</span>` : ''}</button>`,
      )
      .join('')
    if (stacked) {
      pane.className = 'r-pane'
      pane.innerHTML =
        STACK.map(
          (l) =>
            `<div class="r-layer${l.at === 2 ? ' on' : ''}"><span class="at">${l.at}</span><b dir="ltr"><span class="num">#${l.n}</span> ${l.title}</b><p>${icon('check')}<span class="${l.ok ? 'ok' : 'bad'}">${icon(l.ok ? 'check_circle_fill' : 'x_circle_fill')}</span>${l.ok ? t.approved : t.changes} ${size(l.add, l.del)}</p><p><span class="track" style="--read:${Math.round((l.read / l.of) * 100)}%"></span>${t.viewed(l.read, l.of)}</p></div>`,
        ).join('') +
        `<div class="r-merge"><b>${t.merging}</b><ul><li class="bad">${icon('x_circle_fill')}${t.blocked}</li><li>${icon('check')}${t.passing}</li></ul></div>`
      return
    }
    pane.className = `r-pane${area ? ' picked' : ''}`
    if (tab === 'areas') {
      const total = sums(null)
      pane.innerHTML =
        `<p><b>${t.lines(total.add + total.del)}</b> ${t.inFiles(files.length)}</p><div class="r-bar">${AREAS.map(
          (a) => {
            const x = sums(a)
            return `<button type="button" data-tone="${a}" data-area="${a}" aria-pressed="${area === a}" aria-label="${t.area[a]}" style="flex:${x.add + x.del}"></button>`
          },
        ).join('')}</div>` +
        AREAS.map((a) => {
          const x = sums(a)
          return `<button type="button" class="r-area" data-tone="${a}" data-area="${a}" aria-pressed="${area === a}"><span class="sq"></span><b>${t.area[a]}</b><span class="num">${x.add + x.del}</span><span>${size(x.add, x.del)} · ${t.howMany(x.list.length)} · ${t.viewed(x.read, x.list.length)}</span></button>`
        }).join('')
      return
    }
    pane.innerHTML = AREAS.filter((a) => !area || a === area)
      .map(
        (a) =>
          `<div class="r-tree"><h4 data-tone="${a}"><span class="sq"></span>${t.area[a]}</h4>${sums(a)
            .list.map(
              (f) =>
                `<div class="r-file${(both ? ENDS.includes(f.path) : f === open) ? ' on' : ''}${f.status === 'd' ? ' gone' : ''}${read.has(f.path) ? ' read' : ''}"><button type="button" data-open="${f.path}" dir="ltr">${short(f.path)}</button><span class="${f.fresh ? 'new' : ''}"></span><button type="button" class="tick" data-tick="${f.path}" aria-pressed="${read.has(f.path)}" aria-label="${t.tick(short(f.path))}">${icon('check')}</button></div>`,
            )
            .join('')}</div>`,
      )
      .join('')
  }
  const drawFile = () => {
    if (stacked) {
      path.innerHTML = `<span>src/runtime/css/<b>base.css</b></span>${size(12, 7)}`
      diff.innerHTML = rowsHTML(THEME_ROWS)
      return
    }
    if (both) return drawMove()
    path.innerHTML = pathHTML(open)
    diff.innerHTML = rowsHTML(open.rows)
    diff.scrollTo(0, 0)
  }
  // The lines that moved, at both ends, and a copy of them that makes the way in between. On a phone, three of them that
  // say what they are.
  const drawMove = () => {
    const ends = ENDS.map((name) => {
      const file = byPath.get(name)!
      const at = file.rows.findIndex((row) => row[0] === 'm')
      const lines = file.rows.filter((row) => row[0] !== 'g' && row[0] !== 'm' && row[4] & MOVED)
      const shown = narrow ? lines.slice(2, 5) : lines
      return { file, label: lineHTML(file.rows[at], file.rows[at + 1], narrow), lines: rowsHTML(shown) }
    })
    diff.innerHTML =
      ends
        .map(
          (e, i) =>
            `<div class="r-path">${pathHTML(e.file)}</div>${e.label}<div class="r-end ${i ? 'to' : 'from'}">${e.lines}</div>`,
        )
        .join('') +
      `<div class="r-fly" aria-hidden="true"><div>${ends[0].lines}</div><div>${ends[1].lines}</div></div><svg class="r-way" aria-hidden="true"><path pathLength="1"/><path/></svg>`
    diff.scrollTo(0, 0)
    place()
  }
  const place = () => {
    if (!both) return
    const [from, to] = Array.from(diff.querySelectorAll<HTMLElement>('.r-end'))
    const fly = q('.r-fly')
    const label = diff.querySelectorAll<HTMLElement>('.r-moved')[1]
    const way = smooth(clamp((moved - 0.06) / 0.8))
    const [y0, y1] = [from.offsetTop, to.offsetTop]
    const up = Math.sin(way * Math.PI)
    fly.style.transform = `translate3d(${(up * (narrow ? 8 : 22)).toFixed(1)}px,${mix(y0, y1, way).toFixed(1)}px,0) scale(${(1 + up * 0.012).toFixed(4)})`
    fly.style.boxShadow = `0 ${(up * 14).toFixed(1)}px ${(up * 34).toFixed(1)}px rgb(0 0 0 / ${(up * 0.28).toFixed(3)})`
    fly.style.visibility = way > 0 && way < 1 ? 'visible' : 'hidden'
    ;(fly.children[1] as HTMLElement).style.opacity = smooth(clamp((way - 0.3) / 0.4)).toFixed(3)
    // What's left behind is a trace, and where they're going is an empty place until they're there.
    from.style.setProperty('--there', (1 - 0.62 * smooth(clamp(way * 4))).toFixed(3))
    to.classList.toggle('empty', way < 1)
    label.style.opacity = smooth(clamp((way - 0.8) / 0.2)).toFixed(3)
    const x = diff.clientWidth - (narrow ? 104 : 210)
    const [a, b] = [y0 + from.offsetHeight / 2, y1 + to.offsetHeight / 2]
    const out = narrow ? 26 : 74
    const [line, tip] = Array.from(q('.r-way').children) as SVGPathElement[]
    line.setAttribute('d', `M${x} ${a}C${x + out} ${a} ${x + out} ${b} ${x + 9} ${b}`)
    line.style.strokeDashoffset = (1 - way).toFixed(4)
    tip.setAttribute('d', `M${x} ${b}l13 -7.5v15z`)
    tip.style.opacity = smooth(clamp((way - 0.9) / 0.1)).toFixed(3)
  }
  const pathHTML = (f: File) => {
    const at = f.path.lastIndexOf('/') + 1
    return `<span><b>${f.path.slice(at)}</b>${narrow ? '' : `  ${f.path.slice(0, at - 1)}`}</span>${size(f.add, f.del)}`
  }
  const draw = () => {
    drawHead()
    drawSide()
    drawFile()
  }
  // To a line of a file, lit for a moment when someone asked for it.
  const goTo = (file: string, sel: string, lit = 0) => {
    if (!both) {
      open = byPath.get(file)!
      drawFile()
      drawSide()
    }
    const line = (both ? diff.querySelectorAll('.r-end')[ENDS.indexOf(file)] : diff).querySelector<HTMLElement>(sel)
    if (!line) return
    for (const l of diff.querySelectorAll('.flash')) l.classList.remove('flash')
    if (!both) diff.scrollTop = Math.max(0, line.offsetTop - diff.offsetTop - (narrow ? 40 : 96))
    for (let l: Element | null = line, i = 0; l && i < lit; l = l.nextElementSibling, i++) l.classList.add('flash')
  }

  root.addEventListener('click', (e) => {
    const b = (e.target as Element).closest<HTMLElement>('button')
    if (!b) return
    const d = b.dataset
    if (d.tab) {
      tab = d.tab as typeof tab
      if (narrow) root.dataset.part = 'side'
      drawSide()
    } else if (d.area) {
      area = area === d.area ? null : (d.area as Area)
      both = false
      root.classList.remove('both')
      if (area && open.area !== area) open = files.find((f) => f.area === area)!
      drawSide()
      drawFile()
    } else if (d.tick) {
      if (!read.delete(d.tick)) read.add(d.tick)
      drawSide()
    } else if (d.open) {
      open = byPath.get(d.open)!
      both = false
      root.classList.remove('both')
      if (narrow) root.dataset.part = 'main'
      drawSide()
      drawFile()
    } else if (d.jump) goTo(d.jump, both ? '.r-line' : `[data-now="${d.line}"], [data-old="${d.line}"]`, 10)
  })
  draw()

  return {
    move(p) {
      if (p === moved) return
      moved = p
      place()
    },
    // The whole state for a step of the story, so it's right from wherever the visitor comes to it.
    show(step) {
      stacked = step === 3
      both = step === 1
      area = null
      read.clear()
      root.classList.toggle('visited', step === 2)
      root.classList.toggle('night', step === 3)
      root.classList.toggle('both', both)
      tab = step === 0 ? 'areas' : step === 3 ? 'stack' : 'files'
      root.dataset.part = step === 0 || step === 3 ? 'side' : 'main'
      if (step === 2) for (const f of files) if (!f.fresh && f.area !== 'f') read.add(f.path)
      open = byPath.get(ACCOUNTS)!
      draw()
      if (step === 2) goTo(ACCOUNTS, '.nw')
    },
  }
}
