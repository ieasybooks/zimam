// Where the page is, read once a frame: how far every scene has come, where its places are, and what the wall is dyed.
// The words, the cords and the wall all go by this, so nothing can run ahead of anything else.
import { tools } from '../kit/index.js'
import type { Page, Part } from '../kit/index.js'
import { AT, type Box, type Stage } from './lays'

const { clamp, mix, range, smooth } = tools
const LAYS = ['hang', 'one', 'crowd', 'eye', 'word', 'sign', 'combed', 'hooks', 'line', 'held'] as const

type Color = [number, number, number]
export interface Front {
  // 1 from a line downward, 2 from a place outward, 3 all of it at once.
  kind: 1 | 2 | 3
  x: number
  y: number
  far: number
  color: Color
}
export interface Scene extends Part {
  s: Stage
  base: Color
  fronts: Front[]
  // The wall's color in the middle of the screen, for the light it throws back.
  around: Color
  resized: number
  // The last rope was pulled: the wall takes the next dye.
  dip: (x: number, y: number) => void
}

const parse = (hex: string): Color => {
  const n = parseInt(hex.slice(1), 16)
  return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255].map((v) => v ** 2.2) as Color
}
const css = (c: Color) => `rgb(${c.map((v) => Math.round(v ** (1 / 2.2) * 255)).join(' ')})`
const bright = (c: Color) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
const blend = (a: Color, b: Color, t: number) => a.map((v, i) => mix(v, b[i], t)) as Color
// How long the story's clock runs.
const STORY = 5.5
// Past this an uneven edge is off the screen for good.
const FRINGE = 130

const box = (r: { left: number; top: number; width: number; height: number }, dy = 0): Box => ({
  x: r.left,
  y: r.top - dy,
  w: r.width,
  h: r.height,
})

