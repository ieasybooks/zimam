import './style.css'
import { mount, part, tools } from '../kit/index.js'
import type { Page } from '../kit/index.js'
import { cords, type Cords } from './cords'
import { AT } from './lays'
import { mountList, type List, type Workspace } from './list'
import { mountReview, type Review } from './review'
import { scroller } from './scroll'
import { stage, type Scene } from './stage'
import { n, s as words } from './strings'
import { mountSwap } from './swap'

const { clamp, mix, range, smooth, spring, pull } = tools
const root = document.querySelector<HTMLElement>('[data-living]')!
const $ = (q: string) => root.querySelector<HTMLElement>(q)!
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches

let scene: Scene
let cord: Cords | null = null
part('cords', (page, el) => (cord = cords(page, el, scene)))

// The words of the pinned story come and go with the scroll: a headline word by word from behind its own line, and the
// small text with it. data-rise and data-show name their times in lays.ts.
type When = 'one' | 'many' | 'pull' | 'name'
part('rise', (page: Page, el) => {
  const [a, b, c, d] = AT[el.dataset.rise as When]
  const parts: HTMLElement[] = []
  for (const node of Array.from(el.childNodes)) {
    const line = document.createDocumentFragment()
    for (const w of node.textContent!.split(/\s+/).filter(Boolean)) {
      const outer = document.createElement('span')
      const inner = document.createElement('span')
      outer.className = 'word-of'
      inner.textContent = w
      outer.append(inner)
      line.append(outer, ' ')
      parts.push(inner)
    }
    node.replaceWith(line)
  }
  let was = ''
  return {
    name: 'rise',
    el,
    step() {
      const { d: now } = scene.s
      const key = page.calm ? String(now >= a && now < c) : clamp(now, a - 0.01, d + 0.01).toFixed(4)
      if (key === was) return
      was = key
      const last = Math.max(1, parts.length - 1)
      // Far enough that nothing of a letter is left in its line. Arabic letters reach further out of theirs.
      const far = scene.s.rtl ? 186 : 142
      parts.forEach((w, i) => {
        const lag = (i / last) * 0.45
        const up = page.calm ? (key === 'true' ? 0 : 1) : 1 - range((now - a) / (b - a), lag, lag + 0.55)
        const off = page.calm ? 0 : range((now - c) / (d - c), lag, lag + 0.55)
        w.style.transform = `translate3d(0,${((up ** 3 - off ** 2) * far).toFixed(2)}%,0)`
        w.style.visibility = up >= 1 || off >= 1 ? 'hidden' : 'visible'
      })
    },
  }
})
part('show', (page: Page, el) => {
  const [a, b, c, d] = AT[el.dataset.show as When]
  return {
    name: 'show',
    el,
    step() {
      const { d: now } = scene.s
      const on = page.calm
        ? +(now >= a && now < c)
        : smooth(range(now, mix(a, b, 0.35), b + 0.1)) * (1 - range(now, c, mix(c, d, 0.7)))
      el.style.opacity = on.toFixed(3)
      el.style.visibility = on > 0.004 ? 'visible' : 'hidden'
    },
  }
})

// "Pull." is as wide as it has been pulled: the type's own width. Then it goes out with the rope.
part('stretch', (page: Page, el) => {
  // In Arabic it's the kashida that is pulled: the bar between the letters, as long as it takes.
  const bar = el.querySelector('[data-part=cord]')
  const end = el.querySelector('[data-part=end]')
  const [a, b, c] = AT.pull
  let was = -1
  return {
    name: 'stretch',
    el,
    step() {
      const { d: now, rtl, W, H } = scene.s
      const on = page.calm ? now >= a && now < c + 0.5 : now > a && now < AT.out[1]
      el.style.visibility = on ? 'visible' : 'hidden'
      if (!on || now === was) return
      was = now
      const u = page.calm ? 1 : range(now, AT.stretch[0], AT.stretch[1])
      // It gives a little past its length, and comes back.
      const wide = clamp(smooth(clamp(u * 1.16)) + Math.sin(clamp((u - 0.8) / 0.2) * Math.PI) * 0.025, 0, 1.03)
      const up = page.calm ? 0 : (1 - range(now, a, b)) ** 3
      const out = page.calm ? 0 : range(now, AT.out[0], AT.out[1]) ** 1.6
      el.style.transform = `translate3d(${(out * (rtl ? -1.15 : 1.15) * W).toFixed(1)}px,${(up * H * 0.9).toFixed(1)}px,0)`
      if (bar && end) {
        const x = 1500 * (1 - wide)
        const y = -0.1062 * x
        bar.setAttribute('d', `M${740 + x} ${-31 + y} ${798 + x} ${-183 + y} 2586 -373 2528 -221Z`)
        end.setAttribute('transform', `translate(${x} ${y})`)
      } else {
        el.style.setProperty('--wide', `${clamp(mix(62, 150, wide), 50, 150).toFixed(2)}%`)
        el.style.letterSpacing = `${mix(0.012, -0.03, clamp(wide)).toFixed(4)}em`
      }
    },
  }
})

