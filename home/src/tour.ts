// The tour of the pull request page: six screenshots of the real app, 1440 by 900, and a camera over them. On a wide
// window the steps pin beside the camera, and scrolling moves it from one step's part of the app to the next, the
// screenshots crossfading as it goes and the ring sliding to what the next step is about. On a phone, or without
// motion, each step shows its own still part of its screenshot under its text.
import { TOUR, type Rect } from './data/tour'

const FW = 1440
const FH = 900

/** The part of a screenshot the camera shows: from x, y, so wide, in the screenshot's pixels. */
interface View {
  x: number
  y: number
  w: number
}

const clamp = (x: number, a: number, b: number) => Math.min(1, Math.max(0, (x - a) / (b - a)))
const smooth = (t: number) => t * t * (3 - 2 * t)
const mix = (a: number, b: number, t: number) => a + (b - a) * t

/** The view that fits `focus` in a box of w by h, no closer than `max`, and never past the screenshot's edges. */
function viewOf(focus: Rect, w: number, h: number, max: number): View {
  const least = Math.max(w / FW, h / FH)
  const s = Math.min(max, Math.max(least, Math.min(w / focus[2], h / focus[3])))
  return keep(focus[0] + focus[2] / 2, focus[1] + focus[3] / 2, w / s, w, h)
}

function keep(cx: number, cy: number, vw: number, w: number, h: number): View {
  const vh = (vw * h) / w
  return { x: Math.min(FW - vw, Math.max(0, cx - vw / 2)), y: Math.min(FH - vh, Math.max(0, cy - vh / 2)), w: vw }
}

/** Halfway views: the center slides and the zoom changes by the same ratio each step. */
function between(a: View, b: View, t: number, w: number, h: number): View {
  const ah = (a.w * h) / w
  const bh = (b.w * h) / w
  const vw = a.w * (b.w / a.w) ** t
  return keep(mix(a.x + a.w / 2, b.x + b.w / 2, t), mix(a.y + ah / 2, b.y + bh / 2, t), vw, w, h)
}

function film(el: HTMLElement, v: View, w: number) {
  const s = w / v.w
  el.style.transform = `translate(${(-v.x * s).toFixed(1)}px, ${(-v.y * s).toFixed(1)}px) scale(${s.toFixed(4)})`
}

/** Where a rect of the screenshot lands in a box of width w showing the view v. */
const onScreen = (r: Rect, v: View, w: number): Rect => {
  const s = w / v.w
  return [(r[0] - v.x) * s, (r[1] - v.y) * s, r[2] * s, r[3] * s]
}

/** A ring at rest: its box and corner radius in the screenshot's pixels, so it moves and scales with the screenshot. */
interface Halo {
  box: Rect
  radius: number
}

/** The ring around `r` when the camera rests on view v of it, in a box of w by h: a pill around a line, a rounded box
 * around a block, close but clear of the text around it, and inside the box. */
function haloOf(r: Rect, v: View, w: number, h: number): Halo {
  const s = w / v.w
  const [x, y, rw, rh] = onScreen(r, v, w)
  // A line gets room around it; a block, whose neighbours sit right against it, hardly any.
  const pad = rh > 60 ? 3 : Math.min(9, Math.max(4, rh * 0.18))
  const x0 = Math.max(3, x - pad)
  const y0 = Math.max(3, y - pad)
  const x1 = Math.max(x0, Math.min(w - 3, x + rw + pad))
  const y1 = Math.max(y0, Math.min(h - 3, y + rh + pad))
  return { box: [v.x + x0 / s, v.y + y0 / s, (x1 - x0) / s, (y1 - y0) / s], radius: Math.min((y1 - y0) / 2, 22) / s }
}

