import { describe, expect, it, vi } from 'vitest'

import { clean } from '@/lib/clean'
import type { GitHub } from '@/lib/github'
import { drawChanges, drawMarkdown, placeLinks, renderedAs, repositoryImage, type Version } from '@/lib/rendered'

const BASE = 'a'.repeat(40)
const HEAD = 'b'.repeat(40)
const RAW = 'https://raw.githubusercontent.com/acme/web'
const cleaned = (html: string) => clean(html, { video: { href: '', label: '' }, here: () => null })

/** A version of a file, docs/guide.md unless named, as GitHub draws it, at the base or the head. */
const version = (html: string, commit = HEAD, front: string | null = null, path = 'docs/guide.md'): Version => ({
  html,
  front,
  repo: 'acme/web',
  commit,
  path,
})
const COMMITS = new Set([BASE, HEAD])
/** Where placeLinks points a file's relative images and links. */
function placed(html: string, path = 'docs/guide.md') {
  const box = document.createElement('div')
  box.innerHTML = placeLinks(html, { repo: 'acme/web', commit: HEAD, path })
  return {
    images: [...box.querySelectorAll('img')].map((each) => each.getAttribute('src')),
    links: [...box.querySelectorAll('a')].map((each) => each.getAttribute('href')),
  }
}

/** How a block changed: added, removed or the same. */
const how = (block: Element) =>
  block.classList.contains('rendered-add') ? '+' : block.classList.contains('rendered-del') ? '-' : ' '

/** The drawing's blocks, each as how it changed and its text, and the change keys' stops. */
function shown(fragment: DocumentFragment) {
  const box = document.createElement('div')
  box.append(fragment)
  return {
    blocks: [...box.children].map((block) => `${how(block)}${block.textContent.trim()}`),
    stops: [...box.querySelectorAll('[data-change]')].map((stop) => stop.textContent.trim()),
    box,
  }
}

