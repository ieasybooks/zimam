/* the live demo. The kit's sky, portal, growing window, companion, status pill and tilt aren't used here and are left out. */
import { clamp, mix, range, smooth, spring, pull, nums } from './core.js'

/* ---- live demo: a real, working copy of the product, with a camera.
   <div data-demo data-size="1200 760"><div data-ui> real html </div></div>
   Steps are anywhere in the same track: <li data-step data-look="#inbox" data-zoom="1.5" data-tap="#send">
   Inside the ui, data-from="1" data-to="2" shows things only in those steps (class is-now).
   The page tells the story until the visitor takes over: click it and it is theirs, camera back, everything works. */
export function demo(P, el) {
  const ui = el.querySelector('[data-ui]'),
    doc = el.ownerDocument,
    [W, H] = nums(el.dataset.size, [1200, 760]),
    t = P.trackOf(el),
    scope = t ? t.el : el.closest('section') || P.root
  const steps = P.all('[data-step]', scope).map((e) => ({
      e,
      look: e.dataset.look,
      zoom: +e.dataset.zoom || 0,
      tap: e.dataset.tap,
    })),
    parts = P.all('[data-from]', el).map((e) => ({ e, a: +e.dataset.from, z: +(e.dataset.to ?? 99) }))
  const c = { x: spring(W / 2), y: spring(H / 2), k: spring(1), px: spring(W * 0.7), py: spring(H * 0.8) }
  let cur = -1,
    theirs = false,
    tapped = 0
  Object.assign(ui.style, {
    width: W + 'px',
    height: H + 'px',
    transformOrigin: '0 0',
    position: 'absolute',
    left: 0,
    top: 0,
  })
  let hand = null
  if (steps.some((s) => s.tap)) {
    hand = doc.createElement('div')
    hand.className = 'demo-hand'
    hand.setAttribute('aria-hidden', 'true')
    hand.innerHTML =
      '<svg viewBox="0 0 24 24" width="30" height="30"><path d="M5 2.5v16.2l4.3-4 2.6 6.1 2.9-1.2-2.6-6h6z" fill="#111" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>'
    ui.append(hand)
  }
  const local = (q) => {
    const e = ui.querySelector(q)
    if (!e) return null
    let x = 0,
      y = 0,
      n = e
    while (n && n !== ui) {
      x += n.offsetLeft - (n.offsetParent === ui ? 0 : 0)
      y += n.offsetTop
      n = n.offsetParent
      if (n && n !== ui && !ui.contains(n)) break
    }
    return { x, y, w: e.offsetWidth, h: e.offsetHeight, e }
  }
  const api = {
    name: 'demo',
    el,
    get step_() {
      return cur
    },
    take(on = true) {
      if (theirs === on) return
      theirs = on
      el.classList.toggle('is-theirs', on)
      P.emit(on ? 'take' : 'release', {}, el)
    },
    go(i) {
      set(i)
    },
  }
  const set = (i) => {
    if (i === cur) return
    cur = i
    tapped = P.time + 1.1
    steps.forEach((s, j) => {
      s.e.classList.toggle('is-now', j === i)
      s.e.classList.toggle('is-done', j < i)
    })
    parts.forEach((q) => q.e.classList.toggle('is-now', i >= q.a && i <= q.z))
    el.dataset.now = i
    P.emit('step', { index: i, name: steps[i] && steps[i].e.dataset.name }, el)
  }
  P.on(el, 'pointerdown', () => api.take(true))
  P.on(el, 'focusin', () => api.take(true))
  const btn = P.all('[data-demo-back]', scope)
  btn.forEach((b) => P.on(b, 'click', () => api.take(false)))
  steps.forEach((s, i) => {
    if (s.e.matches('button,[role=button]'))
      P.on(s.e, 'click', () => {
        if (t) {
          const r = t.el.getBoundingClientRect(),
            y =
              (P.opt.scroller ? P.opt.scroller.scrollTop : P.win.scrollY) +
              (r.top - P.top) / P.k +
              (t.el.offsetHeight - P.h) * ((i + 0.5) / steps.length)
          ;(P.opt.scroller || P.win).scrollTo({ top: y, behavior: P.calm ? 'auto' : 'smooth' })
        } else set(i)
      })
  })
  /* changed from the kit: the camera and the words go from step to step with the scroll itself, resting at each one,
     so they can't drift apart. data-zoom is the size of the ui on the screen: 1 is its own. */
  const N = steps.length
  const free = spring(0)
  let tall = 0
  api.step = (T, dt) => {
    if (!P.near(el, 0.3)) return
    const u = P.progress(el) * N,
      i = Math.min(N - 1, Math.floor(u)),
      f = N ? i + (i < N - 1 ? smooth(range(u - i, 0.62, 1)) : 0) : 0
    if (N) {
      const now = Math.round(P.calm ? i : f)
      if (now !== cur) {
        if (theirs && cur >= 0) api.take(false)
        set(now)
      }
      const box = steps[0].e.parentElement
      tall = box.clientHeight
      steps.forEach((s, j) => {
        const o = P.calm ? (j === i ? 0 : 9) : j - f,
          a = Math.abs(o)
        s.e.style.transform = `translate3d(0,${(clamp(o, -1, 1) * tall * 0.9).toFixed(2)}px,0)`
        s.e.style.opacity = (1 - smooth(range(a, 0.18, 0.62))).toFixed(3)
        s.e.style.visibility = a < 0.62 ? 'visible' : 'hidden'
      })
    } else if (cur < 0) set(0)
    const r = { width: el.clientWidth, height: el.clientHeight },
      fit = Math.min(r.width / W, r.height / H)
    const cam = (s) => {
      let x = W / 2,
        y = H / 2,
        k = fit
      const q = s && s.look ? local(s.look) : null
      if (q) {
        k = Math.min(s.zoom || 9, r.width / q.w, r.height / q.h)
        /* big enough to read as it is: the camera stays */
        if (k < fit * 1.18) return [W / 2, H / 2, fit]
        x = q.x + q.w / 2
        y = q.y + q.h / 2
      }
      const hw = r.width / 2 / k,
        hh = r.height / 2 / k
      return [hw * 2 >= W ? W / 2 : clamp(x, hw, W - hw), hh * 2 >= H ? H / 2 : clamp(y, hh, H - hh), k]
    }
    const a = cam(steps[Math.floor(f)]),
      b = cam(steps[Math.ceil(f)]),
      s = steps[cur]
    if (P.calm) free.x = 1
    else pull(free, theirs ? 1 : 0, 60, 1, dt)
    const whole = clamp(free.x)
    const [x, y, k] = a.map((v, j) => mix(mix(v, b[j], f % 1), [W / 2, H / 2, fit][j], whole))
    c.x.x = x
    c.y.x = y
    c.k.x = k
    ui.style.transform = `translate(${(r.width / 2 - c.x.x * c.k.x).toFixed(2)}px,${(r.height / 2 - c.y.x * c.k.x).toFixed(2)}px) scale(${c.k.x.toFixed(5)})`
    if (hand) {
      const q = s && s.tap && !theirs ? local(s.tap) : null
      hand.style.opacity = q ? 1 : 0
      if (q) {
        pull(c.px, q.x + q.w * 0.6, 46, 0.86, dt)
        pull(c.py, q.y + q.h * 0.6, 46, 0.86, dt)
        const press = T > tapped && T < tapped + 0.18
        hand.style.transform = `translate(${c.px.x}px,${c.py.x}px) scale(${press ? 0.82 : 1})`
        if (T > tapped && tapped > 0) {
          tapped = -tapped
          q.e.classList.add('is-tapped')
          P.win.setTimeout(() => q.e.classList.remove('is-tapped'), 260)
          P.emit('tap', { index: cur, target: s.tap }, el)
        }
      }
    }
  }
  return api
}
