import { describe, expect, it } from 'vitest'

import {
  blobUrl,
  changedFileUrl,
  compareKey,
  comparePath,
  compareQuery,
  compareUrl,
  formatRef,
  gitHubAt,
  newPullUrl,
  parseLink,
  parseRef,
  pullPath,
  routeAt,
  sameRef,
  splitHead,
} from '@/lib/refs'

// What an address on Zimam's host shows, each kind as the tests below look at it.
function pullAt(path: string) {
  const route = routeAt(path, '')
  return route?.page === 'pull' ? { ref: route.ref, part: route.part, run: route.run } : null
}
function compareAt(path: string) {
  const route = routeAt(path, '')
  return route?.page === 'compare' ? route.compare : null
}
function compareAtOf(search: string) {
  const route = routeAt('/nuxt/nuxt/compare/main...feat', search)
  return route?.page === 'compare' ? { part: route.part, run: route.run } : null
}

describe('issue references', () => {
  it('reads and writes them the way GitHub writes them', () => {
    expect(parseRef('nuxt/nuxt#33041')).toEqual({ repo: 'nuxt/nuxt', number: 33041 })
    expect(parseRef('a-b/c.d_e#1')).toEqual({ repo: 'a-b/c.d_e', number: 1 })
    expect(formatRef({ repo: 'nuxt/nuxt', number: 33041 })).toBe('nuxt/nuxt#33041')
  })

  it('refuses anything else', () => {
    for (const text of ['', 'nuxt#1', 'nuxt/nuxt', 'nuxt/nuxt#', 'nuxt/nuxt#0', 'nuxt/nuxt#01', 'a/b/c#1', 'a b/c#1']) {
      expect(parseRef(text)).toBeNull()
    }
    expect(parseRef('nuxt/nuxt#1234567890')).toBeNull()
    expect(parseRef(null)).toBeNull()
  })

  it("ignores the case of a repository's name, as GitHub does", () => {
    expect(sameRef({ repo: 'Nuxt/Nuxt', number: 1 }, { repo: 'nuxt/nuxt', number: 1 })).toBe(true)
    expect(sameRef({ repo: 'nuxt/nuxt', number: 1 }, { repo: 'nuxt/nuxt', number: 2 })).toBe(false)
    expect(sameRef(null, { repo: 'nuxt/nuxt', number: 1 })).toBe(false)
  })
})

describe('pull request pages', () => {
  const ref = { repo: 'nuxt/nuxt', number: 36177 }
  const sha = '174dbb0a51ced4987800dc9a5ac39fd07396a951'

  it('read GitHub’s addresses: the part, and the commits the diff shows', () => {
    expect(pullAt('/nuxt/nuxt/pull/36177')).toEqual({ ref, part: 'conversation', run: null })
    expect(pullAt('/nuxt/nuxt/pull/36177/checks/')).toEqual({ ref, part: 'checks', run: null })
    expect(pullAt('/nuxt/nuxt/pull/36177/stack')).toEqual({ ref, part: 'stack', run: null })
    expect(pullAt(`/nuxt/nuxt/pull/36177/commits/${sha}`)?.run).toEqual({ before: null, last: sha })
    expect(pullAt('/nuxt/nuxt/pull/36177/files/41e4c13..174dbb0')?.run).toEqual({
      before: '41e4c13',
      last: '174dbb0',
    })
  })

  it('read GitHub’s newer address of the files, `/changes`, as the files', () => {
    expect(pullAt('/nuxt/nuxt/pull/36177/changes')).toEqual({ ref, part: 'files', run: null })
    const read = pullAt('/nuxt/nuxt/pull/36177/changes/41e4c13..174dbb0')!
    expect(read.run).toEqual({ before: '41e4c13', last: '174dbb0' })
    expect(pullPath(read)).toBe('/nuxt/nuxt/pull/36177/files/41e4c13..174dbb0')
  })

  it('refuse other paths, and drop commits beside a part that has none', () => {
    for (const path of ['/nuxt/nuxt', '/nuxt/nuxt/pull/0', '/nuxt/nuxt/pull/1/talk', '/nuxt/nuxt/issues/1'])
      expect(pullAt(path)).toBeNull()
    expect(pullAt(`/nuxt/nuxt/pull/1/checks/${sha}`)?.run).toBeNull()
  })

  it('write back what they read', () => {
    for (const path of [
      '/nuxt/nuxt/pull/36177',
      '/nuxt/nuxt/pull/36177/files',
      '/nuxt/nuxt/pull/36177/stack',
      `/nuxt/nuxt/pull/36177/commits/${sha}`,
      '/nuxt/nuxt/pull/36177/files/41e4c13..174dbb0',
    ])
      expect(pullPath(pullAt(path)!)).toBe(path)
  })

  it('leave the commits out beside a part that doesn’t name them', () => {
    expect(pullPath({ ref, part: 'conversation', run: { before: null, last: sha } })).toBe('/nuxt/nuxt/pull/36177')
  })
})