// The tally: each cord that comes in brings its repository's open items with it.
let repos: [name: string, open: number][] = []
let busy = repos
part('tally', (page: Page, el) => {
  const name = el.parentElement!.querySelector<HTMLElement>('[data-tally-name]')!
  const [total, all] = [el.textContent, name.textContent]
  let was = -1
  return {
    name: 'tally',
    el,
    step() {
      if (!repos.length) return
      const u = page.calm ? 1 : range(scene.s.d, AT.crowd[0] + 0.1, AT.crowd[1] - 0.2)
      const k = u >= 1 ? repos.length : 1 + Math.floor(u * (repos.length - 1))
      if (k === was) return
      was = k
      const done = k === repos.length
      el.textContent = done ? total : n(repos.slice(0, k).reduce((a, r) => a + r[1], 0))
      name.textContent = done ? all : `+${n(repos[k - 1][1])} ${repos[k - 1][0]}`
    },
  }
})

// The one repository's name hangs under its cord, and goes where that goes.
part('under', (page: Page, el) => ({
  name: 'under',
  el,
  step() {
    if (scene.s.d > 1) return
    el.style.opacity = smooth(range(scene.s.leave, 0.5, 0.8)).toFixed(3)
    if (!cord) return
    const { x, y } = cord.tip(cord.first)
    const r = page.rect(el.parentElement!)
    el.style.transform = `translate3d(${(x - r.left).toFixed(1)}px,${(y - r.top + scene.s.r * 9).toFixed(1)}px,0) translateX(-50%)`
  },
}))

// The app hangs on its ropes: when they take its weight it swings, once.
part('sway', (page: Page, el) => {
  const a = spring(0)
  let seen = false
  return {
    name: 'sway',
    el,
    step(_t, dt) {
      if (page.calm) return
      const taken = scene.s.list > 1.08
      if (taken && !seen) a.v += 5
      seen = taken
      pull(a, 0, 26, 0.34, dt)
      if (Math.abs(a.x) < 0.02 && Math.abs(a.v) < 0.06) Object.assign(a, { x: 0, v: 0 })
      el.style.transform = a.x ? `rotate(${a.x.toFixed(3)}deg)` : ''
    },
  }
})

// On a phone the app is laid out for the phone, instead of a big one made small.
const phone = innerWidth < 760
const panel = (q: string) => {
  const el = $(q)
  if (phone) el.dataset.size = `${el.clientWidth} ${el.clientHeight}`
  const ui = el.querySelector<HTMLElement>('[data-ui]')!
  const [w, h] = el.dataset.size!.split(' ')
  Object.assign(ui.style, { width: `${w}px`, height: `${h}px` })
  ui.classList.toggle('narrow', phone)
  if (phone)
    for (const step of el.closest('section')!.querySelectorAll<HTMLElement>('[data-step]')) delete step.dataset.look
  return { el, ui }
}
const listPanel = panel('[data-list]')
const readPanel = panel('[data-review]')

const wheel = calm ? undefined : scroller(window)
const page = mount(root, { scroll: wheel, first: (p) => (scene = stage(p)) })

// What each step of the story shows in the list. It types by itself on the page's clock, so it can stop at any time.
const QUERY = 'hydration'
let list: List | null = null
let typing = { on: false, at: 0, shown: 0 }
const listStep = (i: number, tapped = false) => {
  typing = { on: i === 2 && !page.calm, at: page.time + 0.7, shown: 0 }
  if (i === 1)
    list?.set({
      picks: { kind: ['p'], review: ['a'], ...(tapped || page.calm ? { checks: ['s'] } : {}) },
      marked: false,
    })
  else list?.set(i === 2 && page.calm ? { query: QUERY } : {})
}
let step = -1
listPanel.el.addEventListener('living:step', (e) => listStep((step = (e as CustomEvent).detail.index)))
listPanel.el.addEventListener('living:tap', () => listStep(1, true))
listPanel.el.addEventListener('living:take', () => (typing.on = false))
page.add({
  name: 'typing',
  step(time) {
    if (!typing.on || !list) return
    const k = Math.min(QUERY.length, Math.floor((time - typing.at) * 11))
    if (k <= typing.shown) return
    typing.shown = k
    list.set({ query: QUERY.slice(0, k), marked: false })
    if (k === QUERY.length) typing.on = false
  },
})

