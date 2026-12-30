// The cords as real cord. Each one is a row of points that keep their distance from each other exactly: rope bends, but
// it never stretches. A scene says where a cord lies, and scrolling carries it there in the same frame. What's left is
// physics: its weight, the air it swings through, the cords beside it, and the visitor's hand.

// Points along a cord. The graphics card draws a smooth curve through them.
export const M = 40

export interface Pose {
  // x and y of each point, its half width (1 is a whole cord), its light, how firmly it's held there (from FIXED on it
  // can't move at all) and how much it weighs: 0 for one laid in place, 1 for one that only hangs.
  x: Float32Array
  y: Float32Array
  w: Float32Array
  lum: Float32Array
  hold: Float32Array
  weigh: Float32Array
  // For the whole cord: how much of a held one's swing is lost, how tight it is, how far a hand takes it before it slips
  // off (in px, and for a hanging one also by how far down it's touched), how loose its end is, and how dark a shadow it
  // throws on its neighbors.
  damp: number
  tight: number
  give: number
  lean: number
  tail: number
  touch: number
  // The cord on its right that it can't pass through, or -1. Cords further back or in front hang free of each other.
  next: number
  // Which way of lying this is. When it changes out of sight, the cord is simply there.
  from: number
}
export const FIXED = 1000
export const newPose = (): Pose => ({
  x: new Float32Array(M),
  y: new Float32Array(M),
  w: new Float32Array(M),
  lum: new Float32Array(M),
  hold: new Float32Array(M),
  weigh: new Float32Array(M),
  damp: 1,
  tight: 0,
  give: 60,
  lean: 0,
  tail: 1,
  touch: 1,
  next: -1,
  from: 0,
})

export interface Hand {
  x: number
  y: number
  // Whether there's a pointer to feel at all, and whether it's pressed.
  on: boolean
  down: boolean
}

// A cord 7px thick is about 8mm of wool, so this is what falling looks like at that size, a little slowed.
const GRAVITY = 6200
// What the air takes: across the cord, more so the faster it goes, and much less along it.
const DRAG = 1.9
const RUSH = 0.0042
const ALONG = 0.3
const STEPS = 360
const FASTEST = 3400

const clamp = (x: number, a: number, b: number) => (x < a ? a : x > b ? b : x)
// Math.hypot is many times slower, and this runs a hundred thousand times a frame.
const far = (x: number, y: number) => Math.sqrt(x * x + y * y)

export interface Cloth {
  n: number
  x: Float32Array
  y: Float32Array
  poses: Pose[]
  // How far each cord stands off the wall, 0 to 1: a hand lifts it.
  lift: Float32Array
  // Which cord the hand holds, or -1, and where along it.
  held: number
  // How much more of the held cord the pull has drawn out from behind the rail.
  drawn: Float32Array
  step: (dt: number, time: number, hand: Hand, size: { w: number; h: number; r: number; rail: number }) => void
  settle: () => void
  // The cord nearest to a place, if one is within reach.
  near: (x: number, y: number, reach: number) => number
  // How far a place is from a cord.
  from: (cord: number, x: number, y: number) => number
  onPluck: (cord: number) => void
}

