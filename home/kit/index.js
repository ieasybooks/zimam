/* Living Page kit, the parts this page uses: its clock, tracks, words and live demo. Its sky, card flock, photo rig and
   3D objects are left out. See home/direction.md. */
import * as core from './core.js'
import { demo } from './scenes.js'
import { words } from './words.js'

const PARTS = { act: words, demo }
export const tools = core
export const part = (name, fn) => {
  PARTS[name] = fn
}
export function mount(root, options = {}) {
  const P = core.createPage(root, options)
  root.__livingPage = P
  // What the others go by comes first, so all of them know this frame's place.
  if (options.first) P.add(options.first(P))
  for (const [name, fn] of Object.entries(PARTS))
    for (const el of P.all(`[data-${name}]`)) {
      try {
        const p = fn(P, el)
        if (p) P.add(p)
      } catch (e) {
        console.error('[living] could not start', name, el, e)
      }
    }
  P.get = (name, el) => P.parts.find((p) => (p.name || '').startsWith(name) && (!el || p.el === el))
  P.step(0.016)
  P.start()
  root.classList.add('is-ready')
  return P
}
