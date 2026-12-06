import './style.css'
import { mountDemo, type Workspace } from './demo'
import { mountPair } from './pair'
import { mountSwap } from './swap'
import { mountTour } from './tour'

const root = document.documentElement
const pin = document.querySelector<HTMLElement>('.pin')!
const stage = document.querySelector<HTMLElement>('.stage')!
const lede = document.querySelector<HTMLElement>('.lede')!
const word = document.querySelector<SVGSVGElement>('.word')!
const gloss = document.querySelector<HTMLElement>('.gloss')!
const brand = document.querySelector<HTMLElement>('.brand svg')!
const ringSvg = document.querySelector<SVGSVGElement>('.ring')!
const ring = ringSvg.querySelector('circle')!
const scene = document.querySelector<HTMLElement>('.scene')!
const still = matchMedia('(prefers-reduced-motion: reduce)')
const rtl = root.dir === 'rtl'

const clamp = (x: number, a: number, b: number) => Math.min(1, Math.max(0, (x - a) / (b - a)))
const out = (t: number) => 1 - (1 - t) ** 3
const inOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2)
const px = (name: string, v: number) => pin.style.setProperty(name, `${Math.round(v * 10) / 10}px`)

// The word's strokes as boxes, in its font units: x from, x to, and how high it rises above the baseline. The tail
// of the final م hangs below it, from x 3 to 110.
const STROKES = [
  [3, 211, 343],
  [211, 477, 509],
  [578, 679, 687],
  [617, 1014, 311],
  [1019, 1470, 278],
  [1304, 1465, 526],
] as const
const RING = { x: 1384.5, y: -445.5, r: 58, w: 44 }

// The first frame, placed from the window: the headline at the top of the column, the word at its far end on the
// baseline near the bottom, the tail running off the page, and the gloss in the margin beside it. In Arabic it mirrors.
let word0 = { x: 0, y: 0, w: 0 }
const layout = () => {
  const W = pin.clientWidth
  const H = innerHeight
  const gut = Math.min(72, Math.max(18, W * 0.045))
  const cw = Math.min(W - gut * 2, 1296)
  const cl = (W - cw) / 2
  px('--cl', cl)
  px('--cw', cw)
  const phone = W < 760
  pin.classList.remove('short')
  const place = () => {
    const lt = 64 + (phone ? 22 : Math.min(88, Math.max(28, H * 0.08)))
    const lw = phone ? cw : Math.min(640, cw * 0.58)
    px('--lt', lt)
    px('--lw', lw)
    px('--ll', rtl ? cl + cw - lw : cl)
    // The headline sets the page's largest size, which the close repeats.
    root.style.setProperty('--h1', `${phone ? 32 : Math.round(Math.min(64, Math.max(36, W * 0.044)))}px`)
    const lb = lt + lede.offsetHeight
    if (phone) {
      // Under the headline, the column's width, the tail just inside the window.
      let ww = cw
      const gh = gloss.offsetHeight
      const fits = (w: number) => lb + 28 + (w / 1467) * (687 + 358) + 10 + gh < H - 12
      while (!fits(ww) && ww > 220) ww -= 4
      const k = ww / 1467
      const wl = rtl ? cl + cw - ww : cl
      // What room is left goes above and below the word alike, so the frame doesn't end in a blank band.
      const spare = Math.max(0, H - 12 - (lb + 28 + k * (687 + 358) + 10 + gh))
      const wt = lb + 28 + spare / 2
      return { ww, wl, wt, k, base: wt + 687 * k, lb, gl: cl, gw: cw, below: true }
    }
    const bm = Math.min(96, Math.max(28, H * 0.09))
    const base = H - bm
    let ww = Math.min(cw * 0.8, 1080)
    const hits = (w: number) => {
      const k = w / 1467
      const wl = rtl ? cl : cl + cw - w
      return STROKES.some(([a, b, h]) => {
        const x0 = wl + (a - 3) * k
        const x1 = wl + (b - 3) * k
        const top = base - h * k
        const lx0 = rtl ? cl + cw - lw : cl
        return x1 > lx0 - 32 && x0 < lx0 + lw + 32 && top < lb + 32
      })
    }
    while (hits(ww) && ww > 300) ww -= 8
    const k = ww / 1467
    const wl = rtl ? cl : cl + cw - ww
    return {
      ww,
      wl,
      wt: base - 687 * k,
      k,
      base,
      lb,
      gl: cl,
      gw: rtl ? cl + cw - (wl + ww) - 40 : wl - cl - 40,
      below: false,
    }
  }
  let f = place()
  if (!phone && f.ww < 460) {
    pin.classList.add('short')
    f = place()
  }
  px('--ww', f.ww)
  px('--wl', f.wl)
  px('--wt', f.wt)
  // Without motion the page scrolls on past the first frame, so the tail is cut where the frame ends.
  px('--clipb', Math.max(0, f.wt + (f.ww * 1045) / 1467 - H))
  word0 = { x: f.wl, y: f.wt, w: f.ww }
  // The gloss: beside the word, its last line on the baseline; on a phone, under the baseline past the tail.
  px('--gw', Math.max(0, f.gw))
  px('--gl', rtl && !f.below ? cl + cw - f.gw : f.gl)
  const gh = gloss.offsetHeight
  const gt = f.below ? f.base + 358 * f.k + 10 : f.base - gh
  px('--gt', gt)
  pin.style.setProperty('--gv', f.gw >= 180 && gt > f.lb + 16 && gt + gh < H - 8 ? 'visible' : 'hidden')
}

