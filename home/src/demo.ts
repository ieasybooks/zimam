// The list on the home page: a real workspace, saved from GitHub, filtered the way Zimam filters it. Every filter shows
// how many items picking it would leave, given the others.
import { normalize } from '../../src/lib/text'
import { icon } from './icons'
import { ago, n, s } from './strings'

type Raw = [
  kind: 'i' | 'p',
  repo: number,
  number: number,
  title: string,
  author: number,
  updated: number,
  created: number,
  comments: number,
  labels: number[],
  assignees: number[],
  draft: 0 | 1,
  checks: '' | 's' | 'f' | 'p',
  review: '' | 'a' | 'c' | 'r',
  conflicts: 0 | 1,
  added: number,
  removed: number,
]
export type Workspace = {
  now: string
  repos: [owner: string, name: string, archived: 0 | 1][]
  people: [login: string, avatar: string][]
  labels: [name: string, color: string][]
  items: Raw[]
}

type Item = {
  kind: 'i' | 'p'
  repo: number
  owner: string
  number: number
  title: string
  author: number
  updated: number
  comments: number
  labels: number[]
  assignees: number[]
  draft: boolean
  checks: string
  review: string
  conflicts: boolean
  added: number
  removed: number
  archived: boolean
  hay: string
}

// A facet: its values for an item, and how its values are named.
type Facet = {
  key: string
  title: string
  values: (it: Item) => (string | number)[]
  name: (v: string) => string
  menu: boolean
}

