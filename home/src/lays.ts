// How the cords lie in every scene. Nothing here knows about time passing except the wind: where a cord is follows only
// from where the page is, so the cords, the words and the wall move together, forward and back, and stop when it stops.
// Between two scenes a cord is never moved across: it's threaded in along its own path, or drawn out along it.
import { tools } from '../kit/index.js'
import { DOT, STROKES } from './data/word'
import { FIXED, M, type Pose } from './rope'

const { clamp, mix, range, smooth } = tools
const TAU = Math.PI * 2

// The story's clock, in screens scrolled since its scene was pinned.
export const AT = {
  // The words of each part: when they come in and go out.
  one: [-9, -8, 0.42, 0.66],
  many: [0.86, 1.16, 2.3, 2.56],
  pull: [2.58, 2.86, 3.66, 3.96],
  name: [4.82, 5.12, 99, 100],
  crowd: [0.46, 1.98],
  // How long one of them takes.
  each: 0.78,
  tighten: [2.3, 3.2],
  ring: [2.44, 3.3],
  stretch: [2.62, 3.36],
  out: [3.62, 4.2],
  ringToDot: [3.98, 4.72],
  write: [4.12, 5.05],
} as const

export interface Box {
  x: number
  y: number
  w: number
  h: number
}
export interface Stage {
  t: number
  W: number
  H: number
  bar: number
  // Half the width of a cord.
  r: number
  n: number
  phone: boolean
  calm: boolean
  rtl: boolean
  // 0 while the page opens and the cords come down, 1 when they hang.
  open: number[]
  // How far the first screen has been scrolled away, in screens, and where the story is on its clock.
  leave: number
  d: number
  // Sections coming in: 0 when the top of one is at the bottom of the screen, 1 when it's at the top, and on.
  list: number
  reason: number
  read: number
  link: number
  end: number
  // Where the paragraph about the name starts.
  words: number
  // How far the visitor has pulled the last rope down.
  tug: number
  // And how far to the side.
  aside: number
  box: Record<'hang' | 'one' | 'crowd' | 'eye' | 'word' | 'sign' | 'combed' | 'hooks' | 'line' | 'held', Box>
}
export interface Cord {
  r: number[]
  // Its place from left to right when they're sorted by color.
  sorted: number
  // Which stroke of the word it writes, which of that stroke's cords it is, where across it, and whether it's seen
  // there: a stroke takes as many side by side as it has room for, and the others lie under them.
  stroke: number
  lane: number
  many: number
  across: number
  under: boolean
  turn: number
}
export interface RingAt {
  x: number
  y: number
  r: number
  tube: number
  yaw: number
  pitch: number
}

// A path as evenly spaced points. A cord is a window on it.
interface Path {
  x: Float32Array
  y: Float32Array
  w: Float32Array
  long: number
}
const evenly = (xs: number[], ys: number[], ws: number[] | null, k: number): Path => {
  const at = [0]
  for (let i = 1; i < xs.length; i++) at.push(at[i - 1] + Math.hypot(xs[i] - xs[i - 1], ys[i] - ys[i - 1]))
  const long = at[at.length - 1]
  const out: Path = { x: new Float32Array(k), y: new Float32Array(k), w: new Float32Array(k), long }
  let j = 0
  for (let i = 0; i < k; i++) {
    const want = (long * i) / (k - 1)
    while (j < at.length - 2 && at[j + 1] < want) j++
    const t = clamp((want - at[j]) / (at[j + 1] - at[j] || 1))
    out.x[i] = mix(xs[j], xs[j + 1], t)
    out.y[i] = mix(ys[j], ys[j + 1], t)
    out.w[i] = ws ? mix(ws[j], ws[j + 1], t) : 1
  }
  return out
}
const spot = { x: 0, y: 0, w: 1 }
// The place a px along a path. Before its start and past its end it goes on straight.
const on = (p: Path, a: number, dx: number, dy: number) => {
  const k = p.x.length - 1
  const f = (a / p.long) * k
  if (f <= 0) {
    spot.x = p.x[0] + dx * a
    spot.y = p.y[0] + dy * a
    spot.w = p.w[0]
    return
  }
  const i = Math.min(k - 1, Math.floor(f))
  const t = f - i
  spot.x = p.x[i] + (p.x[i + 1] - p.x[i]) * t
  spot.y = p.y[i] + (p.y[i + 1] - p.y[i]) * t
  spot.w = mix(p.w[i], p.w[i + 1], clamp(t))
}