const ringAt = (x: number, y: number, r: number, w: number) => {
  ring.setAttribute('cx', x.toFixed(2))
  ring.setAttribute('cy', y.toFixed(2))
  ring.setAttribute('r', Math.max(r, 0.1).toFixed(2))
  ring.setAttribute('stroke-width', w.toFixed(2))
}

let freshRow: HTMLElement | null = null
let landed = false
const frame = () => {
  if (still.matches) return
  const H = pin.offsetHeight
  const travel = stage.offsetHeight - H
  const p = clamp(-stage.getBoundingClientRect().top, 0, travel)
  const phone = pin.clientWidth < 760

  // The headline and the gloss leave first.
  root.style.setProperty('--lede', String(1 - out(clamp(p, 0, 0.1))))

  // The word shrinks into the header's mark, its dot with it, so it reads زمام all the way.
  // On a phone the mark is already in the header, so the word fades where it stands instead.
  const a = phone ? 0 : inOut(clamp(p, 0.03, 0.34))
  const b = brand.getBoundingClientRect()
  const scale = 1 + (b.width / word0.w - 1) * a
  const dx = (b.left - word0.x) * a
  const dy = (b.top - word0.y) * a
  word.style.transform = `translate(${dx}px, ${dy}px) scale(${scale})`
  const swap = phone ? out(clamp(p, 0.04, 0.22)) : clamp(p, 0.3, 0.34)
  word.style.opacity = String(1 - swap)
  root.style.setProperty('--brand', String(phone ? 1 : swap))
  root.style.setProperty('--bar', String(clamp(p, 0.22, 0.34)))

  // The list rises under it, and its notes follow.
  const rise = out(clamp(p, 0.05, 0.46))
  root.style.setProperty('--rise', String(rise))
  root.style.setProperty('--intro', String(out(clamp(p, 0.34, 0.56))))
  root.style.setProperty('--note1', String(out(clamp(p, 0.52, 0.64))))
  root.style.setProperty('--note2', String(out(clamp(p, 0.7, 0.82))))

  // Then a ring of fresh ink drops from the mark's dot onto the row that just changed, and stays there as its mark.
  const k = word0.w / 1467
  const rx = word0.x + dx + (RING.x - 3) * k * scale
  const ry = word0.y + dy + (RING.y + 687) * k * scale
  const dot = freshRow?.querySelector('.dot')?.getBoundingClientRect()
  const ex = dot ? dot.left + dot.width / 2 : rx
  const ey = dot ? dot.top + dot.height / 2 - (1 - rise) * H : ry
  // On a phone the word fades where it stands, so the drop leaves at once.
  const d = inOut(phone ? clamp(p, 0.06, 0.42) : clamp(p, 0.38, 0.6))
  const x = rx + (ex - rx) * d
  // It falls a little ahead of where it slides, as a drop would.
  const y = ry + (ey - ry) * (1 - (1 - d) ** 2)
  ringAt(
    x,
    y,
    RING.r * k * scale + (4.75 - RING.r * k * scale) * d,
    RING.w * k * scale + (2.5 - RING.w * k * scale) * d,
  )
  // With the row filtered out of the list, the drop has nowhere to land, so it doesn't show.
  ringSvg.style.opacity = dot || d === 0 ? '' : '0'

  const now = p >= 0.6 && !!dot
  if (now !== landed) {
    landed = now
    pin.classList.toggle('landed', landed)
  }
}

// The notes beside the list sit level with the rows they are about.
const placeGlosses = () => {
  const box = scene.querySelector<HTMLElement>('.glosses')!.getBoundingClientRect()
  const at = (key: string, row: Element | null | undefined) => {
    const g = scene.querySelector<HTMLElement>(`[data-g="${key}"]`)!
    if (!row) return g.style.setProperty('--v', 'hidden')
    const r = row.getBoundingClientRect()
    g.style.setProperty('--y', `${r.top + r.height / 2 - box.top}px`)
    g.style.setProperty('--v', 'visible')
  }
  at('fresh', freshRow)
  const rows = [...scene.querySelectorAll('.row')]
  at('glance', rows.slice(2).find((r) => r.querySelector('.conf, .ck-f, .rv-a, .rv-c')) ?? rows[3])
}

const refresh = () => {
  layout()
  frame()
  placeGlosses()
}
addEventListener('scroll', frame, { passive: true })
addEventListener('resize', refresh)
still.addEventListener('change', () => location.reload())
root.classList.toggle('still', still.matches)
refresh()
void document.fonts.ready.then(refresh)

// The list loads after the first frame: it is a real workspace, some 200 KB.
void import('./data/workspace.json').then(({ default: ws }) => {
  mountDemo(document.querySelector('[data-demo]')!, ws as unknown as Workspace, {
    fresh: (row) => {
      freshRow = row
      frame()
      placeGlosses()
    },
  })
})

// The ring returns further down: each one draws itself the first time it comes into view.
root.classList.add('ready')
const draws = new IntersectionObserver(
  (entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue
      e.target.classList.add('drawn')
      draws.unobserve(e.target)
    }
  },
  { threshold: 0.6 },
)
for (const el of document.querySelectorAll('.tour-ring, .shot-ring, .ringed, .word-sm')) draws.observe(el)

mountSwap(document.querySelector('[data-swap]')!)
mountTour(document.querySelector('[data-tour]')!, rtl ? 'ar' : 'en', still.matches)
mountPair(document.querySelector('[data-pair]')!)