export function stage(P: Page): Scene {
  const root = P.root
  const $ = (q: string) => root.querySelector<HTMLElement>(q)!
  const sections = P.all('[data-wall]').map((el) => ({ el, dyes: el.dataset.wall!.split(' ').map(parse) }))
  const story = sections.findIndex((x) => x.dyes.length > 1)
  const last = sections.length - 1
  const pin = $('.story [data-pin]')
  const bar = $('.bar')
  const places = LAYS.map((name) => [name, $(`[data-place="${name}"]`)] as const)
  const parts = (['list', 'reason', 'read', 'link', 'end'] as const).map((name) => [name, $(`.${name}`)] as const)
  const end = $('.end')
  const paragraph = $('.reason p')
  const theme = root.ownerDocument.querySelector<HTMLMetaElement>('meta[name=theme-color]')!
  // All of them dark enough for the light ink.
  const DIPS = ['#c7311f', '#1c6a58', '#7b2a55', '#0e1742', '#2b52cf'].map(parse)
  let dips: { x: number; y: number; at: number; color: Color }[] = []
  let dipped = 0
  let resting: Color | null = null
  let dark: boolean | null = null
  let was = ''

  const s: Stage = {
    t: 0,
    W: P.w,
    H: P.h,
    bar: 64,
    r: 8,
    n: 0,
    phone: P.phone,
    calm: P.calm,
    rtl: root.ownerDocument.dir === 'rtl',
    open: [],
    leave: 0,
    d: 0,
    list: 0,
    reason: 0,
    read: 0,
    link: 0,
    end: 0,
    words: 0,
    tug: 0,
    aside: 0,
    box: Object.fromEntries(LAYS.map((k) => [k, { x: 0, y: 0, w: 0, h: 0 }])) as Stage['box'],
  }
  const self: Scene = {
    name: 'stage',
    s,
    base: sections[0].dyes[0],
    fronts: [],
    around: sections[0].dyes[0],
    resized: 0,
    dip(x, y) {
      dips.push({ x, y, at: P.time, color: DIPS[dipped++ % DIPS.length] })
    },
    step(t) {
      const { h: H } = P
      if (s.W !== P.w || s.H !== P.h) self.resized++
      // The page's place is known to a fraction of a pixel. The browser puts it on a whole one.
      const part = P.y - P.win.scrollY
      Object.assign(s, { t: P.calm ? 2 : t, W: P.w, H, phone: P.phone })
      s.bar = bar.offsetHeight
      s.r = P.phone ? 4.8 : clamp(P.w / 236, 5, 9)
      for (const [name, el] of places) s.box[name] = box(P.rect(el))
      for (const [name, el] of parts) s[name] = (H - P.rect(el).top) / H
      const from = P.rect(sections[story].el).top - part
      // The one cord comes down to where it will hang, not to where that is now, below the screen.
      s.box.one.y -= Math.max(0, from)
      s.box.held.y -= Math.max(0, P.rect(end).top)
      // The first cords hang from the rail and go up with the page, not with it twice.
      s.box.hang.y = s.bar
      s.leave = clamp(1 - from / H, 0, 1)
      // The story is shorter on a phone, and the same.
      s.d = Math.min(STORY, (-from / (sections[story].el.offsetHeight - H)) * STORY)
      s.words = P.rect(paragraph).top

      // The wall.
      const top = sections.map((x) => P.rect(x.el).top)
      const i = Math.max(
        0,
        top.findLastIndex((y) => y < -FRINGE),
      )
      const fronts: Front[] = []
      let base = sections[i].dyes[0]
      if (i === story) {
        const c = sections[story].dyes
        const eye = s.box.eye
        const ex = eye.x + eye.w / 2
        const ey = eye.y + eye.h / 2
        const far = Math.hypot(s.W, H) + 260
        const soak = (a: number, z: number) => range(s.d, a, z) ** 1.5 * far * 1.02
        const night = smooth(range(s.d, 0.5, 1.7))
        const red = soak(AT.ring[0] - 0.02, AT.ring[0] + 0.62)
        const dawn = soak(AT.out[0] + 0.1, AT.out[1] + 0.12)
        // What a front has gone over is the wall now.
        const at = dawn >= far ? 3 : red >= far ? 2 : 0
        base = c[at]
        if (at < 1 && night > 0) fronts.push({ kind: 3, x: 0, y: 0, far: night, color: c[1] })
        if (at < 2 && red > 0)
          fronts.push({
            kind: 2,
            x: mix(s.rtl ? 0 : s.W, ex, range(s.d, 2.42, 2.9)),
            y: ey,
            far: red - 60,
            color: c[2],
          })
        if (at < 3 && dawn > 0) fronts.push({ kind: 2, x: ex, y: ey, far: dawn - 60, color: c[3] })
      }
      let under = sections[i].dyes[sections[i].dyes.length - 1]
      for (const [j, y] of top.entries()) {
        if (j <= i || y >= H + FRINGE) continue
        const color = sections[j].dyes[0]
        if (color.some((v, k) => v !== under[k])) fronts.push({ kind: 1, x: 0, y, far: 0, color })
        under = sections[j].dyes[sections[j].dyes.length - 1]
      }
      if (i === last || top[last] < H) {
        const far = Math.hypot(s.W, H) + 260
        const speed = (d: { at: number }) => (P.calm ? far : 60 + smooth(clamp((P.time - d.at) / 1.5)) * far - 60)
        if (i === last && resting) base = resting
        for (const d of dips) fronts.push({ kind: 2, x: d.x, y: d.y, far: speed(d), color: d.color })
        // A dye that has covered the wall is the wall now.
        const done = i === last ? dips.findLastIndex((d) => speed(d) >= far * 0.999) : -1
        if (done >= 0) {
          resting = dips[done].color
          dips = dips.slice(done + 1)
        }
      } else {
        dips = []
        resting = null
      }
      self.base = base
      self.fronts = fronts.slice(-4)

      const at = (x: number, y: number) => {
        let c = self.base
        for (const f of self.fronts) {
          if (f.kind === 3) c = blend(c, f.color, f.far)
          else if (f.kind === 1 ? y > f.y : Math.hypot(x - f.x, y - f.y) < f.far) c = f.color
        }
        return c
      }
      const now = at(s.W / 2, H * 0.55)
      self.around = blend(self.around, now, 0.18)
      const rail = at(s.W * (s.rtl ? 0.15 : 0.85), s.bar / 2)
      const key = css(rail)
      if (key !== was) {
        was = key
        theme.content = key
        const d = bright(rail) < (dark ? 0.21 : 0.17)
        if (d !== dark) {
          dark = d
          bar.classList.toggle('on-dark', d)
        }
        // Without WebGL there are no cords, and the wall is plain color.
        if (!root.classList.contains('has-cords')) {
          bar.style.background = key
          pin.style.background = css(at(s.W / 2, H / 2))
        }
      }
    },
  }
  return self
}
