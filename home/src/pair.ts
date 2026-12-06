// Zimam in Arabic, searching Arabic titles the way the app does: with the app's own folding, so a word is found
// whatever its hamza, its tā' marbūṭa or its diacritics.
import { normalize } from '../../src/lib/text'
import { ARABIC_ITEMS } from './data/arabic'
import { icon } from './icons'

const rtf = new Intl.RelativeTimeFormat('ar-u-nu-latn', { numeric: 'auto' })
const ago = (m: number) => {
  const d = Math.round(m / 1440)
  if (d < 30) return rtf.format(-d, 'day')
  if (d < 365) return rtf.format(-Math.round(d / 30.4), 'month')
  return rtf.format(-Math.round(d / 365), 'year')
}
const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)

// Marks the matched words in the title, as they are written, not as they're folded.
const mark = (title: string, query: string) => {
  const q = normalize(query.trim())
  if (!q) return esc(title)
  const chars = Array.from(title)
  const folded = chars.map((c) => normalize(c))
  const flat = folded.join('')
  const at = flat.indexOf(q)
  if (at < 0) return esc(title)
  // Map the folded offsets back to the title's own characters: diacritics fold to nothing.
  let pos = 0
  let start = -1
  let end = chars.length
  for (let i = 0; i < chars.length; i++) {
    if (start < 0 && pos >= at && folded[i]) start = i
    pos += folded[i].length
    if (start >= 0 && pos >= at + q.length) {
      end = i + 1
      break
    }
  }
  return `${esc(chars.slice(0, start).join(''))}<mark>${esc(chars.slice(start, end).join(''))}</mark>${esc(chars.slice(end).join(''))}`
}

export function mountPair(root: HTMLElement) {
  const input = root.querySelector('input')!
  const rows = root.querySelector<HTMLElement>('[data-rows]')!
  const count = root.querySelector<HTMLElement>('[data-count]')!
  const render = () => {
    const q = normalize(input.value.trim())
    const shown = ARABIC_ITEMS.filter((it) => !q || normalize(it.t).includes(q))
    count.textContent = String(shown.length)
    rows.innerHTML =
      shown
        .map((it) => {
          const kind =
            it.k === 'p'
              ? it.state === 'm'
                ? ['git_merge', 'merged']
                : it.state === 'c'
                  ? ['git_pull_request_closed', 'closed']
                  : ['git_pull_request', '']
              : it.state === 'c'
                ? ['issue_closed', 'done']
                : ['issue_opened', '']
          const labels = it.l
            .slice(0, 1)
            .map(([n, c]) => `<span class="tag"><i style="background:#${c}"></i>${esc(n)}</span>`)
            .join('')
          return `<div class="row"><span class="ic ${kind[1]}">${icon(kind[0] as 'git_merge')}</span><div class="main"><div class="t"><span class="tt">${mark(it.t, input.value)}</span>${labels}</div><div class="meta"><span class="ref" dir="ltr">${esc(it.repo)}#${it.n}</span><img src="https://avatars.githubusercontent.com/${it.av}?s=32&v=4" alt="" loading="lazy" width="16" height="16"><span class="by">بقلم ${esc(it.a)}</span><span class="upd">تحرّك ${ago(it.u)}</span></div></div><div class="side">${it.c ? `<span class="cm">${icon('comment')}${it.c}</span>` : ''}</div></div>`
        })
        .join('') || '<div class="empty">لا شيء يطابق</div>'
  }
  input.addEventListener('input', render)
  render()
}