let review: Review | null = null
let reading = 0
readPanel.el.addEventListener('living:step', (e) => review?.show((reading = (e as CustomEvent).detail.index)))
// The lines that moved make their way with the scroll, once the question over them has been read.
page.add({
  name: 'move',
  step: () => review?.move(page.calm ? 1 : range(page.progress(readPanel.el) * 4 - 1, 0.04, 0.48)),
})

// The data comes after the first screen: the page doesn't wait for it.
void Promise.all([import('./data/workspace.json'), import('./data/review.json')]).then(([ws, files]) => {
  const w = ws.default as unknown as Workspace
  const open = w.repos.map(([owner, name], i): [string, number] => [
    `${owner}/${name}`,
    w.items.reduce((k, it) => k + (it[1] === i ? 1 : 0), 0),
  ])
  repos = [open.find((r) => r[0] === 'nuxt/nuxt')!, ...open.filter((r) => r[0] !== 'nuxt/nuxt')]
  busy = repos.filter((r) => r[1] > 0)
  list = mountList(listPanel.ui, w, phone)
  review = mountReview(readPanel.ui, files.default as unknown as Parameters<typeof mountReview>[1], phone)
  if (step >= 0) listStep(step, true)
  review.show(reading)
})

mountSwap($('[data-swap]') as HTMLFormElement)

// A hand on a cord finds out which repository it is.
const tag = document.createElement('div')
tag.className = 'yarn-tag'
tag.setAttribute('aria-hidden', 'true')
tag.innerHTML = '<b dir="ltr"></b><span></span>'
root.append(tag)
const at = { x: spring(0), y: spring(0), show: spring(0), until: 0, on: -1 }
if (cord)
  (cord as Cords).onPluck = (i) => {
    const { d, reason, read } = scene.s
    if (!busy.length || page.pointer.seen <= 0) return
    if (!(d < 2.3 || (reason > 0.4 && read < 0.3))) return
    at.until = page.time + 0.7
    if (i === at.on) return
    at.on = i
    const first = (cord as Cords).first
    const [name, open] = busy[i === first ? 0 : 1 + ((i * 29) % (busy.length - 1))]
    tag.children[0].textContent = name
    tag.children[1].textContent = words.open(n(open))
  }
page.add({
  name: 'tag',
  step(t, dt) {
    // It stays as long as the cord is held.
    if (root.classList.contains('is-holding')) at.until = t + 0.25
    const on = t < at.until && !page.phone && at.on >= 0 && (cord?.from(at.on) ?? 999) < 90
    if (!on && at.show.x < 0.01) {
      tag.style.visibility = 'hidden'
      return
    }
    if (at.show.x < 0.02) Object.assign(at, { x: spring(page.pointer.x), y: spring(page.pointer.y) })
    pull(at.show, on ? 1 : 0, 220, 0.9, dt)
    pull(at.x, page.pointer.x, 640, 0.9, dt)
    pull(at.y, page.pointer.y, 640, 0.9, dt)
    const k = clamp(at.show.x, 0, 1.1)
    const flip = at.x.x > page.w - 260 ? -1 : 1
    tag.style.visibility = 'visible'
    tag.style.opacity = clamp(k * 1.6).toFixed(3)
    tag.style.transform = `translate3d(${at.x.x.toFixed(1)}px,${at.y.x.toFixed(1)}px,0) translate(${flip < 0 ? 'calc(-100% - 20px)' : '20px'},18px) rotate(${clamp(at.x.v * 0.005, -7, 7).toFixed(2)}deg) scale(${(0.8 + 0.2 * k).toFixed(3)})`
  },
})

// Links within the page go there on the same spring as the wheel.
root.addEventListener('click', (e) => {
  const a = (e.target as Element).closest<HTMLAnchorElement>('a[href^="#"]')
  const to = a && document.querySelector<HTMLElement>(a.hash)
  if (!to || !wheel) return
  e.preventDefault()
  wheel.glide(scrollY + to.getBoundingClientRect().top)
  history.replaceState(null, '', a.hash)
  to.focus({ preventScroll: true })
})

// The last rope is the visitor's to pull. Every pull dips the wall in the next dye.
const grip = $('[data-grip]')
const dip = () => {
  const { held } = scene.s.box
  scene.dip(held.x + held.w / 2, held.y)
}
grip.addEventListener('pointerdown', (e) => {
  grip.setPointerCapture(e.pointerId)
  cord?.grab(e.clientX, e.clientY)
})
grip.addEventListener('pointermove', (e) => cord?.drag(e.clientX, e.clientY))
for (const end of ['pointerup', 'pointercancel']) grip.addEventListener(end, () => (cord?.drop() ?? 0) > 46 && dip())
grip.addEventListener('click', (e) => {
  // From the keyboard: one good tug.
  if (e.detail) return
  cord?.grab(0, 0)
  cord?.drag(0, 190)
  setTimeout(() => {
    cord?.drop()
    dip()
  }, 240)
})