const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
const ticks = (t: string) => esc(t).replace(/`([^`]+)`/g, '<code>$1</code>')

export function mountDemo(root: HTMLElement, ws: Workspace, opts: { fresh: (row: HTMLElement | null) => void }) {
  const items: Item[] = ws.items.map((r) => {
    const [owner, name, archived] = ws.repos[r[1]]
    return {
      kind: r[0],
      repo: r[1],
      owner,
      number: r[2],
      title: r[3],
      author: r[4],
      updated: r[5],
      comments: r[7],
      labels: r[8],
      assignees: r[9],
      draft: r[10] === 1,
      checks: r[11],
      review: r[12],
      conflicts: r[13] === 1,
      added: r[14],
      removed: r[15],
      archived: archived === 1,
      hay: normalize(`${r[3]} ${name}#${r[2]}`),
    }
  })
  items.sort((a, b) => a.updated - b.updated)
  // The row the ring lands on: the one GitHub had changed last.
  const freshItem = items[0]

  const repoName = (i: number) => {
    const [owner, name] = ws.repos[i]
    return owner === 'nuxt' ? name : `${owner}/${name}`
  }
  const facets: Facet[] = [
    { key: 'kind', title: '', values: (it) => [it.kind], name: (v) => (v === 'i' ? s.issues : s.prs), menu: false },
    {
      key: 'status',
      title: '',
      values: (it) => [it.archived ? 'archived' : 'active'],
      name: (v) => (v === 'active' ? s.active : s.archived),
      menu: false,
    },
    { key: 'owner', title: s.owner, values: (it) => [it.owner], name: (v) => v, menu: true },
    { key: 'repo', title: s.repo, values: (it) => [it.repo], name: (v) => repoName(+v), menu: true },
    { key: 'label', title: s.label, values: (it) => it.labels, name: (v) => ws.labels[+v][0], menu: true },
    { key: 'author', title: s.author, values: (it) => [it.author], name: (v) => ws.people[+v][0], menu: true },
    {
      key: 'review',
      title: s.review,
      values: (it) => (it.kind === 'p' ? [it.draft ? 'draft' : it.review || 'none'] : []),
      name: (v) => ({ a: s.approved, c: s.changes, r: s.required, draft: s.draft, none: '—' })[v] ?? v,
      menu: true,
    },
    {
      key: 'checks',
      title: s.checks,
      values: (it) => (it.checks ? [it.checks] : []),
      name: (v) => ({ s: s.passing, f: s.failing, p: s.running })[v] ?? v,
      menu: true,
    },
  ]
  const picked = new Map<string, Set<string>>(facets.map((f) => [f.key, new Set()]))
  picked.get('status')!.add('active')
  let query = ''

  // Typed filters, as Zimam reads them: author:, label:, repo:, is:, no:, and a minus to leave matches out.
  const typed = (it: Item, terms: string[]) =>
    terms.every((raw) => {
      const not = raw.startsWith('-') && raw.length > 1
      const term = not ? raw.slice(1) : raw
      const [k, v] = term.includes(':')
        ? [term.slice(0, term.indexOf(':')), term.slice(term.indexOf(':') + 1)]
        : ['', term]
      let hit: boolean
      if (k === 'author') hit = ws.people[it.author][0].toLowerCase() === v
      else if (k === 'label') hit = v.split(',').some((l) => it.labels.some((x) => ws.labels[x][0].toLowerCase() === l))
      else if (k === 'repo') hit = ws.repos[it.repo][1].toLowerCase() === v || repoName(it.repo).toLowerCase() === v
      else if (k === 'is')
        hit =
          v === 'pr'
            ? it.kind === 'p'
            : v === 'issue'
              ? it.kind === 'i'
              : v === 'draft'
                ? it.draft
                : v === 'conflicting'
                  ? it.conflicts
                  : v === 'open'
      else if (k === 'no')
        hit = v === 'assignee' ? it.assignees.length === 0 : v === 'label' ? it.labels.length === 0 : false
      else hit = it.hay.includes(normalize(term))
      return not ? !hit : hit
    })
  const terms = () =>
    query
      .toLowerCase()
      .match(/-?\w+:"[^"]*"|\S+/g)
      ?.map((t) => t.replace(/"/g, '')) ?? []

  const matches = (it: Item, skip?: string) => {
    for (const f of facets) {
      if (f.key === skip) continue
      const want = picked.get(f.key)!
      if (want.size && !f.values(it).some((v) => want.has(String(v)))) return false
    }
    return true
  }

  // Counts for every value of every facet, each given the other facets' picks.
  const count = (pool: Item[]) => {
    const out = new Map<string, Map<string, number>>()
    for (const f of facets) {
      const m = new Map<string, number>()
      for (const it of pool) {
        if (!matches(it, f.key)) continue
        for (const v of f.values(it)) m.set(String(v), (m.get(String(v)) ?? 0) + 1)
      }
      out.set(f.key, m)
    }
    return out
  }

  const chipsEl = root.querySelector<HTMLElement>('[data-chips]')!
  const rowsEl = root.querySelector<HTMLElement>('[data-rows]')!
  const moreEl = root.querySelector<HTMLElement>('[data-more]')!
  const countEl = root.querySelector<HTMLElement>('[data-count]')!
  const searchEl = root.querySelector<HTMLInputElement>('[data-search]')!
  searchEl.placeholder = s.find

  const avatar = (p: number) => {
    const a = ws.people[p][1]
    return a ? `https://avatars.githubusercontent.com/${a}?s=32&v=4` : ''
  }
  const rowHTML = (it: Item, fresh: boolean) => {
    const kind = it.kind === 'p' ? (it.draft ? 'git_pull_request_draft' : 'git_pull_request') : 'issue_opened'
    const what = it.kind === 'p' ? (it.draft ? s.draftPr : s.pr) : s.issue
    const labels = it.labels
      .slice(0, 2)
      .map((l) => `<span class="tag"><i style="background:#${ws.labels[l][1]}"></i>${esc(ws.labels[l][0])}</span>`)
      .join('')
    const ck =
      it.checks === 's'
        ? `<span class="ck-s" title="${s.passing}">${icon('check')}</span>`
        : it.checks === 'f'
          ? `<span class="ck-f" title="${s.failing}">${icon('x')}</span>`
          : it.checks === 'p'
            ? `<span class="ck-p" title="${s.running}">${icon('dot_fill')}</span>`
            : ''
    const rv =
      it.kind === 'p' && it.review === 'a'
        ? `<span class="rv-a" title="${s.approved}">${icon('check_circle_fill')}</span>`
        : it.kind === 'p' && it.review === 'c'
          ? `<span class="rv-c" title="${s.changes}">${icon('x_circle_fill')}</span>`
          : ''
    const conf = it.conflicts ? `<span class="conf">${s.conflicts}</span>` : ''
    const size =
      it.kind === 'p'
        ? `<span class="size" dir="ltr"><span class="a">+${n(it.added)}</span> <span class="d">−${n(it.removed)}</span></span>`
        : ''
    const cm = it.comments
      ? `<span class="cm" title="${s.comments(it.comments)}">${icon('comment')}${n(it.comments)}</span>`
      : '<span class="cm"></span>'
    const av = avatar(it.author)
    const [, name] = ws.repos[it.repo]
    const when = fresh ? s.justNow : ago(it.updated)
    return `<div class="row${fresh ? ' fresh' : ''}" role="listitem">${fresh ? '<span class="dot"></span>' : ''}<span class="ic" title="${what}">${icon(kind)}</span><div class="main"><div class="t"><span class="tt" dir="auto">${ticks(it.title)}</span>${labels}</div><div class="meta"><span class="ref" dir="ltr">${esc(name)}#${it.number}</span>${av ? `<img src="${av}" alt="" loading="lazy" width="16" height="16">` : ''}<span class="by">${esc(s.by(ws.people[it.author][0]))}</span><span class="upd">${esc(s.updated(when))}</span></div></div><div class="side">${conf}${size}${rv}${ck}${cm}</div></div>`
  }

  let menu: HTMLElement | null = null
  const closeMenu = () => {
    menu?.remove()
    menu = null
  }

  const chipHTML = (f: Facet, v: string, c: number) =>
    `<button class="chip" type="button" data-f="${f.key}" data-v="${v}" aria-pressed="${picked.get(f.key)!.has(v)}">${esc(f.name(v))}<span class="num">${n(c)}</span></button>`

  const facetButton = (f: Facet) => {
    const want = picked.get(f.key)!
    const label =
      want.size === 1 ? `${f.title}: ${f.name([...want][0])}` : want.size ? `${f.title} · ${want.size}` : f.title
    return `<button class="chip facet" type="button" data-menu="${f.key}" aria-haspopup="true" aria-pressed="${want.size > 0}">${esc(label)}${icon('chevron_down')}</button>`
  }
  const render = () => {
    const t = terms()
    const pool = t.length ? items.filter((it) => typed(it, t)) : items
    const counts = count(pool)
    const shown = pool.filter((it) => matches(it))
    countEl.textContent = n(shown.length)

    const group = (key: string, values: string[]) => {
      const f = facets.find((x) => x.key === key)!
      return `<span class="group">${values.map((v) => chipHTML(f, v, counts.get(key)!.get(v) ?? 0)).join('')}</span>`
    }
    chipsEl.innerHTML =
      group('kind', ['i', 'p']) +
      group('status', ['active', 'archived']) +
      facets
        .filter((f) => f.menu)
        .map(facetButton)
        .join('')

    // Five rows at most, fewer when the frame is short, and the count of the rest under them. The room is measured from
    // heights alone, since the scene centers what it holds.
    const scene = root.closest<HTMLElement>('.scene')
    const below = moreEl.offsetHeight || 40
    const above = rowsEl.getBoundingClientRect().top - root.getBoundingClientRect().top
    const head = scene?.querySelector<HTMLElement>('.scene-head')?.offsetHeight ?? 0
    const room = root.classList.contains('fit')
      ? Math.max(3, Math.min(5, Math.floor(((scene?.clientHeight ?? 0) - head - 16 - above - below) / 64)))
      : Math.max(3, Math.floor(rowsEl.clientHeight / 64) || 8)
    if (root.classList.contains('fit')) rowsEl.style.height = `${room * 64}px`
    const top = shown.slice(0, room)
    rowsEl.innerHTML = top.length
      ? top.map((it) => rowHTML(it, it === freshItem)).join('')
      : `<div class="empty">${s.nothing} · <button class="link" type="button" data-clear>${s.clear}</button></div>`
    const rest = shown.length - top.length
    moreEl.textContent = rest > 0 ? s.more(n(rest)) : ''
    opts.fresh(rowsEl.querySelector<HTMLElement>('.row.fresh'))
    if (menu) openMenu(menu.dataset.key!, counts)
  }

  const openMenu = (key: string, counts = count(terms().length ? items.filter((it) => typed(it, terms())) : items)) => {
    const f = facets.find((x) => x.key === key)!
    const button = chipsEl.querySelector<HTMLElement>(`[data-menu="${key}"]`)!
    const had = menu?.dataset.key === key ? (menu.querySelector('input')?.value ?? '') : ''
    const focus = menu?.dataset.key === key && document.activeElement === menu.querySelector('input')
    closeMenu()
    const values = [...counts.get(key)!.entries()].toSorted((a, b) => b[1] - a[1])
    const want = picked.get(key)!
    // Picked values stay listed even when nothing else leaves them a count.
    for (const v of want) if (!counts.get(key)!.has(v)) values.unshift([v, 0])
    menu = document.createElement('div')
    menu.className = 'menu'
    menu.dataset.key = key
    menu.setAttribute('role', 'dialog')
    menu.setAttribute('aria-label', f.title)
    const list = (filter: string) =>
      values
        .filter(([v]) => f.name(v).toLowerCase().includes(filter.toLowerCase()))
        .slice(0, 60)
        .map(
          ([v, c]) =>
            `<li><button type="button" data-v="${v}" aria-pressed="${want.has(v)}">${want.has(v) ? icon('check') : '<span></span>'}<span class="nm" dir="auto">${esc(f.name(v))}</span><span class="num">${n(c)}</span></button></li>`,
        )
        .join('')
    menu.innerHTML = `${values.length > 8 ? `<input type="search" placeholder="${s.find}" aria-label="${s.find}" value="${esc(had)}">` : ''}<ul>${list(had)}</ul>`
    document.body.append(menu)
    const r = button.getBoundingClientRect()
    const rtl = document.dir === 'rtl'
    menu.style.top = `${Math.min(r.bottom + 6, innerHeight - menu.offsetHeight - 8)}px`
    menu.style.left = `${Math.max(8, Math.min(rtl ? r.right - 260 : r.left, innerWidth - 268))}px`
    const input = menu.querySelector('input')
    input?.addEventListener('input', () => {
      menu!.querySelector('ul')!.innerHTML = list(input.value)
    })
    if (focus || !had) (input ?? menu.querySelector<HTMLElement>('li button'))?.focus({ preventScroll: true })
    menu.addEventListener('click', (e) => {
      const b = (e.target as Element).closest<HTMLElement>('li button')
      if (!b) return
      const v = b.dataset.v!
      if (want.has(v)) want.delete(v)
      else want.add(v)
      render()
    })
    menu.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        closeMenu()
        button.focus()
      }
    })
  }

  chipsEl.addEventListener('click', (e) => {
    const b = (e.target as Element).closest<HTMLElement>('button')
    if (!b) return
    if (b.dataset.menu) {
      if (menu?.dataset.key === b.dataset.menu) closeMenu()
      else openMenu(b.dataset.menu)
      return
    }
    // In a pair, picking one drops the other, and picking the lit one again shows both.
    const want = picked.get(b.dataset.f!)!
    const v = b.dataset.v!
    const was = want.has(v)
    want.clear()
    if (!was) want.add(v)
    render()
  })
  rowsEl.addEventListener('click', (e) => {
    if (!(e.target as Element).closest('[data-clear]')) return
    for (const set of picked.values()) set.clear()
    query = searchEl.value = ''
    render()
  })
  document.addEventListener('pointerdown', (e) => {
    if (menu && !menu.contains(e.target as Node) && !(e.target as Element).closest?.('[data-menu]')) closeMenu()
  })
  addEventListener('scroll', () => menu && closeMenu(), { passive: true })
  searchEl.addEventListener('input', () => {
    query = searchEl.value.trim()
    render()
  })
  addEventListener('keydown', (e) => {
    if (e.key !== '/' || e.metaKey || e.ctrlKey || (e.target as Element).closest('input, textarea')) return
    const r = root.getBoundingClientRect()
    if (r.bottom < 0 || r.top > innerHeight) return
    e.preventDefault()
    searchEl.focus({ preventScroll: true })
  })
  new ResizeObserver(() => render()).observe(root.parentElement!)
  render()
  return { rowHTML: (i: number) => rowHTML(items[i], false), items, freshItem }
}