// Which way round a bundle a cord is, so only the ones in front are drawn.
const bundle = { off: 0, z: 0 }
const inBundle = (i: number, n: number, turn: number) => {
  const rr = Math.sqrt((i + 0.6) / n)
  const a = i * 2.39996 + turn
  bundle.off = rr * Math.sin(a)
  bundle.z = rr < 0.52 ? -1 : Math.cos(a)
}
const thick = (z: number) => clamp(z * 2.6 + 0.75)
const shade = (z: number) => 0.5 + 0.5 * clamp(z + 0.25)

const put = (P: Pose, j: number, x: number, y: number, w: number, lum: number, hold: number, weigh: number) => {
  P.x[j] = x
  P.y[j] = y
  P.w[j] = w
  P.lum[j] = lum
  P.hold[j] = hold
  P.weigh[j] = weigh
}
const set = (P: Pose, damp: number, tight: number, give: number, tail: number, touch: number, from: number) =>
  Object.assign(P, { damp, tight, give, tail, touch, from, lean: 0, next: -1 })

const VIEW = [3, -687, 1467, 1045] as const
const seeded = (s: number) => () => (s = (s * 16807) % 2147483647) / 2147483647

const gone = (P: Pose) => {
  for (let j = 0; j < M; j++) put(P, j, -500, -500 - j, 1, 1, 100, 0)
  set(P, 1, 0, 0, 1, 1, 0)
}

// A cord that only hangs: straight down from the rail, and the rest is weight and wind.
const drop = (P: Pose, s: Stage, x: number, long: number, up: number, w: number, from: number, lean: number) => {
  const top = -46
  for (let j = 0; j < M; j++) {
    const y = top + ((long - top) * j) / (M - 1) - up
    const rail = y < s.bar + 2
    put(P, j, x, y, w, 1, rail ? FIXED : 0, rail ? 0 : 1)
  }
  set(P, 1, 0, 0, 1, 1, from)
  P.lean = lean
}

// The app hangs from the ring: the rope comes down to it, and half the cords go to each corner.
const signRing = (s: Stage) => {
  const c = s.box.sign
  const b = s.calm ? 1 : smooth(range(s.list, 0.68, 1.06))
  return { x: c.x + c.w / 2, y: mix(-110, c.y - c.h, b) }
}

// How far above its place the last rope still is.
const heldUp = (s: Stage) => (s.calm ? 0 : (1 - smooth(range(s.end, 0.6, 1.2))) * s.H)