describe('a file shown rendered', () => {
  it('is a Markdown file drawn, or an SVG as an image, by its name', () => {
    expect(['README.md', 'docs/Guide.MARKDOWN', 'notes.mdown', 'a.mkd'].map(renderedAs)).toEqual(
      Array(4).fill('markdown'),
    )
    expect(renderedAs('logo.svg')).toBe('image')
    for (const path of ['app.ts', 'logo.png', 'md', 'page.mdx']) expect(renderedAs(path)).toBeNull()
  })

  it('is drawn by GitHub without its front matter, which shows apart as it is', async () => {
    const markdown = vi.fn(async (text: string) => `<p>${text.trim()}</p>`)
    const gh = { markdown } as unknown as GitHub
    expect(await drawMarkdown(gh, 'acme/web', '---\ntitle: Guide\n---\nHello')).toEqual({
      html: '<p>Hello</p>',
      front: 'title: Guide',
    })
    expect(markdown).toHaveBeenLastCalledWith('Hello', 'acme/web')
    expect(await drawMarkdown(gh, 'acme/web', '---\n---\nHi')).toEqual({ html: '<p>Hi</p>', front: '' })
    expect(await drawMarkdown(gh, 'acme/web', 'Plain\n---\nnot front')).toMatchObject({ front: null })
  })

  it('asks GitHub nothing for a file with nothing to draw', async () => {
    const markdown = vi.fn(async () => '<p>?</p>')
    const gh = { markdown } as unknown as GitHub
    expect(await drawMarkdown(gh, 'acme/web', '')).toEqual({ html: '', front: null })
    expect(await drawMarkdown(gh, 'acme/web', '---\ntitle: Only\n---\n\n')).toEqual({ html: '', front: 'title: Only' })
    expect(markdown).not.toHaveBeenCalled()
  })

  it('points relative images at the files at its commit, and relative links at GitHub’s pages of them', () => {
    const html = placeLinks(
      [
        '<img src="shot.png">',
        '<img src="../logo.png">',
        '<img src="/top.png">',
        '<img src="https://camo.githubusercontent.com/x">',
        '<a href="./setup.md#install">setup</a>',
        '<a href="#usage">usage</a>',
        '<a href="https://example.com/">away</a>',
        '<a href="mailto:a@b.c">mail</a>',
      ].join(''),
      { repo: 'acme/web', commit: HEAD, path: 'docs/guide.md' },
    )
    const box = document.createElement('div')
    box.innerHTML = html
    expect([...box.querySelectorAll('img')].map((each) => each.getAttribute('src'))).toEqual([
      `${RAW}/${HEAD}/docs/shot.png`,
      `${RAW}/${HEAD}/logo.png`,
      `${RAW}/${HEAD}/top.png`,
      'https://camo.githubusercontent.com/x',
    ])
    expect([...box.querySelectorAll('a')].map((each) => each.getAttribute('href'))).toEqual([
      `https://github.com/acme/web/blob/${HEAD}/docs/setup.md#install`,
      `https://github.com/acme/web/blob/${HEAD}/docs/guide.md#usage`,
      'https://example.com/',
      'mailto:a@b.c',
    ])
  })

  it('keeps a path’s own characters, as in a folder named `c#` or `100%`', () => {
    expect(placed('<img src="shot.png"><a href="next.md">n</a><a href="#top">t</a>', 'docs/c#/guide.md')).toEqual({
      images: [`${RAW}/${HEAD}/docs/c%23/shot.png`],
      links: [
        `https://github.com/acme/web/blob/${HEAD}/docs/c%23/next.md`,
        `https://github.com/acme/web/blob/${HEAD}/docs/c%23/guide.md#top`,
      ],
    })
    const { images } = placed('<img src="shot.png">', 'docs/100%/guide.md')
    expect(repositoryImage(images[0]!, 'acme/web', COMMITS)).toMatchObject({ path: 'docs/100%/shot.png' })
  })

  it('leaves an address that isn’t relative as it is, however a browser would read it', () => {
    const { images, links } = placed(
      [
        '<img src="">',
        '<img src=" data:image/png;base64,AAAA">',
        '<a href="/\\[::1">bad</a>',
        '<a href="/\\evil.example/steal">a</a>',
        '<a href=" //evil.example/proto">b</a>',
        '<a href="&#x09;javascript:alert(1)">c</a>',
      ].join(''),
    )
    expect(images).toEqual(['', ' data:image/png;base64,AAAA'])
    expect(links).toEqual(['/\\[::1', '/\\evil.example/steal', ' //evil.example/proto', '\tjavascript:alert(1)'])
  })

  it('reads an image it points at the repository from there, at the commits drawn, and no other', () => {
    expect(repositoryImage(`${RAW}/${HEAD}/docs/my%20shot.png`, 'acme/web', COMMITS)).toEqual({
      repo: 'acme/web',
      commit: HEAD,
      path: 'docs/my shot.png',
    })
    expect(repositoryImage(`${RAW}/${BASE}/shot.png?raw=true#gh-dark-mode-only`, 'acme/web', COMMITS)).toEqual({
      repo: 'acme/web',
      commit: BASE,
      path: 'shot.png',
    })
    for (const src of [
      `${RAW}/main/docs/shot.png`,
      `${RAW}/${'c'.repeat(40)}/docs/shot.png`,
      `https://raw.githubusercontent.com/acme/webapp/${HEAD}/shot.png`,
      'https://camo.githubusercontent.com/x',
      `${RAW}/${HEAD}/%E0%A4%A.png`,
      `${RAW}/${HEAD}/`,
    ])
      expect([src, repositoryImage(src, 'acme/web', COMMITS)]).toEqual([src, null])
  })

  it('reads nothing outside the repository, whatever a pull request’s Markdown points at', () => {
    // A relative path with its slashes escaped, which placeLinks keeps escaped, and a raw address with `..` in it.
    const { images } = placed('<img src="%2e%2e%2f%2e%2e%2f%2e%2e%2f%2e%2e%2frepos%2fvictim%2fprivate%2fsecret.png">')
    for (const src of [
      images[0]!,
      `${RAW}/${HEAD}/../../../../repos/victim/private/contents/secret.png`,
      `${RAW}/${HEAD}/docs/%2e%2e/%2e%2e/%2e%2e/%2e%2e/repos/victim/private/secret.png`,
      `${RAW}/${HEAD}/docs/a%5C..%5Csecret.png`,
    ])
      expect([src, repositoryImage(src, 'acme/web', COMMITS)]).toEqual([src, null])
  })
})

// GitHub's footnotes, each drawing's with a hash of its whole text, as it gives them.
const note = (hash: string) =>
  `<p>Text<sup><a href="#user-content-fn-1-${hash}" id="user-content-fnref-1-${hash}">1</a></sup></p>` +
  `<ol><li id="user-content-fn-1-${hash}"><p>Note <a href="#user-content-fnref-1-${hash}">↩</a></p></li></ol>`