describe('files on GitHub', () => {
  it('keeps every part of a path a name, whatever it holds', () => {
    const url = new URL(blobUrl('acme/web', 'abc', 'src/a#b.ts'))
    expect(url.hash).toBe('')
    expect(decodeURIComponent(url.pathname)).toBe('/acme/web/blob/abc/src/a#b.ts')
    expect(new URL(blobUrl('acme/web', 'abc', 'docs/why?.md')).search).toBe('')
    expect(blobUrl('acme/web', 'abc', 'docs/100%25 done.md')).toBe(
      'https://github.com/acme/web/blob/abc/docs/100%2525%20done.md',
    )
    expect(blobUrl('acme/web', 'abc', 'src/app.ts')).toBe('https://github.com/acme/web/blob/abc/src/app.ts')
  })

  it('shows a removed file where it still is, before the change', () => {
    const file = { path: 'old.ts', oldPath: null, at: 'head', base: 'base' }
    expect(changedFileUrl('acme/web', { ...file, status: 'removed' })).toBe(
      'https://github.com/acme/web/blob/base/old.ts',
    )
    expect(changedFileUrl('acme/web', { ...file, status: 'modified' })).toBe(
      'https://github.com/acme/web/blob/head/old.ts',
    )
    expect(changedFileUrl('acme/web', { ...file, path: 'new.ts', oldPath: 'old.ts', status: 'renamed' })).toBe(
      'https://github.com/acme/web/blob/head/new.ts',
    )
  })
})

