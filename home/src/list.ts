// The list on the home page: a real workspace, saved from GitHub, filtered the way Zimam filters it. Every filter shows
// how many items picking it would leave, given the others. The story sets it, and so does the visitor.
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

export interface List {
  // The whole state at once, so every step of the story is right from wherever the visitor comes to it.
  set: (state: { picks?: Record<string, string[]>; query?: string; marked?: boolean }) => void
}

export function mountList(root: HTMLElement, ws: Workspace, narrow: boolean): List {
  root.innerHTML = `<div class="l-head"><h3>${s.title} <span class="num" data-count></span></h3><label class="l-find">${icon('search')}<span class="sr-only">${s.find}</span><input type="search" placeholder="${s.find}" data-search autocomplete="off" spellcheck="false"><kbd>/</kbd></label></div><div class="l-chips" data-chips></div><div class="l-rows" data-rows role="list"></div><p class="l-more" data-more></p>`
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
  // What GitHub had changed in the last hour, marked when the story asks what moved.
  const fresh = new Set(items.filter((it) => it.updated < 60))
  let marked = true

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

  // The part of a title that the search found, marked. Offsets hold only while folding keeps the title's length.
  const found = (title: string) => {
    const q = normalize(query)
    const flat = normalize(title)
    const at = q && !query.includes(':') && flat.length === title.length ? flat.indexOf(q) : -1
    if (at < 0) return ticks(title)
    return `${esc(title.slice(0, at))}<mark>${esc(title.slice(at, at + q.length))}</mark>${esc(title.slice(at + q.length))}`
  }
  const rowHTML = (it: Item) => {
    const [owner, name] = ws.repos[it.repo]
    const isPull = it.kind === 'p'
    const kind = isPull ? (it.draft ? 'git_pull_request_draft' : 'git_pull_request') : 'issue_opened'
    const labels = narrow
      ? ''
      : it.labels
          .slice(0, 1)
          .map((l) => `<span class="tag"><i style="background:#${ws.labels[l][1]}"></i>${esc(ws.labels[l][0])}</span>`)
          .join('')
    const checks = {
      s: `<span title="${s.passing}">${icon('check')}</span>`,
      f: `<span class="bad" title="${s.failing}">${icon('x')}</span>`,
      p: `<span class="run" title="${s.running}">${icon('dot_fill')}</span>`,
    }[it.checks]
    const review = {
      a: `<span class="ok" title="${s.approved}">${icon('check_circle_fill')}</span>`,
      c: `<span class="bad" title="${s.changes}">${icon('x_circle_fill')}</span>`,
    }[it.review]
    const size = isPull
      ? `<span class="size" dir="ltr"><span class="a">+${n(it.added)}</span> <span class="d">−${n(it.removed)}</span></span>`
      : ''
    const comments = `<span class="cm">${it.comments ? icon('comment') + n(it.comments) : ''}</span>`
    const face = ws.people[it.author][1]
    const by = narrow
      ? ''
      : `${face ? `<img src="https://avatars.githubusercontent.com/${face}?s=36&v=4" alt="" loading="lazy" width="17" height="17">` : ''}<span>${esc(s.by(ws.people[it.author][0]))}</span>`
    const isFresh = marked && fresh.has(it)
    const href = `https://app.zimam.codes/${owner}/${name}/${isPull ? 'pull' : 'issues'}/${it.number}`
    return `<a class="l-row${isFresh ? ' fresh' : ''}" role="listitem" href="${href}" target="_blank" rel="noopener"><span class="ic">${icon(kind)}</span><span><span class="l-t"><span dir="auto">${found(it.title)}</span>${labels}</span><span class="l-m"><span class="ref" dir="ltr">${esc(name)}#${it.number}</span>${by}<span class="upd">${esc(s.updated(ago(it.updated)))}</span></span></span><span class="l-side">${narrow ? '' : size}${isPull ? (review ?? '') + (checks ?? '') : ''}${narrow ? '' : comments}</span></a>`
  }

  let menu: HTMLElement | null = null
  const closeMenu = () => {
    menu?.remove()
    menu = null
  }
  const facet = (key: string) => facets.find((f) => f.key === key)!
  const chipHTML = (f: Facet, v: string, c: number) =>
    `<button class="chip" type="button" data-f="${f.key}" data-v="${v}" aria-pressed="${picked.get(f.key)!.has(v)}">${esc(f.name(v))}<span class="num">${n(c)}</span></button>`
  const menuButton = (f: Facet, counts: Map<string, Map<string, number>>) => {
    const want = [...picked.get(f.key)!]
    const label = want.length === 1 ? f.name(want[0]) : want.length ? `${f.title} · ${want.length}` : f.title
    const c = want.length === 1 ? `<span class="num">${n(counts.get(f.key)!.get(want[0]) ?? 0)}</span>` : ''
    return `<button class="chip" type="button" data-menu="${f.key}" aria-haspopup="true" aria-pressed="${want.length > 0}">${esc(label)}${c}${icon('chevron_down')}</button>`
  }
  const ROOM = narrow ? Math.max(3, Math.floor((root.offsetHeight - 160) / 74)) : 6
  const MENUS = narrow ? ['review', 'checks'] : ['repo', 'label', 'author', 'review', 'checks']

  const render = () => {
    const t = terms()
    const pool = t.length ? items.filter((it) => typed(it, t)) : items
    const counts = count(pool)
    const shown = pool.filter((it) => matches(it))
    countEl.textContent = n(shown.length)
    const kind = facet('kind')
    chipsEl.innerHTML =
      (narrow
        ? ''
        : `<span class="group">${['i', 'p'].map((v) => chipHTML(kind, v, counts.get('kind')!.get(v) ?? 0)).join('')}</span>`) +
      MENUS.map((key) => menuButton(facet(key), counts)).join('')
    rowsEl.innerHTML = shown.length
      ? shown.slice(0, ROOM).map(rowHTML).join('')
      : `<div class="l-empty">${s.nothing} · <button type="button" data-clear>${s.clear}</button></div>`
    const rest = shown.length - ROOM
    moreEl.textContent = rest > 0 ? s.more(n(rest)) : ''
    if (menu) openMenu(menu.dataset.key!, counts)
  }

  const openMenu = (key: string, counts?: Map<string, Map<string, number>>) => {
    const f = facet(key)
    const t = terms()
    const all = counts ?? count(t.length ? items.filter((it) => typed(it, t)) : items)
    const button = chipsEl.querySelector<HTMLElement>(`[data-menu="${key}"]`)!
    closeMenu()
    const want = picked.get(key)!
    const values = [...all.get(key)!.entries()].toSorted((a, b) => b[1] - a[1])
    for (const v of want) if (!all.get(key)!.has(v)) values.unshift([v, 0])
    menu = document.createElement('div')
    menu.className = 'l-menu'
    menu.dataset.key = key
    menu.setAttribute('role', 'dialog')
    menu.setAttribute('aria-label', f.title)
    menu.innerHTML = `<ul>${values
      .slice(0, 40)
      .map(
        ([v, c]) =>
          `<li><button type="button" data-v="${v}" aria-pressed="${want.has(v)}"><span class="nm" dir="auto">${esc(f.name(v))}</span><span class="num">${n(c)}</span></button></li>`,
      )
      .join('')}</ul>`
    chipsEl.append(menu)
    const end =
      document.dir === 'rtl' ? chipsEl.offsetWidth - button.offsetLeft - button.offsetWidth : button.offsetLeft
    menu.style.insetInlineStart = `${Math.max(8, Math.min(end, chipsEl.offsetWidth - 268))}px`
    menu.style.top = '42px'
    menu.addEventListener('click', (e) => {
      const v = (e.target as Element).closest<HTMLElement>('li button')?.dataset.v
      if (v === undefined) return
      e.stopPropagation()
      if (want.has(v)) want.delete(v)
      else want.add(v)
      closeMenu()
      render()
      chipsEl.querySelector<HTMLElement>(`[data-menu="${key}"]`)?.focus({ preventScroll: true })
    })
    menu.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return
      closeMenu()
      chipsEl.querySelector<HTMLElement>(`[data-menu="${key}"]`)?.focus({ preventScroll: true })
    })
  }

  chipsEl.addEventListener('click', (e) => {
    const b = (e.target as Element).closest<HTMLElement>('button')
    if (!b) return
    if (b.dataset.menu) {
      if (menu?.dataset.key === b.dataset.menu) return closeMenu()
      openMenu(b.dataset.menu)
      menu!.querySelector<HTMLElement>('li button')?.focus({ preventScroll: true })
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
    api.set({})
  })
  document.addEventListener('pointerdown', (e) => {
    if (menu && !menu.contains(e.target as Node) && !(e.target as Element).closest?.('[data-menu]')) closeMenu()
  })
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
  const api: List = {
    set({ picks = {}, query: q = '', marked: m = true }) {
      closeMenu()
      for (const [key, set] of picked) {
        set.clear()
        for (const v of picks[key] ?? []) set.add(v)
      }
      query = q
      searchEl.value = q
      marked = m
      render()
    },
  }
  render()
  return api
}