describe('what changed in a file shown rendered', () => {
  it('marks nothing in a file it adds or removes', () => {
    const { blocks, stops } = shown(drawChanges(null, version('<h1>Guide</h1>\n<p>Hello</p>'), cleaned))
    expect(blocks).toEqual([' Guide', ' Hello'])
    expect(stops).toEqual([])
  })

  it('shows a block that changed as its old self over its new one, a stop for the keys at the first of each change', () => {
    const old = version('<p>One</p><p>Two</p><p>Three</p><p>Four</p>', BASE)
    const next = version('<p>One</p><p>Deux</p><p>Three</p><p>Quatre</p><p>Five</p>')
    const { blocks, stops } = shown(drawChanges(old, next, cleaned))
    expect(blocks).toEqual([' One', '-Two', '+Deux', ' Three', '-Four', '+Quatre', '+Five'])
    expect(stops).toEqual(['Two', 'Four'])
  })

  it('pairs blocks removed with those added one by one only when there are as many of each', () => {
    const old = version('<p>Keep</p><p>A</p><p>B</p>', BASE)
    const next = version('<p>Keep</p><p>X</p><p>Y</p><p>Z</p>')
    expect(shown(drawChanges(old, next, cleaned)).blocks).toEqual([' Keep', '-A', '-B', '+X', '+Y', '+Z'])
  })

  it('shows a list that changed as one list, its items marked, each numbered as in its own version', () => {
    const old = version('<ol><li>Sign in</li><li>Open</li><li>Type</li><li>Save</li></ol>', BASE)
    const next = version('<ol start="1"><li>Sign in</li><li>Open</li><li>Write</li><li>Name</li><li>Save</li></ol>')
    const { box, stops } = shown(drawChanges(old, next, cleaned))
    const items = [...box.querySelectorAll('ol > li')].map(
      (item) => `${item.className || 'same'} ${item.getAttribute('value')} ${item.textContent}`,
    )
    expect(box.querySelectorAll('ol')).toHaveLength(1)
    expect(items).toEqual([
      'same 1 Sign in',
      'same 2 Open',
      'rendered-del 3 Type',
      'rendered-add 3 Write',
      'rendered-add 4 Name',
      'same 5 Save',
    ])
    expect(stops).toEqual(['Type'])
  })

  it('stops the change keys at each change in a list', () => {
    const old = version('<ul><li>One</li><li>Two</li><li>Three</li><li>Four</li></ul>', BASE)
    const next = version('<ul><li>Un</li><li>Two</li><li>Three</li><li>Quatre</li></ul>')
    expect(shown(drawChanges(old, next, cleaned)).stops).toEqual(['One', 'Four'])
  })

  it('takes footnotes as unchanged when only text elsewhere changed', () => {
    const old = version(`<p>Old intro</p>${note('8b4652702eaa6bbf2c17730045ad0c0c')}`, BASE)
    const next = version(`<p>New intro</p>${note('28e0b31034a64a4d4fb2e0114c01c252')}`)
    expect(shown(drawChanges(old, next, cleaned)).blocks).toEqual(['-Old intro', '+New intro', ' Text1', ' Note ↩'])
  })

  it('takes a renamed file’s links to places in itself as unchanged', () => {
    const html = '<p><a href="#install">Install</a></p><p>Body</p>'
    const old = version(html, BASE, null, 'docs/old.md')
    const next = version(html, HEAD, null, 'docs/new.md')
    expect(shown(drawChanges(old, next, cleaned)).blocks).toEqual([' Install', ' Body'])
  })

  it('takes a block whose images and links are the same files in both versions as unchanged', () => {
    const same = '<p><img src="shot.png" alt="Shot"></p><p><a href="setup.md">Setup</a></p>'
    const old = version(`${same}<p>Old</p>`, BASE)
    const next = version(`${same}<p>New</p>`)
    const { box, blocks } = shown(drawChanges(old, next, cleaned))
    expect(blocks).toEqual([' ', ' Setup', '-Old', '+New'])
    expect(box.querySelector('img')!.getAttribute('src')).toBe(`${RAW}/${HEAD}/docs/shot.png`)
  })

  it('shows its front matter as code before it, marked when it changed', () => {
    const old = version('<p>Body</p>', BASE, 'title: Old')
    const next = version('<p>Body</p>', HEAD, 'title: New')
    const { box, blocks } = shown(drawChanges(old, next, cleaned))
    expect(blocks).toEqual(['-title: Old', '+title: New', ' Body'])
    expect(box.querySelector('pre > code')!.textContent).toBe('title: Old')
  })
})