export function cloth(n: number, seed: (i: number) => number): Cloth {
  const all = n * M
  const x = new Float32Array(all)
  const y = new Float32Array(all)
  const vx = new Float32Array(all)
  const vy = new Float32Array(all)
  // Where the scene had it a frame ago, and where this step takes it.
  const ox = new Float32Array(all)
  const oy = new Float32Array(all)
  const nx = new Float32Array(all)
  const ny = new Float32Array(all)
  const rest = new Float32Array(all)
  // 0 for a point nothing moves, 1 for any other: a cord weighs the same all along.
  const free = new Float32Array(all)
  const air = new Float32Array(all)
  const was = Array.from({ length: n }, () => -1)
  const seen = new Uint8Array(n)
  const asleep = new Uint8Array(n)
  const loose = new Uint8Array(n)
  const close = new Uint8Array(n)
  const flow = new Float32Array(n)
  // The hand on a cord: 0 it's not there, 1 or -1 it pushes from that side, 2 it just slipped off.
  const hold = new Int8Array(n)
  const side = new Int8Array(n)
  // How far from the middle of the hand it's kept: it starts where the hand met it, and moves out to the hand's edge.
  const press = new Float32Array(n)
  const lift = new Float32Array(n)
  const drawn = new Float32Array(n)
  const taken = new Uint8Array(n)
  const reel = new Float32Array(n)
  const back = new Float32Array(n)
  const last = { x: 0, y: 0, on: false }
  // Where the held cord is held, and how far that still was from the hand when it was taken.
  let grab = { at: 0, dx: 0, dy: 0 }
  const hit = { d: 0, j: 0, t: 0, s: 0 }
  // For solving a row of points at once.
  const ux = new Float64Array(M)
  const uy = new Float64Array(M)
  const cp = new Float64Array(M)
  const dp = new Float64Array(M)
  const dq = new Float64Array(M)

  // The nearest place on a cord to (px, py), as it lies in xs and ys from index o.
  const nearest = (xs: Float32Array, ys: Float32Array, o: number, px: number, py: number) => {
    let best = 1e12
    for (let j = 0; j < M - 1; j++) {
      const ax = xs[o + j]
      const ay = ys[o + j]
      const dx = xs[o + j + 1] - ax
      const dy = ys[o + j + 1] - ay
      const l = dx * dx + dy * dy || 1e-6
      const t = clamp(((px - ax) * dx + (py - ay) * dy) / l, 0, 1)
      const ex = px - ax - dx * t
      const ey = py - ay - dy * t
      const d = ex * ex + ey * ey
      if (d < best) {
        best = d
        hit.j = j
        hit.t = t
        hit.s = ey * dx - ex * dy >= 0 ? 1 : -1
      }
    }
    hit.d = Math.sqrt(best)
    return hit
  }

  // Every piece of a hanging cord back to its own length, all of them together. Going piece by piece instead leaves
  // some of the error in, and that's what makes a rope on a screen look like rubber.
  const measure = (o: number, weigh: Float32Array) => {
    let off = 0
    for (let j = 1; j < M; j++) {
      const dx = nx[o + j] - nx[o + j - 1]
      const dy = ny[o + j] - ny[o + j - 1]
      const d = far(dx, dy) || 1e-6
      const a = ux[j - 1]
      const b = uy[j - 1]
      ux[j] = dx / d
      uy[j] = dy / d
      const rope = weigh[j] > 0
      if (rope && free[o + j] > 0) off = Math.max(off, Math.abs(d - rest[o + j]) / (rest[o + j] || 1))
      // How it pulls on the piece above, through the point they share.
      const up = j > 1 && rope && weigh[j - 1] > 0 ? -free[o + j - 1] * (a * ux[j] + b * uy[j]) : 0
      const m = free[o + j - 1] + free[o + j] + 0.004 - up * (j > 1 ? cp[j - 1] : 0)
      dp[j] = ((rope ? d - rest[o + j] : 0) - up * (j > 1 ? dp[j - 1] : 0)) / m
      cp[j] = 0
      if (j < M - 1 && rope && weigh[j + 1] > 0) {
        const ex = nx[o + j + 1] - nx[o + j]
        const ey = ny[o + j + 1] - ny[o + j]
        const e = far(ex, ey) || 1e-6
        cp[j] = (-free[o + j] * (ux[j] * ex + uy[j] * ey)) / e / m
      }
    }
    for (let j = M - 2; j > 0; j--) dp[j] -= cp[j] * dp[j + 1]
    for (let j = 0; j < M; j++) {
      const f = free[o + j]
      if (f === 0) continue
      const a = j > 0 ? dp[j] : 0
      const b = j < M - 1 ? dp[j + 1] : 0
      nx[o + j] -= f * ((j > 0 ? a * ux[j] : 0) - (j < M - 1 ? b * ux[j + 1] : 0))
      ny[o + j] -= f * ((j > 0 ? a * uy[j] : 0) - (j < M - 1 ? b * uy[j + 1] : 0))
    }
    return off
  }

  // Cord this thick bends easily down to a loop about as wide as a finger, and then hardly any further.
  const unbend = (o: number, weigh: Float32Array, loop: number) => {
    for (let j = 1; j < M - 1; j++) {
      const q = o + j
      if (weigh[j] <= 0 || free[q] === 0) continue
      const ax = (nx[q - 1] + nx[q + 1]) * 0.5 - nx[q]
      const ay = (ny[q - 1] + ny[q + 1]) * 0.5 - ny[q]
      const d = far(ax, ay)
      const most = Math.min(0.6, rest[q] / 2 / loop) * rest[q]
      const k = 0.02 + (d > most ? (0.6 * (d - most)) / d : 0)
      nx[q] += ax * k * 0.5
      ny[q] += ay * k * 0.5
      nx[q - 1] -= ax * k * 0.25 * free[q - 1]
      ny[q - 1] -= ay * k * 0.25 * free[q - 1]
      nx[q + 1] -= ax * k * 0.25 * free[q + 1]
      ny[q + 1] -= ay * k * 0.25 * free[q + 1]
    }
  }

  // Two cords that hang side by side: a stays on the left of b.
  const apart = (a: number, b: number, gap: number) => {
    let k = 0
    for (let j = 1; j < M; j++) {
      const p = a + j
      if (free[p] === 0) continue
      const px = nx[p]
      const py = ny[p]
      let best = 1e12
      let at = -1
      let t = 0
      // Going down one, the nearest piece of the other only moves down too, or a little up.
      for (let q = Math.max(0, k - 2); q < M - 1; q++) {
        const dx = nx[b + q + 1] - nx[b + q]
        const dy = ny[b + q + 1] - ny[b + q]
        const u = ((px - nx[b + q]) * dx + (py - ny[b + q]) * dy) / (dx * dx + dy * dy || 1e-6)
        const c = clamp(u, 0, 1)
        const d = (px - nx[b + q] - dx * c) ** 2 + (py - ny[b + q] - dy * c) ** 2
        if (d < best) {
          best = d
          at = q
          // Past its end there's nothing to touch.
          t = q === M - 2 && u > 1 ? -1 : c
        } else if (q > at + 4) break
      }
      k = at
      if (t < 0 || best > (gap * 6) ** 2) continue
      const dx = nx[b + at + 1] - nx[b + at]
      const dy = ny[b + at + 1] - ny[b + at]
      const l = far(dx, dy) || 1e-6
      const ax = -dy / l
      const ay = dx / l
      const s = (px - nx[b + at] - dx * t) * ax + (py - ny[b + at] - dy * t) * ay
      if (s >= gap) continue
      const f0 = free[b + at] * (1 - t)
      const f1 = free[b + at + 1] * t
      const { x: X, y: Y } = self
      // How fast they're closing in on each other. Meeting takes that speed away and gives none back: wool doesn't
      // bounce. Whatever they were already over each other is undone without a push.
      const closing =
        ((nx[b + at] - X[b + at]) * (1 - t) + (nx[b + at + 1] - X[b + at + 1]) * t - nx[p] + X[p]) * ax +
        ((ny[b + at] - Y[b + at]) * (1 - t) + (ny[b + at + 1] - Y[b + at + 1]) * t - ny[p] + Y[p]) * ay
      const meet = Math.min(gap - s, Math.max(0, closing)) * 0.5
      const undo = Math.min(gap - s - meet * 2, 0.7) * 0.25
      const all2 = meet + undo
      nx[p] += ax * all2
      ny[p] += ay * all2
      X[p] += ax * undo
      Y[p] += ay * undo
      nx[b + at] -= ax * all2 * f0
      ny[b + at] -= ay * all2 * f0
      X[b + at] -= ax * undo * f0
      Y[b + at] -= ay * undo * f0
      nx[b + at + 1] -= ax * all2 * f1
      ny[b + at + 1] -= ay * all2 * f1
      X[b + at + 1] -= ax * undo * f1
      Y[b + at + 1] -= ay * undo * f1
    }
  }

  const self: Cloth = {
    n,
    x,
    y,
    lift,
    drawn,
    poses: Array.from({ length: n }, newPose),
    held: -1,
    onPluck: () => {},
    from: (i, px, py) => nearest(x, y, i * M, px, py).d,
    near(px, py, reach) {
      let at = -1
      let best = reach
      for (let i = 0; i < n; i++) {
        if (!seen[i]) continue
        const h = nearest(x, y, i * M, px, py)
        if (h.d < best) {
          best = h.d
          at = i
          const j = clamp(Math.round(h.j + h.t), 1, M - 1)
          grab = { at: j, dx: x[i * M + j] - px, dy: y[i * M + j] - py }
        }
      }
      return at
    },
    settle() {
      for (let i = 0; i < n; i++) {
        x.set(self.poses[i].x, i * M)
        y.set(self.poses[i].y, i * M)
        ox.set(self.poses[i].x, i * M)
        oy.set(self.poses[i].y, i * M)
        was[i] = self.poses[i].from
        seen[i] = 1
      }
      vx.fill(0)
      vy.fill(0)
      hold.fill(0)
      lift.fill(0)
      drawn.fill(0)
    },
    step(dt, time, hand, size) {
      const subs = clamp(Math.round(dt * STEPS), 2, 9)
      const h = dt / subs
      const reach = size.r + 11
      const breeze = ((((time - 2.4) / 9) % 1) * 5.4 - 0.2) * size.w
      const fresh = !last.on
      const fromX = fresh ? hand.x : last.x
      const fromY = fresh ? hand.y : last.y
      Object.assign(last, { x: hand.x, y: hand.y, on: hand.on })
      const speed = far(hand.x - fromX, hand.y - fromY) / dt
      const out = (px: number, py: number) => px < -40 || px > size.w + 40 || py < -40 || py > size.h + 40

      for (let i = 0; i < n; i++) {
        const P = self.poses[i]
        const o = i * M
        const mine = self.held === i
        if (was[i] !== P.from) {
          // To another scene. It goes on from where it is, unless it's out of sight here and there.
          let hidden = true
          for (let j = 0; j < M && hidden; j++) hidden = out(P.x[j], P.y[j])
          let gone = true
          for (let j = 0; j < M && gone; j++) gone = out(x[o + j], y[o + j])
          if (was[i] < 0 || hidden || gone) {
            x.set(P.x, o)
            y.set(P.y, o)
            vx.fill(0, o, o + M)
            vy.fill(0, o, o + M)
            ox.set(P.x, o)
            oy.set(P.y, o)
          }
          was[i] = P.from
          hold[i] = 0
          side[i] = 0
        }
        // Carried along with its scene, all of it at once. What hangs is taken in along its own line, as over the edge of
        // the rail, let out straight down, and trails behind when it's moved sideways.
        let any = false
        let hangs = false
        let run = 0
        let wasX = x[o]
        let wasY = y[o]
        back[i] *= Math.exp(-dt * 16)
        for (let j = 0; j < M; j++) {
          const q = o + j
          const py = P.y[j]
          const dx = P.x[j] - ox[q]
          const dy = py - oy[q]
          const fixed = P.hold[j] >= FIXED
          if (P.weigh[j] > 0 && !fixed && P.lean > 0) {
            const tx = x[Math.min(q + 1, o + M - 1)] - wasX
            const ty = y[Math.min(q + 1, o + M - 1)] - wasY
            const l = far(tx, ty) || 1
            wasX = x[q]
            wasY = y[q]
            x[q] += dx * 0.3 + (dy < 0 ? (dy * tx) / l : 0)
            y[q] += dy < 0 ? (dy * ty) / l : dy
          } else {
            wasX = x[q]
            wasY = y[q]
            // Out of sight behind the rail, it comes back to its place without a jerk.
            if (P.lean > 0 && free[q] > 0 && fixed) back[i] = x[q] - ox[q]
            x[q] = P.lean > 0 ? P.x[j] + back[i] : x[q] + (P.weigh[j] > 0 && !fixed ? dx * 0.25 : dx)
            y[q] += dy
          }
          run += Math.abs(dy)
          ox[q] = P.x[j]
          oy[q] = py
          free[q] = fixed ? 0 : 1
          if (P.weigh[j] > 0) hangs = true
          if (!any) any = !out(x[q], y[q]) || !out(P.x[j], py)
          if (j) rest[q] = far(P.x[j] - P.x[j - 1], P.y[j] - P.y[j - 1])
        }
        flow[i] += (run / M / dt - flow[i]) * Math.min(1, dt * 9)
        seen[i] = any ? 1 : 0
        loose[i] = hangs ? 1 : 0
        if (hangs) {
          free[o] = 0
          // The air is never still, and every so often a breeze goes along them from one side to the other.
          const stir = 34 + Math.min(70, flow[i] * 0.05)
          const r1 = seed(i)
          for (let q = o; q < o + M; q++) {
            if (free[q] === 0) continue
            const near = (x[q] - breeze) / 230
            air[q] =
              stir *
                (Math.sin(time * 0.83 - x[q] * 0.0036 + y[q] * 0.004) +
                  Math.sin(time * 1.9 - x[q] * 0.009 + r1 * 30) * 0.7) +
              360 * Math.exp(-near * near)
          }
        }
        if (!any) {
          x.set(P.x, o)
          y.set(P.y, o)
          vx.fill(0, o, o + M)
          vy.fill(0, o, o + M)
          hold[i] = 0
          lift[i] = 0
          drawn[i] = 0
          continue
        }
        // Whether the hand is anywhere near this one, now or a moment ago.
        close[i] = hold[i] !== 0 || mine ? 1 : 0
        if (hand.on && !close[i]) {
          let [x0, x1, y0, y1] = [1e9, -1e9, 1e9, -1e9]
          for (let j = o; j < o + M; j++) {
            if (x[j] < x0) x0 = x[j]
            if (x[j] > x1) x1 = x[j]
            if (y[j] < y0) y0 = y[j]
            if (y[j] > y1) y1 = y[j]
          }
          const room = 60 + speed * dt
          close[i] = hand.x > x0 - room && hand.x < x1 + room && hand.y > y0 - room && hand.y < y1 + room ? 1 : 0
          if (!close[i]) side[i] = 0
        }
        // One that lies still in its place, with no hand near it, has nothing to work out.
        if (!hangs && !close[i]) {
          let stir = 0
          for (let q = o; q < o + M; q++)
            stir = Math.max(
              stir,
              Math.abs(x[q] - ox[q]),
              Math.abs(y[q] - oy[q]),
              Math.abs(vx[q]) / 40,
              Math.abs(vy[q]) / 40,
            )
          if (stir < 0.04) {
            x.set(P.x, o)
            y.set(P.y, o)
            vx.fill(0, o, o + M)
            vy.fill(0, o, o + M)
            lift[i] *= Math.exp(-dt * 3.2)
            asleep[i] = 1
            continue
          }
        }
        asleep[i] = 0
        const up = mine ? 1 : hold[i] === 1 || hold[i] === -1 ? 0.5 : 0
        lift[i] += (up - lift[i]) * Math.min(1, dt * (up > lift[i] ? 16 : 3.2))

        // Pulled past its length, a cord comes out from behind the rail, as much as it takes to stay in the hand. When it's
        // let go the rest is taken in again.
        if (hangs && (mine || drawn[i] > 0)) {
          if (mine) taken[i] = grab.at
          const long = P.y[taken[i]] - size.rail
          const over = mine ? far(hand.x + grab.dx - P.x[0], hand.y + grab.dy - size.rail) * 1.004 - long : 0
          const had = drawn[i]
          reel[i] = mine ? 0 : Math.min(reel[i] + 9000 * dt, 2600, 60 + had * 9)
          drawn[i] = mine ? Math.max(0, over, had - 900 * dt) : Math.max(0, had - reel[i] * dt)
          let own = 0
          for (let j = 1; j <= taken[i]; j++) if (free[o + j] > 0) own += rest[o + j]
          // It goes back along its own line, the lower part all the way and the upper part less.
          const back2 = mine ? 0 : had - drawn[i]
          let share = 0
          let [px, py] = [x[o], y[o]]
          for (let j = 1; j < M; j++) {
            const q = o + j
            const tx = px - x[q]
            const ty = py - y[q]
            px = x[q]
            py = y[q]
            if (free[q] === 0 || own <= 0) continue
            if (j <= taken[i]) {
              share += rest[q] / own
              rest[q] *= 1 + drawn[i] / own
            }
            const l = far(tx, ty) || 1
            x[q] += (tx / l) * back2 * share
            y[q] += (ty / l) * back2 * share
          }
        }
        if (mine) {
          const ease = Math.exp(-dt * 22)
          grab.dx *= ease
          grab.dy *= ease
        }
      }

      for (let s = 1; s <= subs; s++) {
        const fx = fromX + ((hand.x - fromX) * s) / subs
        const fy = fromY + ((hand.y - fromY) * s) / subs

        // Where each would go by itself.
        for (let i = 0; i < n; i++) {
          if (!seen[i] || asleep[i]) continue
          const P = self.poses[i]
          const o = i * M
          if (loose[i]) {
            const still = DRAG + Math.min(9, flow[i] * 0.01)
            for (let j = 0; j < M; j++) {
              const q = o + j
              const g = P.weigh[j]
              if (g <= 0 || free[q] === 0) continue
              const a = q + (j < M - 1 ? 1 : 0)
              const b = q - (j > 0 ? 1 : 0)
              let tx = x[a] - x[b]
              let ty = y[a] - y[b]
              const l = far(tx, ty) || 1e-6
              tx /= l
              ty /= l
              const rx = air[q] - vx[q]
              const ry = -vy[q]
              const along = rx * tx + ry * ty
              const ax = rx - along * tx
              const ay = ry - along * ty
              const c = still + RUSH * far(ax, ay)
              vx[q] += h * g * (c * ax + DRAG * ALONG * along * tx)
              vy[q] += h * (GRAVITY * g + g * (c * ay + DRAG * ALONG * along * ty))
            }
            // Wool on wool: the small quick shakes die within it.
            const soft = Math.min(0.4, 11 * h)
            for (let j = 1; j < M - 1; j++) {
              const q = o + j
              vx[q] += ((vx[q - 1] + vx[q + 1]) * 0.5 - vx[q]) * soft
              vy[q] += ((vy[q - 1] + vy[q + 1]) * 0.5 - vy[q]) * soft
            }
          }
          // One that's laid somewhere: a taut string, tied to its place. Solved for the whole string at once as well, so
          // it can be as tight as it likes without shaking itself apart.
          const hh = h * h
          let laid = P.lean === 0
          if (loose[i] && laid) laid = P.hold.some((k) => k > 0 && k < FIXED)
          if (laid) {
            const T = P.tight
            for (let j = 0; j < M; j++) {
              const q = o + j
              const k = P.hold[j]
              const c = 2 * P.damp * Math.sqrt(k)
              const up = j > 0 ? (P.weigh[j] > 0 ? T * 0.04 : T) : 0
              const dn = j < M - 1 ? (P.weigh[j + 1] > 0 ? T * 0.04 : T) : 0
              const ex = ox[q] - x[q]
              const ey = oy[q] - y[q]
              let gx = k * ex
              let gy = k * ey
              if (up) {
                gx += up * (ex - ox[q - 1] + x[q - 1])
                gy += up * (ey - oy[q - 1] + y[q - 1])
              }
              if (dn) {
                gx += dn * (ex - ox[q + 1] + x[q + 1])
                gy += dn * (ey - oy[q + 1] + y[q + 1])
              }
              const still = free[q] === 0
              const m = (still ? 1 : 1 + h * c + hh * (k + up + dn)) + (still ? 0 : hh * up * (j > 0 ? cp[j - 1] : 0))
              cp[j] = still ? 0 : (-hh * dn) / m
              dp[j] = still ? 0 : (vx[q] + h * gx + hh * up * (j > 0 ? dp[j - 1] : 0)) / m
              dq[j] = still ? 0 : (vy[q] + h * gy + hh * up * (j > 0 ? dq[j - 1] : 0)) / m
            }
            for (let j = M - 1; j >= 0; j--) {
              if (j < M - 1) {
                dp[j] -= cp[j] * dp[j + 1]
                dq[j] -= cp[j] * dq[j + 1]
              }
              vx[o + j] = dp[j]
              vy[o + j] = dq[j]
            }
          }
          for (let q = o; q < o + M; q++) {
            nx[q] = free[q] === 0 ? (P.lean > 0 ? x[q] : ox[q]) : x[q] + vx[q] * h
            ny[q] = free[q] === 0 ? oy[q] : y[q] + vy[q] * h
          }
        }

        for (let i = 0; i < n; i++)
          if (loose[i] && seen[i]) for (let k = 0; k < 2; k++) unbend(i * M, self.poses[i].weigh, size.r * 5)

        // The ones beside each other.
        for (let i = 0; i < n; i++) {
          const b = self.poses[i].next
          if (b >= 0 && seen[i] && seen[b] && self.held !== i && self.held !== b) apart(i * M, b * M, size.r * 2.05)
        }

        for (let i = 0; i < n; i++) {
          if (!seen[i] || asleep[i]) continue
          const P = self.poses[i]
          const o = i * M
          const r1 = seed(i)
          const mine = self.held === i && hand.on
          let touch = hold[i]
          if (!hand.on || !close[i] || self.held >= 0) touch = 0
          else {
            const near = nearest(nx, ny, o, fx, fy)
            const past = (near.j === M - 2 && near.t >= 1) || (near.j === 0 && near.t <= 0)
            if (touch === 0) {
              const crossed = side[i] !== 0 && near.s !== side[i] && near.d < reach + speed * h * 2
              if (!past && speed > 1 && (near.d < reach || crossed)) {
                touch = side[i] || near.s
                press[i] = near.d * near.s * touch
                self.onPluck(i)
              }
            } else if (touch === 2 && near.d > reach + 8) touch = 0
            else if (past && near.d > reach * 0.6) touch = 2
            if (touch === 0 || touch === 2) side[i] = near.d > 3 ? near.s : side[i]
          }

          // Where the hand has it. It's as good as tied there.
          const kept = o + grab.at
          const kf = free[kept]
          if (mine) {
            let hx = fx + grab.dx
            let hy = fy + grab.dy
            if (loose[i]) {
              let a = 0
              while (a < grab.at && free[o + a] === 0) a++
              a = Math.max(0, a - 1)
              let length = 0
              for (let j = a + 1; j <= grab.at; j++) length += rest[o + j]
              const way = far(hx - ox[o + a], hy - oy[o + a]) || 1
              if (way > length * 0.999) {
                hx = ox[o + a] + ((hx - ox[o + a]) * length * 0.999) / way
                hy = oy[o + a] + ((hy - oy[o + a]) * length * 0.999) / way
              }
            } else {
              // One that's tied down gives some way.
              const way = far(hx - ox[kept], hy - oy[kept]) || 1
              const most = 210 * Math.tanh(way / 210)
              hx = ox[kept] + ((hx - ox[kept]) * most) / way
              hy = oy[kept] + ((hy - oy[kept]) * most) / way
            }
            nx[kept] = hx
            ny[kept] = hy
            free[kept] = 0
          }

          const on = touch === 1 || touch === -1
          if (on) press[i] = Math.min(reach, press[i] + (700 + speed) * h)
          const turns = on || mine ? 3 : 2
          let off = 0
          for (let it = 0; it < turns; it++) {
            if (on && touch !== 2) {
              const near = nearest(nx, ny, o, fx, fy)
              const j = near.j
              const t = near.t
              const a = o + j
              const dx = nx[a + 1] - nx[a]
              const dy = ny[a + 1] - ny[a]
              const l = far(dx, dy) || 1e-6
              const ax = -dy / l
              const ay = dx / l
              const d = (fx - nx[a] - dx * t) * ax + (fy - ny[a] - dy * t) * ay
              const over = d - touch * press[i]
              if (over * touch < 0) {
                if (loose[i]) {
                  const m = (1 - t) ** 2 + t ** 2
                  nx[a] += (ax * over * (1 - t) * free[a]) / m
                  ny[a] += (ay * over * (1 - t) * free[a]) / m
                  nx[a + 1] += (ax * over * t * free[a + 1]) / m
                  ny[a + 1] += (ay * over * t * free[a + 1]) / m
                } else {
                  // A taut one bows: what the hand moves, the pieces around it follow.
                  const c = j + t
                  for (let e = Math.max(0, Math.ceil(c - 3.5)); e <= Math.min(M - 1, c + 3.5); e++) {
                    const u = 1 - ((e - c) / 3.5) ** 2
                    nx[o + e] += ax * over * u * u * free[o + e]
                    ny[o + e] += ay * over * u * u * free[o + e]
                  }
                }
              }
              if (it === 0) {
                const bx = ox[a] + (ox[a + 1] - ox[a]) * t
                const by = oy[a] + (oy[a + 1] - oy[a]) * t
                const from = far(nx[a] + dx * t - bx, ny[a] + dy * t - by)
                // How far a cord follows is a matter of its slope: near the rail it slips off at once, and further down it
                // comes along. A hand that rushes by only brushes them.
                const most = P.lean > 0 ? 10 + Math.max(0, by - size.rail) * P.lean : P.give * (0.7 + r1 * 0.6)
                if (from > most / (1 + speed / 2600)) touch = 2
              }
            }
            if (loose[i]) off = measure(o, P.weigh)
          }
          // A whipping end takes a few more turns to come right.
          for (let it = 0; it < 6 && off > 0.02; it++) off = measure(o, P.weigh)
          if (mine) free[kept] = kf
          hold[i] = touch

          for (let q = o; q < o + M; q++) {
            let ax = (nx[q] - x[q]) / h
            let ay = (ny[q] - y[q]) / h
            const u = far(ax, ay)
            if (u > FASTEST) {
              ax *= FASTEST / u
              ay *= FASTEST / u
            }
            vx[q] = ax
            vy[q] = ay
            x[q] = nx[q]
            y[q] = ny[q]
          }
        }
      }
    },
  }
  return self
}