/** Draws a ring where its part of the screenshot is in view v. */
function ring(el: HTMLElement, halo: Halo, v: View, w: number) {
  const s = w / v.w
  const [x, y, rw, rh] = onScreen(halo.box, v, w)
  el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`
  el.style.width = `${rw.toFixed(1)}px`
  el.style.height = `${rh.toFixed(1)}px`
  el.style.borderRadius = `${(halo.radius * s).toFixed(1)}px`
}

/** The wash around what a step is about: clear over it, feathering out past its edges. */
function spot(el: HTMLElement, r: Rect) {
  const grow = 30
  el.style.transform = `translate(${(r[0] - grow).toFixed(1)}px, ${(r[1] - grow).toFixed(1)}px)`
  el.style.width = `${(r[2] + grow * 2).toFixed(1)}px`
  el.style.height = `${(r[3] + grow * 2).toFixed(1)}px`
}

/** On a phone the camera stays close to the ring, with some of what's around it. */
function closeUp(shot: { f: Rect; r: Rect }, w: number, h: number): View {
  const fw = Math.min(shot.f[2], Math.max(shot.r[2] + 24, 380), 500)
  const cx = Math.min(shot.f[0] + shot.f[2] - fw / 2, Math.max(shot.f[0] + fw / 2, shot.r[0] + shot.r[2] / 2))
  // A tall block shows from its top.
  const cy = shot.r[1] + Math.min(shot.r[3], 150) / 2
  return viewOf([cx - fw / 2, cy - 40, fw, 80], w, h, 1.05)
}

export function mountTour(root: HTMLElement, lang: 'en' | 'ar', still: boolean) {
  const data = TOUR[lang]
  const steps = [...root.querySelectorAll<HTMLElement>('.step')]
  const shots = steps.map((s) => s.querySelector<HTMLElement>('.shot')!)
  const films = shots.map((s) => s.querySelector<HTMLElement>('.film')!)
  const rings = shots.map((s) => s.querySelector<HTMLElement>('.shot-ring')!)
  const spots = shots.map((s) => s.querySelector<HTMLElement>('.shot-spot')!)
  const cam = root.querySelector<HTMLElement>('.cam')!
  const pinRing = root.querySelector<HTMLElement>('.tour-ring')!
  const pinSpot = root.querySelector<HTMLElement>('.tour-spot')!
  const last = steps.length - 1
  let flat = false
  let W = 0
  let H = 0
  let views: View[] = []
  let halos: Halo[] = []
  let on = -1

  const show = (now: number) => {
    if (now === on) return
    on = now
    steps.forEach((s, k) => s.classList.toggle('on', k === on))
    marks.forEach((b, k) => (k === on ? b.setAttribute('aria-current', 'step') : b.removeAttribute('aria-current')))
    where.textContent = lang === 'ar' ? `${on + 1} من ${steps.length}` : `${on + 1} of ${steps.length}`
  }

  const frame = () => {
    if (flat) return
    const travel = root.offsetHeight - innerHeight
    const p = clamp(-root.getBoundingClientRect().top, 0, travel)
    // A little hold at both ends, then each step holds before the camera moves on.
    const t = clamp(p, 0.03, 0.97) * last
    const i = Math.min(last - 1, Math.floor(t))
    const u = t - i
    const m = smooth(clamp(u, 0.3, 0.85))
    const v = between(views[i], views[i + 1], m, W, H)
    const fade = smooth(clamp(m, 0.38, 0.62))
    shots.forEach((shot, k) => {
      const o = k === i ? 1 - fade : k === i + 1 ? fade : 0
      shot.style.opacity = o.toFixed(3)
      shot.classList.toggle('in', o > 0)
      if (o > 0) film(films[k], v, W)
    })
    // The ring and the wash stay on their step's part of the app and move with it. They fade as the camera sets off,
    // are gone while the screenshots change, and come back on the next step's part as the camera slows down to it.
    const k = u < 0.575 ? i : i + 1
    const o = (k === i ? 1 - smooth(clamp(u, 0.3, 0.52)) : smooth(clamp(u, 0.63, 0.86))).toFixed(3)
    ring(pinRing, halos[k], v, W)
    spot(pinSpot, onScreen(data[k].f, v, W))
    pinRing.style.opacity = o
    pinSpot.style.opacity = o
    show(m < 0.5 ? i : i + 1)
  }

  const layout = () => {
    flat = still || innerWidth < 900
    root.classList.toggle('flat', flat)
    if (flat) {
      const phone = innerWidth < 760
      shots.forEach((shot, k) => {
        const w = shot.clientWidth
        const h = Math.round(phone ? Math.min(340, Math.max(240, w * 0.78)) : Math.min(520, w * 0.6))
        shot.style.setProperty('--shoth', `${h}px`)
        const v = phone ? closeUp(data[k], w, h) : viewOf(data[k].f, w, h, data[k].max)
        film(films[k], v, w)
        const r = onScreen(data[k].r, v, w)
        ring(rings[k], haloOf(data[k].r, v, w, h), v, w)
        // A ring that would only trace the picture's own edge says nothing.
        rings[k].hidden = r[2] * r[3] > w * h * 0.6
        spot(spots[k], onScreen(data[k].f, v, w))
        shot.style.opacity = ''
      })
      return
    }
    H = Math.round(Math.min(780, innerHeight - 64 - Math.min(56, Math.max(20, innerHeight * 0.05)) - 32))
    root.style.setProperty('--camh', `${H}px`)
    W = cam.clientWidth
    root.style.setProperty('--camw', `${W}px`)
    root.style.setProperty('--caml', `${cam.offsetLeft}px`)
    root.style.setProperty('--camt', `${cam.offsetTop}px`)
    views = data.map((d) => viewOf(d.f, W, H, d.max))
    halos = data.map((d, k) => haloOf(d.r, views[k], W, H))
    on = -1
    frame()
  }

  // One tick per step over the words, the current one in ink, and where the tour is in words. A tick takes the camera
  // to its step.
  const ticks = document.createElement('div')
  ticks.className = 'ticks'
  ticks.setAttribute('role', 'group')
  ticks.setAttribute('aria-label', lang === 'ar' ? 'الخطوات' : 'Steps')
  const marks = steps.map((s, k) => {
    const b = document.createElement('button')
    b.type = 'button'
    b.setAttribute('aria-label', s.querySelector('h3')!.textContent.trim())
    b.addEventListener('click', () => {
      const travel = root.offsetHeight - innerHeight
      const p = 0.03 + ((k + (k ? 0.1 : 0)) / last) * 0.94
      const top = root.getBoundingClientRect().top + scrollY + Math.min(1, p) * travel
      scrollTo({ top, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
    })
    return b
  })
  const where = document.createElement('span')
  ticks.append(...marks, where)
  root.querySelector('.tour-text')!.prepend(ticks)

  addEventListener('scroll', frame, { passive: true })
  addEventListener('resize', layout)
  layout()
  void document.fonts.ready.then(layout)
}
