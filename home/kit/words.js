/* words that act out what they say. Of the kit's acts this page uses one:
   data-act="light"   words light up one at a time as you read, driven by scroll, so it plays backwards too.
   The full text stays readable for screen readers and search. */
import { clamp, smooth } from './core.js'

const split = (el) => {
  const doc = el.ownerDocument,
    out = []
  const walk = (n) =>
    [...n.childNodes].forEach((c) => {
      if (c.nodeType === 3) {
        const f = doc.createDocumentFragment()
        c.textContent.split(/(\s+)/).forEach((w) => {
          if (!w) return
          if (/^\s+$/.test(w)) return f.append(' ')
          const s = doc.createElement('span')
          s.className = 'w'
          s.textContent = w
          out.push(s)
          f.append(s)
        })
        c.replaceWith(f)
      } else if (c.nodeType === 1 && c.tagName !== 'BR' && c.tagName !== 'svg') walk(c)
    })
  walk(el)
  return out
}
export function words(P, el) {
  const api = { name: 'words:' + el.dataset.act, el }
  if (P.calm) return api
  const L = split(el),
    n = L.length,
    lo = +(el.dataset.dim || 0.16)
  api.step = () => {
    if (!P.near(el, 0.1)) return
    const p = P.progress(el)
    L.forEach((s, i) => (s.style.opacity = (lo + (1 - lo) * smooth(clamp(p * (n + 5) - i))).toFixed(3)))
  }
  return api
}