describe('compare pages', () => {
  it('name their part and their commits after the path, as a pull request’s path does, the files by default', () => {
    const one = { before: null, last: 'abc1234' }
    const run = { before: 'abc1234', last: 'def5678' }
    expect(compareQuery({ part: 'commits', run: one })).toBe('part=commits&commits=abc1234')
    expect(compareQuery({ part: 'files', run: run })).toBe('commits=abc1234..def5678')
    expect(compareQuery({ part: 'files', run: null })).toBe('')
    // Beside a part that doesn't name them, the commits stay out.
    expect(compareQuery({ part: 'checks', run: run })).toBe('part=checks')
    for (const [part, shown] of [
      ['commits', one],
      ['files', run],
      ['files', null],
      ['areas', null],
    ] as const)
      expect(compareAtOf(`?w=ws1&${compareQuery({ part, run: shown })}`)).toEqual({ part, run: shown })
  })

  it('read a part they don’t know as the files, and commits not named right as all the changes', () => {
    expect(compareAtOf('?part=wiki&commits=abc1234')).toEqual({
      part: 'files',
      run: { before: null, last: 'abc1234' },
    })
    expect(compareAtOf('?part=commits&commits=main')).toEqual({ part: 'commits', run: null })
    expect(compareAtOf('?part=checks&commits=abc1234')).toEqual({ part: 'checks', run: null })
  })

  it('read GitHub’s addresses: the base, then the head, which can have slashes and be a fork’s', () => {
    expect(compareAt('/nuxt/nuxt/compare')).toEqual({ repo: 'nuxt/nuxt', base: null, head: null })
    expect(compareAt('/nuxt/nuxt/compare/feat/router')).toEqual({
      repo: 'nuxt/nuxt',
      base: null,
      head: 'feat/router',
    })
    expect(compareAt('/nuxt/nuxt/compare/main...feat/router/')).toEqual({
      repo: 'nuxt/nuxt',
      base: 'main',
      head: 'feat/router',
    })
    expect(compareAt('/nuxt/nuxt/compare/main...onmax:docs/glossary')?.head).toBe('onmax:docs/glossary')
    expect(compareAt('/acme/web/compare/main...fix%23hash%20me')?.head).toBe('fix#hash me')
  })

  it('refuse two-dot comparisons, empty names, and names an address can’t hold', () => {
    for (const path of [
      '/a/b/compare/main..feat',
      '/a/b/compare/...feat',
      '/a/b/compare/main...',
      '/a/b/compare/%E0%A4',
    ])
      expect(compareAt(path)).toBeNull()
  })

  it('write back what they read, escaping only what an address can’t hold', () => {
    for (const path of [
      '/nuxt/nuxt/compare',
      '/nuxt/nuxt/compare/feat/router',
      '/nuxt/nuxt/compare/main...onmax:docs/glossary',
    ])
      expect(comparePath(compareAt(path)!)).toBe(path)
    expect(comparePath({ repo: 'acme/web', base: 'main', head: 'fix#hash me' })).toBe(
      '/acme/web/compare/main...fix%23hash%20me',
    )
    // A base alone isn't GitHub's to write: the head comes first.
    expect(comparePath({ repo: 'acme/web', base: 'main', head: null })).toBe('/acme/web/compare')
  })

  it('come from a pasted link, GitHub’s or Zimam’s, and from no other site', () => {
    const named = { repo: 'nuxt/nuxt', base: 'main', head: 'feat/router' }
    expect(parseLink(' https://github.com/nuxt/nuxt/compare/main...feat/router?expand=1 ')).toEqual({
      page: 'compare',
      compare: named,
      part: 'files',
      run: null,
    })
    expect(parseLink(`${location.origin}/nuxt/nuxt/compare/main...feat/router?w=ws1&part=commits`)).toEqual({
      page: 'compare',
      compare: named,
      part: 'commits',
      run: null,
    })
    expect(parseLink('https://gitlab.com/nuxt/nuxt/compare/main...feat/router')).toBeNull()
    expect(parseLink('main...feat')).toBeNull()
  })

  it('link to GitHub’s compare page, and its form for a new pull request', () => {
    const ref = { repo: 'nuxt/nuxt', base: 'main', head: 'onmax:docs/glossary' }
    expect(compareUrl(ref)).toBe('https://github.com/nuxt/nuxt/compare/main...onmax:docs/glossary')
    expect(newPullUrl(ref)).toBe('https://github.com/nuxt/nuxt/compare/main...onmax:docs/glossary?expand=1')
  })

  it('name a head with the repository’s own owner as its own branch', () => {
    expect(compareAt('/nuxt/nuxt/compare/main...NUXT:feat')?.head).toBe('feat')
    expect(parseLink('https://github.com/nuxt/nuxt/compare/main...nuxt:feat')).toMatchObject({
      compare: { head: 'feat' },
    })
  })

  it('tell comparisons apart by their branches’ case, not their names’ or owners’', () => {
    const key = compareKey({ repo: 'Nuxt/Nuxt', base: 'main', head: 'Feat' })
    expect(compareKey({ repo: 'nuxt/nuxt', base: 'main', head: 'Feat' })).toBe(key)
    expect(compareKey({ repo: 'nuxt/nuxt', base: 'main', head: 'feat' })).not.toBe(key)
    expect(compareKey({ repo: 'nuxt/nuxt', base: 'main', head: 'OnMax:Feat' })).toBe(
      'nuxt/nuxt/compare/main...onmax:Feat',
    )
    expect(splitHead('nuxt/nuxt', 'onmax:docs/glossary')).toEqual({ owner: 'onmax', branch: 'docs/glossary' })
  })
})

