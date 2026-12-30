// Any GitHub pull request, issue or compare link opens on the same path in Zimam. The short host is all there is to type:
// the site sends such a path on to the app (public/forward.js), where the button goes straight away.
const HOST = 'zimam.codes'
const APP = 'https://app.zimam.codes'
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

export function mountSwap(form: HTMLFormElement) {
  const input = form.querySelector('input')!
  const host = form.querySelector<HTMLElement>('[data-host]')!
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches

  // Once the field is in view, github.com is taken back and Zimam's host typed in its place.
  const swap = async () => {
    host.style.setProperty('--caret', '1')
    await wait(500)
    for (let t = host.textContent; t; t = t.slice(0, -1)) {
      host.textContent = t
      await wait(45)
    }
    host.textContent = ''
    host.classList.add('on')
    await wait(180)
    for (let i = 1; i <= HOST.length; i++) {
      host.textContent = HOST.slice(0, i)
      await wait(65)
    }
    await wait(600)
    host.style.setProperty('--caret', '0')
  }
  if (still) {
    host.textContent = HOST
    host.classList.add('on')
  } else
    new IntersectionObserver(
      (entries, observer) => {
        if (!entries.some((e) => e.isIntersecting)) return
        observer.disconnect()
        void swap()
      },
      { threshold: 1 },
    ).observe(form)

  // A pasted link keeps only its path: github.com/owner/repo/pull/1 becomes /owner/repo/pull/1.
  input.addEventListener('input', () => {
    const m = input.value.match(
      /^\s*(?:https?:\/\/)?(?:www\.)?(?:github\.com|(?:app\.)?zimam\.codes|zimam\.ieasybooks\.com)(\/.*)$/i,
    )
    if (m) input.value = m[1]!
  })
  form.addEventListener('submit', (e) => {
    e.preventDefault()
    const path = input.value.trim().replace(/^\/?/, '/')
    // A repository's address or one below it, as the 404 page sends on (forward.js): the app opens its page, or
    // GitHub's.
    if (!/^\/[\w.-]+\/[\w.-]+(\/|$)/.test(path)) {
      input.focus()
      input.select()
      return
    }
    window.open(`${APP}${path}`, '_blank', 'noopener')
  })
}
