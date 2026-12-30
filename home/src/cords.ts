// The living thing of this page: a cord for every repository. One set of them hangs, tangles, is pulled through a ring,
// writes زمام, holds up the app, and ends in the visitor's hand. This file ties it together: stage.ts says where the
// page is, lays.ts where each cord lies there, rope.ts what weight and a hand do to it, and yarn.ts draws it.
import { tools } from '../kit/index.js'
import type { Page, Part } from '../kit/index.js'
import { lays, type RingAt } from './lays'
import { cloth, M, type Cloth, type Hand } from './rope'
import type { Scene } from './stage'
import { BODY, FULL_VS, PLASTER_FS, RING_FS, RING_VS, TAIL, WALL_FS, YARN_FS, YARN_VS } from './yarn'

const { mix, spring, pull, program } = tools

// The dyer's colors: madder, orange peel, saffron, undyed wool, cochineal, black goat hair, weld over indigo.
const DYES = ['#c22d28', '#ee7327', '#f7b32b', '#f4e8d0', '#ef8ea2', '#231d26', '#8d9a3e'].map((h) => {
  const n = parseInt(h.slice(1), 16)
  return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255].map((v) => v ** 2.2)
})
const SHARE = [0.23, 0.38, 0.55, 0.75, 0.87, 0.93, 1]
const seeded = (s: number) => () => (s = (s * 16807) % 2147483647) / 2147483647

const pickDye = (x: number) => SHARE.findIndex((v) => x <= v)
// The hand takes a cord it presses on, unless it's pressing a button or picking words.
const taken = (e: Event) =>
  (e.target as Element).closest?.('a, button, input, summary, label, .panel, [data-grip], pre')

export interface Cords extends Part {
  first: number
  /** The visitor's hold on the last rope: where it's taken, how far it's drawn, and how far it was when it's let go. */
  grab: (x: number, y: number) => void
  drag: (x: number, y: number) => void
  drop: () => number
  ropes: Cloth
  /** Where a cord's end is now. */
  tip: (i: number) => { x: number; y: number }
  /** How far the hand is from a cord. */
  from: (i: number) => number
  /** What the hand just touched. */
  onPluck: (i: number) => void
}