describe('issues', () => {
  it('open beside the list at the list’s address of one, and GitHub’s', () => {
    const issue = { repo: 'nuxt/nuxt', number: 123 }
    for (const [path, search] of [
      ['/', '?issue=nuxt%2Fnuxt%23123'],
      ['/nuxt/nuxt/issues/123', ''],
      ['/nuxt/nuxt/issues/123/', ''],
    ])
      expect(routeAt(path, search)).toEqual({ page: 'issue', issue })
    expect(routeAt('/', '?issue=nuxt%2Fnuxt')).toEqual({ page: 'items' })
    for (const path of ['/nuxt/nuxt/issues', '/nuxt/nuxt/issues/0', '/nuxt/nuxt/issues/1/timeline'])
      expect(routeAt(path, '')).toBeNull()
  })
})

describe('links', () => {
  it('lead to the page of Zimam’s GitHub’s link names: a pull request’s, at its part and commits, or an issue', () => {
    expect(parseLink('https://github.com/nuxt/nuxt/pull/36177/changes/41e4c13?w=1#diff-1')).toEqual({
      page: 'pull',
      ref: { repo: 'nuxt/nuxt', number: 36177 },
      part: 'files',
      run: { before: null, last: '41e4c13' },
    })
    expect(parseLink('https://www.github.com/nuxt/nuxt/issues/12#issuecomment-1')).toEqual({
      page: 'issue',
      issue: { repo: 'nuxt/nuxt', number: 12 },
    })
    expect(parseLink(`${location.origin}/nuxt/nuxt/pull/1/checks?w=ws1`)).toEqual({
      page: 'pull',
      ref: { repo: 'nuxt/nuxt', number: 1 },
      part: 'checks',
      run: null,
    })
    expect(parseLink('https://zimam.codes/nuxt/nuxt/pull/1')).toMatchObject({ page: 'pull', part: 'conversation' })
    expect(parseLink(`${location.origin}/?w=ws1&issue=nuxt%2Fnuxt%2312`)).toEqual({
      page: 'issue',
      issue: { repo: 'nuxt/nuxt', number: 12 },
    })
  })

  it('lead nowhere in Zimam to a page it doesn’t have, or another site’s', () => {
    for (const link of [
      'https://github.com/nuxt/nuxt',
      'https://github.com/nuxt/nuxt/commit/41e4c13',
      'https://github.com/nuxt/nuxt/blob/main/README.md',
      'https://gitlab.com/nuxt/nuxt/pull/1',
      'https://github.com.evil.example/nuxt/nuxt/pull/1',
      'nuxt/nuxt#1',
      `${location.origin}/repos`,
      `${location.origin}/?kind=pr`,
    ])
      expect(parseLink(link)).toBeNull()
  })
})

describe('addresses on Zimam’s host', () => {
  it('are Zimam’s: the list, the repositories, and the pages GitHub’s addresses name', () => {
    expect(routeAt('/', '?kind=pr')).toEqual({ page: 'items' })
    expect(routeAt('/repos', '')).toEqual({ page: 'repos' })
    expect(routeAt('/repos/', '')).toEqual({ page: 'repos' })
    for (const path of [
      '/nuxt/nuxt/pull/1',
      '/nuxt/nuxt/pull/1/changes',
      '/nuxt/nuxt/compare',
      '/nuxt/nuxt/compare/main...feat',
    ]) {
      expect(routeAt(path, '')).not.toBeNull()
      expect(gitHubAt({ pathname: path, search: '', hash: '' })).toBeNull()
    }
  })

  it('are GitHub’s otherwise, and go there whole', () => {
    for (const path of ['/nuxt', '/nuxt/nuxt', '/nuxt/nuxt/commit/41e4c13', '/nuxt/nuxt/compare/a..b', '/settings'])
      expect(routeAt(path, '')).toBeNull()
    expect(gitHubAt({ pathname: '/nuxt/nuxt/commit/41e4c13', search: '?diff=split', hash: '#top' })).toBe(
      'https://github.com/nuxt/nuxt/commit/41e4c13?diff=split#top',
    )
  })
})
