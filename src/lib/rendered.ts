// A file shown rendered rather than as its source: Markdown as GitHub draws it, with its links into the repository
// pointed at the commit it's read at, and the blocks that changed between two of its versions marked.
import { diffArrays } from 'diff'

import type { GitHub } from './github'
import { isImmutableOid, tokenFingerprint, warmOf } from './warm'

const MARKDOWN = /\.(?:md|markdown|mdown|mkdn?|mdwn)$/i

/** How a file shows rendered: drawn as Markdown, or as the image an SVG is. Null for one that has only its source. */
export function renderedAs(path: string): 'markdown' | 'image' | null {
  if (MARKDOWN.test(path)) return 'markdown'
  return /\.svg$/i.test(path) ? 'image' : null
}

// YAML front matter, as static sites read it before a page's Markdown. GitHub's pages draw it as a table, but its API
// draws it as Markdown, a rule and a heading.
const FRONT = /^---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/

/** Where a file was read: its repository, the commit, and its path there. */
export interface Place {
  repo: string
  commit: string
  path: string
}

/** A Markdown file as GitHub draws it, and its front matter, shown apart as it is. */
export interface Drawn {
  html: string
  front: string | null
}

/** A version of a Markdown file drawn, and where it was read. */
export type Version = Drawn & Place