export function cords(P: Page, el: HTMLElement, scene: Scene): Cords | null {
  const doc = el.ownerDocument
  const cv = doc.createElement('canvas')
  cv.className = 'cords-canvas'
  cv.setAttribute('aria-hidden', 'true')
  const gl = cv.getContext('webgl2', { alpha: false, antialias: false, powerPreference: 'high-performance' })
  if (!gl) return null
  const { s } = scene

  const N = P.phone ? 40 : 68
  const set = lays(N, s.rtl, P.phone)
  const ropes = cloth(N, (i) => set.all[i].r[5])
  const rnd = seeded(23)
  const looks = set.all.map((k) => {
    const main = pickDye(rnd())
    const second = k.r[5] < 0.34 ? pickDye(rnd()) : main
    return [main, second, main === 3 ? 0 : 3, 0] as const
  })
  // The cord the story starts with is madder red, one everybody sees.
  looks[set.first] = [0, 0, 3, 0]
  const byColor = looks.map((l, i) => [l[0] * 10 + l[1], i] as const).toSorted((a, b) => a[0] - b[0])
  byColor.forEach(([, i], at) => (set.all[i].sorted = at))

  const yarn = program(gl, YARN_VS, YARN_FS)
  const ring = program(gl, RING_VS, RING_FS)
  const wall = program(gl, FULL_VS, WALL_FS)
  const plaster = program(gl, FULL_VS, PLASTER_FS)
  gl.bindVertexArray(gl.createVertexArray())

  // The plaster is painted once, by the graphics card, and nothing has to be loaded for it.
  const lime = gl.createTexture()
  gl.activeTexture(gl.TEXTURE1)
  gl.bindTexture(gl.TEXTURE_2D, lime)
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1024, 1024, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
  const frame = gl.createFramebuffer()
  gl.bindFramebuffer(gl.FRAMEBUFFER, frame)
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, lime, 0)
  gl.viewport(0, 0, 1024, 1024)
  gl.useProgram(plaster.p)
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
  gl.bindFramebuffer(gl.FRAMEBUFFER, null)
  gl.deleteFramebuffer(frame)
  gl.deleteProgram(plaster.p)
  gl.generateMipmap(gl.TEXTURE_2D)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)

  const tex = gl.createTexture()
  gl.activeTexture(gl.TEXTURE0)
  gl.bindTexture(gl.TEXTURE_2D, tex)
  for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.NEAREST)
  for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE)
  const data = new Float32Array(M * 2 * 4 * N)
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, M * 2, N, 0, gl.RGBA, gl.FLOAT, data)
  gl.enable(gl.BLEND)
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
  gl.useProgram(yarn.p)
  gl.uniform3fv(yarn.u('dye'), new Float32Array(DYES.flat()))
  const lookData = new Int32Array(80 * 4)
  looks.forEach((l, i) => lookData.set(l, i * 4))
  gl.uniform4iv(yarn.u('look'), lookData)
  gl.useProgram(wall.p)
  gl.uniform1i(wall.u('lime'), 1)

  el.append(cv)
  P.root.classList.add('has-cords')
  // The bar is in front of the page and the wall behind it, so the bar has a picture of its own of its strip of wall.
  const face = doc.createElement('canvas')
  face.setAttribute('aria-hidden', 'true')
  const ink = face.getContext('2d', { alpha: false })!
  P.root.querySelector('.bar')!.prepend(face)

  // The page opens: the cords are let down from the rail, and swing a little past their length.
  const open = set.all.map(() => spring(P.calm ? 1 : 0))
  s.open = open.map((o) => o.x)
  const tug = spring(0)
  const aside = spring(0)
  const pulled = { down: false, x: 0, y: 0, toX: 0, toY: 0 }
  const hand: Hand = { x: 0, y: 0, on: false, down: false }
  let laid = -1
  let began = -1
  let first = true
  let over = false
  let ringAt: RingAt | null = null

  let away = false
  const press = (e: PointerEvent) => {
    if (e.button || e.pointerType === 'touch' || taken(e)) return
    const i = ropes.near(P.pointer.x, P.pointer.y, s.r + 16)
    if (i < 0) return
    e.preventDefault()
    ropes.held = i
    self.onPluck(i)
    P.root.classList.add('is-holding')
  }
  const release = () => {
    ropes.held = -1
    P.root.classList.remove('is-holding')
  }
  P.on(P.win, 'pointerdown', ((e: PointerEvent) => {
    // A finger is only there from now on, and it's the page's again as soon as it scrolls.
    away = false
    Object.assign(P.pointer, { x: e.clientX, y: e.clientY, seen: P.time || 0.001 })
    press(e)
  }) as (e: Event) => void)
  for (const end of ['pointerup', 'pointercancel', 'blur']) P.on(P.win, end, release)
  P.on(doc.documentElement, 'pointerleave', () => (away = true))
  P.on(P.win, 'pointermove', ((e: PointerEvent) => {
    away = e.pointerType === 'touch' && !e.isPrimary
  }) as (e: Event) => void)
  for (const end of ['pointerup', 'pointercancel'])
    P.on(P.win, end, ((e: PointerEvent) => {
      if (e.pointerType === 'touch') away = true
    }) as (e: Event) => void)

  const drawRing = (mode: number) => {
    if (!ringAt) return
    const r = Math.max(2, ringAt.r)
    if (ringAt.x < -r * 3 || ringAt.x > s.W + r * 3 || ringAt.y < -r * 3 || ringAt.y > s.H + r * 3) return
    const dx = mode > 1.5 ? Math.min(16, r * 0.45) : 0
    gl.useProgram(ring.p)
    gl.uniform4f(ring.u('box'), ringAt.x + dx, ringAt.y + dx * 1.5, r * 1.6, 1.6)
    gl.uniform2f(ring.u('S'), s.W, tall)
    gl.uniform2f(ring.u('turn'), ringAt.yaw, ringAt.pitch)
    gl.uniform1f(ring.u('tube'), ringAt.tube)
    gl.uniform1f(ring.u('mode'), mode)
    gl.uniform3fv(ring.u('wall'), scene.around)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
  }
  const drawCords = (far: number) => {
    gl.useProgram(yarn.p)
    gl.uniform2f(yarn.u('S'), s.W, tall)
    gl.uniform1i(yarn.u('far'), far)
    gl.uniform2f(yarn.u('sun'), 0.5, 0.86)
    gl.uniform2f(yarn.u('light'), -0.42, -0.62)
    gl.uniform3fv(yarn.u('wall'), scene.around)
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, (BODY + TAIL + 1) * 2, far ? N : N * 2)
  }
  const frontData = new Float32Array(16)
  const tintData = new Float32Array(12)
  const drawWall = (rail: number) => {
    gl.useProgram(wall.p)
    gl.uniform2f(wall.u('S'), s.W, tall)
    gl.uniform1f(wall.u('bar'), s.bar)
    gl.uniform1f(wall.u('rail'), rail)
    gl.uniform3fv(wall.u('base'), scene.base)
    frontData.fill(0)
    scene.fronts.forEach((f, i) => {
      frontData.set([f.kind, f.x, f.y, f.far], i * 4)
      tintData.set(f.color, i * 3)
    })
    gl.uniform4fv(wall.u('front'), frontData)
    gl.uniform3fv(wall.u('tint'), tintData)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
  }

  // On a phone the canvas is as tall as the screen without its address bar, so no strip is left bare when that goes.
  let tall = P.h
  const draw = () => {
    tall = Math.max(P.h, cv.clientHeight)
    // Twice the screen's own dots on an ordinary display, so the twist of the wool stays clean, within reason.
    const most = Math.sqrt(8.4e6 / (s.W * tall))
    const dots = P.phone ? Math.min(2, P.win.devicePixelRatio || 1) : 2
    const scale = Math.max(P.phone ? 1.5 : 1, Math.min(dots, most) * P.quality)
    const W = Math.round(s.W * scale)
    const H = Math.round(tall * scale)
    if (cv.width !== W || cv.height !== H) Object.assign(cv, { width: W, height: H })
    for (let i = 0; i < N; i++) {
      const pose = ropes.poses[i]
      const o = i * M
      const high = mix(14, 58, (set.all[i].r[3] * 7) % 1)
      // What's drawn out comes from behind the rail, so the twist of the rest stays where it is.
      let L = pose.lean > 0 ? s.r * 8.2 * 200 - ropes.drawn[i] : 0
      for (let j = 0; j < M; j++) {
        const d = (i * M * 2 + j * 2) * 4
        if (j) L += Math.sqrt((ropes.x[o + j] - ropes.x[o + j - 1]) ** 2 + (ropes.y[o + j] - ropes.y[o + j - 1]) ** 2)
        data[d] = ropes.x[o + j]
        data[d + 1] = ropes.y[o + j]
        data[d + 2] = pose.w[j] * s.r
        data[d + 3] = high + ropes.lift[i] * 34 * Math.min(1, (3 * j) / M)
        data[d + 4] = L
        data[d + 5] = pose.lum[j]
        data[d + 6] = pose.tail
        data[d + 7] = pose.touch
      }
    }
    gl.viewport(0, 0, W, H)
    drawWall(0)
    gl.activeTexture(gl.TEXTURE0)
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, M * 2, N, gl.RGBA, gl.FLOAT, data)
    drawCords(1)
    drawRing(2)
    drawRing(0)
    drawCords(0)
    drawRing(1)
    // The rail, over the cords that come out from behind it.
    const strip = Math.round(s.bar * scale)
    gl.enable(gl.SCISSOR_TEST)
    gl.scissor(0, H - strip, W, strip)
    drawWall(1)
    gl.disable(gl.SCISSOR_TEST)
    if (face.width !== W || face.height !== strip) Object.assign(face, { width: W, height: strip })
    ink.drawImage(cv, 0, 0, W, strip, 0, 0, W, strip)
  }

  const self: Cords = {
    name: 'cords',
    el,
    first: set.first,
    onPluck: () => {},
    from: (i) => ropes.from(i, hand.x, hand.y),
    step(T, dt) {
      if (began < 0) began = T
      if (laid !== scene.resized) {
        laid = scene.resized
        // As they are when the scene is pinned, wherever the page is now.
        const up = P.rect(P.root.querySelector('.story [data-pin]')!).top
        const pinned = { ...s, n: N, box: { ...s.box } }
        for (const k of ['crowd', 'eye', 'word'] as const) pinned.box[k] = { ...s.box[k], y: s.box[k].y - up }
        set.layOut(pinned)
      }
      s.n = N
      if (!P.calm)
        open.forEach((o, i) => {
          const k = set.all[i]
          const wait = 0.1 + Math.abs(i / N - (s.rtl ? 0.8 : 0.2)) * 0.45 + k.r[2] * 0.12
          if (T - began > wait) pull(o, 1, 46, 0.62, Math.min(dt, 0.02))
          s.open[i] = o.x
        })
      const [stiff, calm] = pulled.down ? [1600, 1] : [170, 0.24]
      pull(tug, pulled.down ? 340 * Math.tanh(Math.max(-60, pulled.toY - pulled.y) / 340) : 0, stiff, calm, dt)
      pull(aside, pulled.down ? 560 * Math.tanh((pulled.toX - pulled.x) / 560) : 0, pulled.down ? 1600 : 95, calm, dt)
      s.tug = tug.x
      s.aside = aside.x
      for (let i = 0; i < N; i++) set.pose(i, ropes.poses[i], s)
      ringAt = set.ring(s)
      Object.assign(hand, {
        x: P.pointer.x,
        y: P.pointer.y,
        on: P.pointer.seen > 0 && !P.calm && !away && !pulled.down,
        down: ropes.held >= 0,
      })
      if (first || P.calm) ropes.settle()
      else ropes.step(Math.min(dt, 0.04), T, hand, { w: s.W, h: s.H, r: s.r, rail: s.bar })
      first = false
      // Over a cord the cursor is a hand.
      const near = hand.on && ropes.held < 0 && ropes.near(hand.x, hand.y, s.r + 12) >= 0
      if (near !== over) P.root.classList.toggle('is-near', (over = near))
      draw()
    },
    stop() {
      gl.getExtension('WEBGL_lose_context')?.loseContext()
      cv.remove()
      face.remove()
    },
    ropes,
    tip(i) {
      const o = i * M + M - 1
      return { x: ropes.x[o], y: ropes.y[o] }
    },
    grab(x, y) {
      Object.assign(pulled, { down: true, x, y, toX: x, toY: y })
    },
    drag(x, y) {
      Object.assign(pulled, { toX: x, toY: y })
    },
    drop() {
      const far = pulled.down ? Math.hypot(tug.x, aside.x) : 0
      pulled.down = false
      return far
    },
  }
  ropes.onPluck = (i) => self.onPluck(i)
  return self
}