export function lays(n: number, rtl: boolean, phone: boolean) {
  const rnd = seeded(11)
  const all: Cord[] = Array.from({ length: n }, () => ({
    r: Array.from({ length: 6 }, rnd),
    sorted: 0,
    stroke: 0,
    lane: 0,
    many: 1,
    across: 0,
    under: false,
    turn: 0,
  }))
  // The cord the story starts with hangs where its one repository will.
  const first = Math.floor(n * (phone ? 0.5 : rtl ? 0.276 : 0.724))
  all[first].r[4] = 0.66
  all[first].r[0] = 0.5

  // How many cords write each stroke, by how wide it is.
  const share = STROKES.map((P) => Math.max(...P.map((p) => p[2])) ** 0.7)
  const sum = share.reduce((a, b) => a + b, 0)
  const counts = share.map((s) => Math.max(5, Math.round((s / sum) * n)))
  counts[3] += n - counts.reduce((a, b) => a + b, 0)
  let at = 0
  counts.forEach((many, stroke) => {
    for (let j = 0; j < many; j++) Object.assign(all[at + j], { stroke, lane: j, many, turn: j / many })
    at += many
  })

  let tangled: { p: Path; ox: number; oy: number; stop: number }[] = []
  let order: number[] = []
  let written: { path: Path; lead: number; long: number }[] = []
  const combing: number[] = []
  let letters = { f: 1, x: 0, y: 0 }

  // The paths that hold still are laid out once for a size of screen.
  const layOut = (s: Stage) => {
    const { W, H } = s
    all.forEach((k, i) => (combing[k.sorted] = i))
    const c = s.box.crowd
    const cx = c.x + c.w / 2 - W / 2
    const cy = c.y + c.h / 2 - H / 2
    const bw = c.w / 2 + (phone ? 10 : 26)
    const bh = c.h / 2 + 18
    tangled = all.map((k, i) => {
      const [r0, r1, r2, r3, r4] = k.r as [number, number, number, number, number]
      let a0 = r0 * TAU
      let a1 = a0 + Math.PI * (0.62 + 0.76 * r1)
      // The first one still comes from where it hung, and only bends round the words.
      if (i === first) [a0, a1] = rtl ? [Math.PI + 1.235, Math.PI - 0.72] : [-1.235, 0.72]
      // Each one starts on the side the ring will leave it on, so pulling them never crosses them over.
      if (Math.cos(a0) > Math.cos(a1) !== rtl) [a0, a1] = [a1, a0]
      const X = W * 0.68
      const Y = H * 0.8
      const [ax, ay, bx, by] = [Math.cos(a0) * X, Math.sin(a0) * Y, Math.cos(a1) * X, Math.sin(a1) * Y]
      // Seen with the words as a circle: how far the straight way passes from their middle, and on which side.
      const [ux, uy, vx, vy] = [(ax - cx) / bw, (ay - cy) / bh, (bx - cx) / bw, (by - cy) / bh]
      const l = Math.hypot(vx - ux, vy - uy) || 1
      const nx = -(vy - uy) / l
      const ny = (vx - ux) / l
      const pass = ux * nx + uy * ny
      const clear = Math.max(0, 1.5 + r2 * 0.7 - Math.abs(pass)) * (pass >= 0 ? 1 : -1)
      const K = 90
      const xs: number[] = []
      const ys: number[] = []
      for (let j = 0; j < K; j++) {
        const u = j / (K - 1)
        const bow = Math.sin(Math.PI * u) ** 0.8
        xs.push(
          mix(ax, bx, u) +
            nx * clear * bow * bw +
            (Math.sin(u * 7.5 + r2 * 40) * 0.085 + Math.sin(u * 14 + r1 * 50) * 0.035) * W * 0.95,
        )
        ys.push(
          mix(ay, by, u) +
            ny * clear * bow * bh +
            (Math.sin(u * 6.1 + r4 * 40) * 0.13 + Math.cos(u * 12 + r0 * 50) * 0.055) * H * 0.95,
        )
      }
      // Out of the words' way, and then smooth again: a cord has no corners.
      for (let pass2 = 0; pass2 < 46; pass2++) {
        if (pass2 < 30)
          for (let j = 0; j < K; j++) {
            const dx = (xs[j] - cx) / bw
            const dy = (ys[j] - cy) / bh
            const d = (Math.abs(dx) ** 2.6 + Math.abs(dy) ** 2.6) ** (1 / 2.6)
            const edge = 1.1 + r3 * 0.28
            if (d < edge) {
              const to = edge / Math.max(d, 0.2)
              xs[j] = cx + dx * to * bw
              ys[j] = cy + dy * to * bh
            }
          }
        for (let j = 1; j < K - 1; j++) {
          xs[j] = xs[j] * 0.4 + (xs[j - 1] + xs[j + 1]) * 0.3
          ys[j] = ys[j] * 0.4 + (ys[j - 1] + ys[j + 1]) * 0.3
        }
      }
      // And never a turn sharper than thick cord can make.
      let p = evenly(xs, ys, null, 72)
      for (let round = 0; round < 5; round++) {
        const { x, y } = p
        const piece = p.long / 71
        for (let pass2 = 0; pass2 < 60; pass2++)
          for (let j = 1; j < 71; j++) {
            const mx = (x[j - 1] + x[j + 1]) / 2
            const my = (y[j - 1] + y[j + 1]) / 2
            // Half a piece squared over the smallest radius it may have.
            if (Math.hypot(mx - x[j], my - y[j]) < (piece * piece) / 2 / 84) continue
            x[j] = mix(x[j], mx, 0.5)
            y[j] = mix(y[j], my, 0.5)
          }
        p = evenly(Array.from(x), Array.from(y), null, 72)
      }
      for (let j = 0; j < 72; j++) {
        p.x[j] += W / 2
        p.y[j] += H / 2
      }
      const out = Math.hypot(ax / W, ay / H) || 1
      return { p, ox: -ax / W / out, oy: -ay / H / out, stop: i !== first && r3 < 0.3 ? 0.42 + r2 * 0.42 : 1 }
    })
    // In the fan before the ring they lie in the order they already have from top to bottom.
    const mean = tangled.map((g) => g.p.y.slice(0, 40).reduce((a, b) => a + b, 0))
    order = Array.from({ length: n })
    mean
      .map((m, i) => [m, i] as const)
      .toSorted((a, b) => a[0] - b[0])
      .forEach(([, i], j) => (order[i] = j))

    // The word, as wide as its place. A cord is let down to the start of its stroke, and leaves by the same way.
    const b = s.box.word
    const f = Math.min(b.w / VIEW[2], b.h / VIEW[3])
    letters = { f, x: b.x + (b.w - VIEW[2] * f) / 2 - VIEW[0] * f, y: b.y + (b.h - VIEW[3] * f) / 2 - VIEW[1] * f }
    written = all.map((k) => {
      const P = STROKES[k.stroke]
      const xs: number[] = []
      const ys: number[] = []
      const ws: number[] = []
      const widest = Math.max(...P.map((p) => p[2])) * f
      // From the edges in: the ones in the middle are laid last, on top.
      const room = Math.min(k.many, Math.max(3, Math.round(widest / (s.r * 0.66))))
      const from = k.many - room
      const lane = k.lane < from ? k.lane % room : k.lane - from
      const step = Math.floor(lane / 2) / Math.max(1, (room - 1) / 2)
      k.across = (1 - step) * (lane % 2 ? -1 : 1)
      if (room % 2 && lane === room - 1) k.across = 0
      k.under = k.lane < from
      P.forEach((p, j) => {
        const a = P[Math.max(0, j - 2)]
        const z = P[Math.min(P.length - 1, j + 2)]
        const l = Math.hypot(z[0] - a[0], z[1] - a[1]) || 1
        const off = k.across * Math.max(p[2] * f - s.r * 0.6, 0.5)
        xs.push(letters.x + p[0] * f - ((z[1] - a[1]) / l) * off)
        ys.push(letters.y + p[1] * f + ((z[0] - a[0]) / l) * off)
        ws.push(clamp(0.5 + (0.62 * p[2] * f) / widest, 0.5, 1))
      })
      const tx = xs[4] - xs[0]
      const ty = ys[4] - ys[0]
      const tl = Math.hypot(tx, ty) || 1
      const x0 = xs[0] + ((k.turn - 0.5) * 7 + (rtl ? -1 : 1) * 2) * s.r
      const y0 = -90
      const down = Math.abs(ys[0] - y0)
      const reach = Math.min(down * 0.6, Math.min(W, H) * 0.16)
      const lx: number[] = []
      const ly: number[] = []
      for (let j = 0; j < 40; j++) {
        const u = j / 40
        const v = 1 - u
        const [q0, q1, q2, q3] = [v * v * v, 3 * v * v * u, 3 * v * u * u, u * u * u]
        lx.push((q0 + q1) * x0 + q2 * (xs[0] - (tx / tl) * reach) + q3 * xs[0])
        ly.push(q0 * y0 + q1 * (y0 + down * 0.5) + q2 * (ys[0] - (ty / tl) * reach) + q3 * ys[0])
      }
      const path = evenly([...lx, ...xs], [...ly, ...ys], [...lx.map(() => 1), ...ws], 150)
      let long = 0
      for (let j = 1; j < xs.length; j++) long += Math.hypot(xs[j] - xs[j - 1], ys[j] - ys[j - 1])
      return { path, lead: path.long - long, long }
    })
  }

  // Where the ring gathers them, measured from the side they start on.
  const turned = (s: Stage, x: number) => (rtl ? s.W - x : x)
  const ringX = (s: Stage) => {
    const eye = turned(s, s.box.eye.x + s.box.eye.w / 2)
    return mix(s.W + 150, eye, s.calm ? 1 : 1 - (1 - range(s.d, AT.ring[0], AT.ring[1])) ** 2.2)
  }

  const ROWS = 3
  const hang = (i: number, P: Pose, s: Stage) => {
    const k = all[i]
    const c = s.box.hang
    const x = c.x + c.w * ((i + 0.5 + (k.r[0] - 0.5) * 0.9) / n)
    const long = c.y + c.h * (0.08 + 0.92 * k.r[4])
    const up = (1 - s.open[i]) * (long + 80)
    if (i === first) {
      const o = s.box.one
      // On a phone the words fill the screen, so it waits behind the rail until they have gone by.
      if (phone && s.leave > 0.42) {
        const hid = 1 - smooth(range(s.leave, 0.62, 1))
        return drop(P, s, o.x + o.w / 2, o.y + o.h, up + hid * (o.y + o.h + 90), 1.22, 1, 0.8)
      }
      if (phone) return drop(P, s, x, long, up + s.leave * s.H * 1.5, 1, 1, 0.6)
      // Not before the words beside it have gone by.
      const go = smooth(range(s.leave, 0.5, 1))
      drop(P, s, mix(x, o.x + o.w / 2, go), mix(long, o.y + o.h, go), up, mix(1, 1.22, go), 1, 0.8)
      return
    }
    // They go up with the page, some a little sooner.
    drop(P, s, x, long, up + s.leave * s.H * (1 + k.r[2] * 0.3), 1, 1, 0.26 + 0.46 * k.r[1])
    // They hang in three rows, one behind the other. In a row each has its neighbors and can't get past them.
    const b = i + ROWS === first ? i + ROWS * 2 : i + ROWS
    P.next = b < n ? b : -1
  }

  const tangle = (i: number, P: Pose, s: Stage, into: number) => {
    const g = tangled[i]
    const k = all[i]
    const sway = s.calm ? 0 : 7
    for (let j = 0; j < M; j++) {
      const u = j / (M - 1)
      on(g.p, (u * g.stop - (1 - into) * (g.stop + 0.06)) * g.p.long, g.ox, g.oy)
      const wob = Math.sin(s.t * (0.5 + k.r[3] * 0.4) + u * 5 + k.r[1] * 20) * sway
      put(P, j, spot.x + wob, spot.y + Math.cos(s.t * 0.43 + u * 4 + k.r[0] * 20) * sway, 1, 1, 60, 0)
    }
    set(P, 0.24, 3600, 92, 1, 1, 2)
  }

  // Through the ring: loose ones behind it and one rope ahead.
  const through = (i: number, P: Pose, s: Stage, slide: number) => {
    const cx = ringX(s)
    const cy = s.box.eye.y + s.box.eye.h / 2
    const R = s.r * Math.sqrt(n) * 0.72
    const from = -90
    const long = s.W + 380
    const y0 = mix(cy - s.H * 0.3, s.H * 1.36, (order[i] + 0.5) / n)
    const reach = Math.max(cx - from, 1)
    const taut = s.calm ? 0 : range(s.d, 3.1, 3.4) * (1 - range(s.d, 3.62, 3.8))
    const run = slide * (long + 160) * (1 + all[i].r[3] * 0.22)
    for (let j = 0; j < M; j++) {
      const x = from + (long * j) / (M - 1) + run
      const u = clamp((x - from) / reach)
      inBundle(i, n, ((x - cx - run) / R) * 0.62)
      const v = 1 - (1 - u) * smooth(clamp((1 - u) * 3.2 + 0.25))
      const near = smooth(clamp(1 - (cx - x) / (s.W * 0.075)))
      const hum = taut * Math.sin(s.t * 38 + i * 1.7) * 1.6 * Math.sin(u * Math.PI)
      put(
        P,
        j,
        turned(s, x),
        Math.max(mix(y0, cy + bundle.off * R, v), cy - R - s.H * 0.25 * (1 - v)) + hum,
        mix(1, thick(bundle.z) * 0.94, near),
        mix(1, shade(bundle.z), near),
        420,
        0,
      )
    }
    set(P, 0.1, 9000, 40, slide > 0 ? 1 : 0, 0.55, 3)
  }

  const write = (i: number, P: Pose, s: Stage, q: number, leaving: boolean) => {
    const g = written[i]
    const k = all[i]
    const { path, lead } = g
    const back = (1 - q) * (lead + g.long + 30)
    // The pin takes the word along when it goes.
    const dy = s.box.word.y - (letters.y + VIEW[1] * letters.f) + (s.box.word.h - VIEW[3] * letters.f) / 2
    for (let j = 0; j < M; j++) {
      const u = j / (M - 1)
      const a = lead + g.long * u - back
      on(path, a, 0, 1)
      const laid = clamp((a - lead) / 60)
      const carry = leaving ? dy * clamp(a / Math.max(lead, 1)) : 0
      put(P, j, spot.x, spot.y + carry, spot.w, mix(1, 0.84 + 0.2 * Math.sqrt(1 - k.across ** 2), laid), 520, 0)
    }
    set(P, 0.2, 5200, 20, 1 - smooth(range(q, 0.9, 1)), k.under ? 0 : 0.5, leaving ? 5 : 4)
  }

  const sign = (i: number, P: Pose, s: Stage, q: number) => {
    const c = s.box.sign
    const g = signRing(s)
    const left = i % 2 === 0
    const m = Math.ceil(n / 2)
    const R = s.r * Math.sqrt(n) * 0.62
    const R2 = s.r * Math.sqrt(m) * 0.62
    const ex = left ? c.x + 26 : c.x + c.w - 26
    const ey = c.y + 26
    const rope = g.y + 90
    const lx = ex - g.x
    const ly = ey - g.y
    const leg = Math.hypot(lx, ly)
    const all2 = rope + leg
    for (let j = 0; j < M; j++) {
      const a = (all2 * j) / (M - 1) - (1 - q) * (all2 + 40)
      if (a <= rope) {
        const y = a - 90
        inBundle(i, n, ((y - g.y) / R) * 0.62)
        put(P, j, g.x + bundle.off * R, y, thick(bundle.z) * 0.9, shade(bundle.z), 600, 0)
      } else {
        // Out of the ring each cord goes over from its place in the rope to its place in one half of it.
        const u = (a - rope) / leg
        const over = smooth(clamp((a - rope) / (R * 3)))
        inBundle(i, n, 0)
        const [x0, w0, l0] = [bundle.off * R, thick(bundle.z) * 0.9, shade(bundle.z)]
        inBundle(i >> 1, m, u * 9)
        put(
          P,
          j,
          g.x + lx * u + mix(x0, (ly / leg) * bundle.off * R2, over),
          g.y + ly * u - (lx / leg) * bundle.off * R2 * over,
          mix(w0, thick(bundle.z) * 0.9, over),
          mix(l0, shade(bundle.z), over),
          600,
          0,
        )
      }
    }
    set(P, 0.16, 6000, 16, 1 - smooth(range(q, 0.85, 1)), 0.32, 6)
  }

  // In order at last: side by side, sorted by color, cut to one length.
  const combed = (i: number, P: Pose, s: Stage) => {
    const c = s.box.combed
    if (phone) {
      // Over the words there, not beside them: they come down once the last words have gone, and the next ones push them up.
      const at3 = all[i].sorted / (n - 1)
      const hid = 1 - smooth(range(s.reason, 0.84 + at3 * 0.1, 1.06 + at3 * 0.1))
      const push = Math.max(0, c.h + s.r * 10 - s.words)
      return drop(P, s, c.x + c.w * ((all[i].sorted + 0.5) / n), c.h, hid * (c.h + 90) + push, 1, 7, 0.5)
    }
    const at2 = all[i].sorted / (n - 1)
    const down = s.calm ? 1 : smooth(range(s.reason, 0.32 + at2 * 0.24, 0.76 + at2 * 0.24))
    const up = s.calm ? 0 : range(s.read, 0.02 + at2 * 0.12, 0.33 + at2 * 0.12)
    const long = c.h
    drop(
      P,
      s,
      c.x + c.w * ((all[i].sorted + 0.5) / n),
      long,
      (1 - down + up) * (long + 90),
      1,
      7,
      0.3 + 0.3 * all[i].r[1],
    )
    P.next = combing[all[i].sorted + 2] ?? -1
  }

  // Two short ropes for the second panel.
  const HOOKS = 5
  const hooked = all.map((_, i) => i).filter((i) => i !== first && i % 3 === 0)
  const hooks = (i: number, P: Pose, s: Stage) => {
    const at2 = hooked.indexOf(i)
    if (at2 < 0 || at2 >= HOOKS * 2) return gone(P)
    const c = s.box.hooks
    const right = at2 >= HOOKS
    const x = c.x + c.w * (right ? 0.93 : 0.07)
    const long = c.y + 22 + 60
    const q = s.calm ? 1 : smooth(range(s.read, 0.5 + (at2 % HOOKS) * 0.04, 0.98 + (at2 % HOOKS) * 0.03))
    const R = s.r * 1.5
    for (let j = 0; j < M; j++) {
      const y = -60 + (long * j) / (M - 1) - (1 - q) * (long + 60)
      inBundle(at2 % HOOKS, HOOKS, (y / R) * 0.34)
      const z = Math.cos((at2 % HOOKS) * 2.39996 + (y / R) * 0.34)
      put(P, j, x + bundle.off * R, y, 0.62 + 0.3 * clamp(z * 1.5 + 0.8), shade(z), 260, 0)
    }
    set(P, 0.12, 7000, 26, 1, 0.5, 8)
  }

  // One cord across the wall, with an address on it.
  const line = (_i: number, P: Pose, s: Stage) => {
    const c = s.box.line
    const q = s.calm ? 1 : smooth(range(s.link, 0.3, 0.92))
    const from = turned(s, -80)
    const to = turned(s, s.W + 80)
    for (let j = 0; j < M; j++) {
      const u = j / (M - 1) - (1 - q) * 1.12
      put(P, j, mix(from, to, u), c.y + c.h / 2 + Math.sin(clamp(u) * Math.PI) * 10 - 5, 1.22, 1, 130, 0)
    }
    set(P, 0.07, 12000, 70, 1, 1, 9)
  }

  // The other end of the story: all of them in hand, and an end to hold.
  const held = (i: number, P: Pose, s: Stage) => {
    const c = s.box.held
    const cx = c.x + c.w / 2 + s.aside
    const ry = c.y + s.tug
    const up = heldUp(s)
    const R = s.r * Math.sqrt(n) * 0.6
    const x0 = s.W * (-0.14 + 1.28 * ((i + 0.5) / n))
    const cut = Math.round(M * 0.62)
    for (let j = 0; j < M; j++) {
      if (j <= cut) {
        const u = j / cut
        const near = smooth(clamp((u - 0.74) / 0.26))
        inBundle(i, n, u * 3)
        put(
          P,
          j,
          mix(x0, cx + bundle.off * R, 1 - (1 - u) ** 1.35),
          mix(-50, ry, u) - up,
          mix(1, thick(bundle.z), near),
          mix(1, shade(bundle.z), near),
          j > cut - 2 ? FIXED : 420,
          0,
        )
      } else {
        const u = (j - cut) / (M - 1 - cut)
        inBundle(i, n, 3 + u * 1.4)
        put(
          P,
          j,
          cx + bundle.off * R * (1 + 1.5 * smooth(u)),
          ry - up + c.h * u * (0.74 + 0.26 * all[i].r[1]),
          mix(thick(bundle.z), Math.max(0.6, thick(bundle.z)), u),
          mix(shade(bundle.z), 0.72 + 0.28 * clamp(bundle.z + 0.5), u),
          70 + 70 * all[i].r[3],
          0.35,
        )
      }
    }
    set(P, 0.13, 3000, 60, 1, 0.5, 10)
  }

  const pose = (i: number, P: Pose, s: Stage) => {
    const k = all[i]
    if (s.end > 0.02) return held(i, P, s)
    if (s.link > 0.02 && i === first) return s.link < 2.2 ? line(i, P, s) : gone(P)
    if (s.read > 0.48) return s.link < 0.5 ? hooks(i, P, s) : gone(P)
    if (s.reason > 0.3) return combed(i, P, s)
    if (s.list > 0.001) {
      // The word is drawn out by the way it will come back: as the rope the app hangs from.
      const from = 0.02 + k.stroke * 0.05 + k.turn * 0.06
      const go = s.calm ? 1 : range(s.list, from, from + 0.36)
      if (go < 1) return write(i, P, s, 1 - go * go, true)
      const w = 0.72 + ((i * 7) % n) * 0.0032
      return sign(i, P, s, s.calm ? 1 : smooth(range(s.list, w, w + 0.4)))
    }
    const { d } = s
    if (s.calm) {
      if (d < 0.6) return hang(i, P, s)
      if (d < 2.5) return tangle(i, P, s, 1)
      if (d < 4.2) return through(i, P, s, 0)
      return write(i, P, s, 1, false)
    }
    const w0 = AT.write[0] + k.stroke * 0.13 + k.turn * 0.07
    if (d > w0) return write(i, P, s, 1 - (1 - range(d, w0, w0 + 0.46)) ** 2, false)
    if (d > AT.out[0]) return through(i, P, s, range(d, AT.out[0], AT.out[1]) ** 1.6)
    // One after another they come in, and the first one swings over to join them.
    const c0 = mix(AT.crowd[0], AT.crowd[1] - AT.each, ((i * 29) % n) / n)
    const into = 1 - (1 - range(d, c0, c0 + AT.each)) ** 1.7
    if (i === first) {
      const go = smooth(range(d, 0.46, 1))
      if (go <= 0) return hang(i, P, s)
      if (go < 1) {
        hang(i, P, s)
        blend(P, go, () => tangle(i, P, s, 1))
        P.from = 1
        return
      }
    } else if (into <= 0) {
      if (d < 0.02) return hang(i, P, s)
      return tangle(i, P, s, 0)
    }
    const lag = (order[i] / n) * 0.3
    const w = smooth(range(d, AT.tighten[0] + lag, AT.tighten[1] - 0.3 + lag))
    if (w >= 1) return through(i, P, s, 0)
    tangle(i, P, s, i === first ? 1 : into)
    if (w > 0) {
      blend(P, w, () => through(i, P, s, 0))
      P.from = 3
      // On the way from one to the other its start stays off the screen, on the side it's pulled from.
      const shy = rtl ? P.x[0] - s.W - 60 : -60 - P.x[0]
      if (shy < 0) for (let j = 0; j < 10; j++) P.x[j] += (rtl ? -shy : shy) * (1 - j / 10) ** 2
    }
  }

  // Between two ways of lying, when both are in sight.
  const keep = { x: new Float32Array(M), y: new Float32Array(M), w: new Float32Array(M), lum: new Float32Array(M) }
  const hw = [new Float32Array(M), new Float32Array(M)] as const
  const blend = (P: Pose, t: number, other: () => void) => {
    for (const key of ['x', 'y', 'w', 'lum'] as const) keep[key].set(P[key])
    hw[0].set(P.hold)
    hw[1].set(P.weigh)
    const { damp, tight, give, tail, touch } = P
    other()
    for (let j = 0; j < M; j++) {
      for (const key of ['x', 'y', 'lum'] as const) P[key][j] = mix(keep[key][j], P[key][j], t)
      // Only once it's in the bundle is a cord behind the others, and out of sight.
      P.w[j] = mix(keep.w[j], P.w[j], t ** 8)
      P.hold[j] = mix(hw[0][j], P.hold[j], t)
      P.weigh[j] = mix(hw[1][j], P.weigh[j], t)
    }
    P.damp = mix(damp, P.damp, t)
    P.tight = mix(tight, P.tight, t)
    P.give = mix(give, P.give, t)
    P.tail = mix(tail, P.tail, t)
    P.touch = mix(touch, P.touch, t)
  }

  // The ring, and whether it's there.
  const ring = (s: Stage): RingAt | null => {
    const big = s.r * Math.sqrt(n) * 0.72 + s.r * 2.4
    if (s.end > 0.02) {
      const c = s.box.held
      return { x: c.x + c.w / 2 + s.aside, y: c.y + s.tug - heldUp(s), r: big * 0.88, tube: 0.2, yaw: 0.16, pitch: 1.1 }
    }
    if (s.reason > 0.3) return null
    if (s.list > 0.6) return { ...signRing(s), r: big * 0.86, tube: 0.2, yaw: 0.16, pitch: 1.1 }
    if (s.d < AT.ring[0] - 0.05) return null
    const from: RingAt = {
      x: turned(s, ringX(s)),
      y: s.box.eye.y + s.box.eye.h / 2,
      r: big,
      tube: 0.2,
      yaw: rtl ? -1.08 : 1.08,
      pitch: 0.12,
    }
    const go = s.calm ? (s.d > 4.2 ? 1 : 0) : smooth(range(s.d, AT.ringToDot[0], AT.ringToDot[1]))
    if (go <= 0) return from
    const { f } = letters
    const b = s.box.word
    const to: RingAt = {
      x: letters.x + DOT[0] * f,
      y: b.y + (b.h - VIEW[3] * f) / 2 + (DOT[1] - VIEW[1]) * f,
      r: DOT[2] * f * 0.86,
      tube: 0.3,
      yaw: 0.28 + (rtl ? -TAU : TAU),
      pitch: 0.2,
    }
    const at2 = (key: keyof RingAt) => mix(from[key], to[key], go)
    return {
      x: at2('x'),
      y: at2('y') - Math.sin(go * Math.PI) * s.H * 0.1,
      r: at2('r'),
      tube: at2('tube'),
      yaw: at2('yaw'),
      pitch: at2('pitch'),
    }
  }

  return { all, first, layOut, pose, ring }
}