// Signed GitHub upload URLs expire in five minutes, and RenderedFile doesn't renew them: never persist HTML with one.
const HAS_SIGNED = /private-user-images\.githubusercontent\.com[^"'\s>]*[?&]jwt=/i

/** Whether rendered HTML holds an expiring signed GitHub upload link that must not be reused past its short lifetime. */
export const hasSignedUpload = (html: string) => HAS_SIGNED.test(html)

/**
 * Draws a Markdown file's text as GitHub does, its references to issues and pull requests linked in `repo`. GitHub has
 * nothing to draw of an empty one, and isn't asked. Immutable drawings without signed upload links are kept warm
 * across reloads.
 */
export async function drawMarkdown(gh: GitHub, repo: string, text: string, blobOid?: string): Promise<Drawn> {
  const found = FRONT.exec(text)
  const body = found ? text.slice(found[0].length) : text
  const front = found ? (found[1] ?? '') : null
  if (!body.trim()) return { html: '', front }
  const warm = warmOf(gh)
  const key = `drawn:${repo.toLowerCase()}:${isImmutableOid(blobOid) ? blobOid : `${body.length}:${tokenFingerprint(body)}`}`
  if (warm) {
    const cached = await warm.get<Drawn>('git', key)
    if (cached) return cached
  }
  const load = async (): Promise<Drawn> => {
    const gen = warm?.generation()
    const drawn: Drawn = { html: await gh.markdown(body, repo), front }
    if (warm && !HAS_SIGNED.test(drawn.html)) void warm.set('git', key, drawn, undefined, gen)
    return drawn
  }
  return warm ? warm.dedupe(key, load) : load()
}

const RAW = 'https://raw.githubusercontent.com'
// Where a file's relative addresses lead at a commit: its images to the files, and its links to GitHub's pages of them.
const filesAt = (repo: string, commit: string) => `${RAW}/${repo}/${commit}`
const pagesAt = (repo: string, commit: string) => `https://github.com/${repo}/blob/${commit}`
// What relative addresses are read against: no address leads there but those relative to it.
const HERE = 'https://repository.invalid'

/** A path as an address holds it: each part escaped, so a name like `c#` or `100%` stays a name. */
export const escapePath = (path: string) => path.split('/').map(encodeURIComponent).join('/')

/**
 * The path in the repository a relative address in the file at `path` leads to, with its query and its hash, read as
 * a browser reads it. Null for any other address, as one that leads to another site through `/\\host`, and for none.
 */
function resolve(address: string, path: string): URL | null {
  if (!address.trim()) return null
  try {
    const url = new URL(address, `${HERE}/${escapePath(path)}`)
    return url.origin === HERE ? url : null
  } catch {
    return null
  }
}

/**
 * GitHub's drawing of a file, with its relative images pointed at the files at the commit, and its relative links at
 * GitHub's page of them there. Parsed apart from the page, nothing in it runs or loads.
 */
export function placeLinks(html: string, { repo, commit, path }: Place): string {
  const document = new DOMParser().parseFromString(html, 'text/html')
  for (const image of document.querySelectorAll('img[src]')) {
    const at = resolve(image.getAttribute('src')!, path)
    if (at) image.setAttribute('src', `${filesAt(repo, commit)}${at.pathname}`)
  }
  for (const link of document.querySelectorAll('a[href]')) {
    const at = resolve(link.getAttribute('href')!, path)
    if (at) link.setAttribute('href', `${pagesAt(repo, commit)}${at.pathname}${at.search}${at.hash}`)
  }
  return document.body.innerHTML
}

/**
 * The file an image shows from the repository, at one of `commits`, as placeLinks points them: null for any other
 * image. Its address is read as a browser reads it, and a path that would lead anywhere else, as through a `..` or an
 * escaped `/`, is no file there: a pull request's Markdown can't send a read with the reader's token elsewhere.
 */
export function repositoryImage(src: string, repo: string, commits: ReadonlySet<string>): Place | null {
  const url = URL.parse(src)
  if (url?.origin !== RAW) return null
  const [owner, name, commit, ...parts] = url.pathname.slice(1).split('/')
  if (`${owner}/${name}` !== repo || !commits.has(commit) || !parts.length) return null
  try {
    const path = parts.map(decodeURIComponent)
    return path.some((part) => !part || part === '.' || part === '..' || /[/\\]/.test(part))
      ? null
      : { repo, commit, path: path.join('/') }
  } catch {
    return null
  }
}

/**
 * A file's newest version drawn, cleaned by `clean`. With its version before, the blocks the new one adds are marked
 * `rendered-add`, and those it removes show where they were, marked `rendered-del`. A block that changed shows as
 * both, its old self over its new one, and a list that changed as one list, its items marked so. The first block of
 * each change has `data-change`, as the first line of a change in a diff does, for the keys. Blocks are told apart by
 * their HTML, without what differs between the versions though the block doesn't: see keyOf.
 */
export function drawChanges(
  old: Version | null,
  next: Version,
  clean: (html: string) => DocumentFragment,
): DocumentFragment {
  const drawn = (version: Version) => {
    const fragment = clean(placeLinks(version.html, version))
    if (version.front !== null) {
      const pre = fragment.ownerDocument.createElement('pre')
      const code = fragment.ownerDocument.createElement('code')
      code.textContent = version.front
      pre.append(code)
      fragment.prepend(pre)
    }
    return fragment
  }
  const out = drawn(next)
  const after = blocksOf(out)
  if (!old) {
    out.replaceChildren(...after)
    return out
  }
  const keys = { old: keyOf(old), new: keyOf(next) }
  out.replaceChildren(
    ...changes(blocksOf(drawn(old)), after, keys).flatMap((run) => {
      if (run.same) return run.same
      const blocks = paired(run.removed, run.added, keys)
      stopAt(blocks)
      return blocks
    }),
  )
  return out
}

const MARKED = '.rendered-add, .rendered-del'

/** Gives a change's first marked block a stop for the change keys: a list that changed has one at each change. */
function stopAt(blocks: Element[]) {
  blocks
    .map((block) => (block.matches(MARKED) ? block : block.querySelector(MARKED)))
    .find(Boolean)
    ?.setAttribute('data-change', '')
}

type Keys = { old: (block: Element) => string; new: (block: Element) => string }

// GitHub tells each drawing's footnotes apart by a hash of its whole text, so any change elsewhere changes them all.
const FOOTNOTE = /(#user-content-fn(?:ref)?-[^"#]*?)-[0-9a-f]{32}(?=")/g

/**
 * What tells a version's block apart: its HTML, without what differs between versions though the block doesn't: the
 * commit its links point at, the file's own path in a link to a place in it, and its footnotes' hash.
 */
function keyOf(version: Version) {
  const pages = pagesAt(version.repo, version.commit)
  const links = [`${pages}/${escapePath(version.path)}#`, filesAt(version.repo, version.commit), pages]
  return (block: Element) =>
    links
      .reduce((html, link) => html.replaceAll(link, link.endsWith('#') ? '#' : ''), block.outerHTML)
      .replace(FOOTNOTE, '$1')
}

/** Two versions' blocks in runs: the same in both, or those removed and those added in their place. */
function changes(before: Element[], after: Element[], keys: Keys) {
  const runs: ({ same: Element[] } | { same?: undefined; removed: Element[]; added: Element[] })[] = []
  let [from, to] = [0, 0]
  for (const part of diffArrays(before.map(keys.old), after.map(keys.new))) {
    if (!part.added && !part.removed) {
      from += part.count
      runs.push({ same: after.slice(to, (to += part.count)) })
      continue
    }
    let last = runs.at(-1)
    if (!last || last.same) runs.push((last = { removed: [], added: [] }))
    if (part.removed) last.removed.push(...before.slice(from, (from += part.count)))
    else last.added.push(...after.slice(to, (to += part.count)))
  }
  return runs
}

/**
 * Blocks removed and those added in their place, marked. As many of each, each old one goes over the new one it
 * became, and a list over a list becomes one list. Otherwise all those removed go over all those added.
 */
function paired(removed: Element[], added: Element[], keys: Keys): Element[] {
  if (removed.length !== added.length)
    return [...removed.map((block) => mark(block, 'del')), ...added.map((block) => mark(block, 'add'))]
  return removed.flatMap((block, at) =>
    LISTS.has(block.tagName) && block.tagName === added[at].tagName
      ? [listChanges(block, added[at], keys)]
      : [mark(block, 'del'), mark(added[at], 'add')],
  )
}

const LISTS = new Set(['OL', 'UL'])

function mark(block: Element, how: 'add' | 'del') {
  block.classList.add(`rendered-${how}`)
  return block
}

/** Gives a numbered list's items their numbers, as they'd count without the others put among them. */
function number(list: Element, items: Element[]) {
  if (list instanceof HTMLOListElement) items.forEach((item, at) => item.setAttribute('value', String(list.start + at)))
}

/**
 * The new list with the old one's removed items where they were, and the items each adds and removes marked, paired
 * as blocks are. In a numbered list each item keeps its own version's number.
 */
function listChanges(old: Element, next: Element, keys: Keys): Element {
  const before = [...old.children]
  const after = [...next.children]
  const runs = changes(before, after, keys)
  number(old, before)
  number(next, after)
  next.replaceChildren(
    ...runs.flatMap((run) => {
      if (run.same) return run.same
      const items = paired(run.removed, run.added, keys)
      stopAt(items)
      return items
    }),
  )
  return next
}

/** A drawing's blocks: its elements at the top, and any text there in a paragraph of its own. */
function blocksOf(fragment: DocumentFragment): Element[] {
  const blocks: Element[] = []
  for (const node of Array.from(fragment.childNodes)) {
    if (node.nodeType === Node.ELEMENT_NODE) blocks.push(node as Element)
    else if (node.nodeType === Node.TEXT_NODE && node.textContent!.trim()) {
      const paragraph = fragment.ownerDocument.createElement('p')
      paragraph.append(node)
      blocks.push(paragraph)
    }
  }
  return blocks
}
