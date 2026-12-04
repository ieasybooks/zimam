import { describe, expect, it } from 'vitest'

import { covers, filesOf, narrowness, patternOf, ruleKey, rulesIn, scopesOf, withRule } from '@/lib/rules'
import type { Rule } from '@/types'

let ids = 0
const area = (
  pattern: string,
  value: 'frontend' | 'backend' | 'code' | 'tests' | 'docs' | 'config',
  repo: string | null = 'acme/web',
): Rule => ({
  id: String(ids++),
  pattern,
  repo,
  kind: 'area',
  value,
})
const decide = (rules: Rule[], path: string) => rulesIn(rules, 'acme/web')('area', path)?.value

describe('the rule that decides for a file', () => {
  it('is the narrowest that covers it, written by hand too', () => {
    // As narrow: the last decides, with or without a leading slash.
    expect(decide([area('/src/**', 'frontend'), area('src/**', 'backend')], 'src/x.ts')).toBe('backend')
    // A pattern's folders count up to a sign that matches more, and one that matches at any depth is the broadest.
    expect(decide([area('src/lib/**', 'tests'), area('src/**/*.ts', 'code')], 'src/lib/a.ts')).toBe('tests')
    expect(decide([area('src/**', 'tests'), area('**/*.ts', 'code')], 'src/a.ts')).toBe('tests')
    expect(decide([area('/README.md', 'config'), area('**', 'code')], 'README.md')).toBe('config')
    expect(decide([area('docs/**', 'docs'), area('src/', 'code')], 'docs/src/x.ts')).toBe('docs')
    expect(narrowness('app/blog/\\[slug\\]/**')).toBe(narrowness('app/blog/slug/**'))
  })

  it('is one for its repository over one as narrow for every repository, whichever came last', () => {
    expect(decide([area('src/**', 'frontend'), area('src/**', 'backend', null)], 'src/x.ts')).toBe('frontend')
    expect(decide([area('src/**', 'backend', null), area('src/**', 'frontend', 'Acme/Web')], 'src/x.ts')).toBe(
      'frontend',
    )
    // A narrower one for every repository still decides.
    expect(decide([area('src/**', 'frontend'), area('src/lib/**', 'backend', null)], 'src/lib/x.ts')).toBe('backend')
    // One for another repository doesn't hold here.
    expect(decide([area('src/**', 'frontend', 'acme/api')], 'src/x.ts')).toBeUndefined()
  })

  it('is of the kind asked: a rule of another kind for the file says nothing of it', () => {
    const rules: Rule[] = [
      { id: 'a', pattern: '*.md', repo: null, kind: 'lines', value: 'wrap' },
      { id: 'b', pattern: 'docs/**', repo: null, kind: 'generated', value: false },
    ]
    const ruled = rulesIn(rules, 'acme/web')
    expect(ruled('lines', 'docs/a.md')?.value).toBe('wrap')
    expect(ruled('generated', 'docs/a.md')?.value).toBe(false)
    expect(ruled('area', 'docs/a.md')).toBeNull()
    expect(ruled('lines', 'docs/a.ts')).toBeNull()
  })

  it('skips a pattern no test can be made of', () => {
    expect(decide([area('src/**', 'code'), area('[z-a]', 'tests')], 'src/z')).toBe('code')
  })
})

describe('the rules a file can make', () => {
  it('are for it alone, its folder and what’s under it, and its type', () => {
    expect(scopesOf('apps/web/pages/api/me.ts')).toEqual([
      { scope: 'file', pattern: 'apps/web/pages/api/me.ts' },
      { scope: 'folder', pattern: 'apps/web/pages/api/**' },
      { scope: 'type', pattern: '*.ts' },
    ])
    expect(covers('apps/web/pages/api/**')('apps/web/pages/api/auth/me.ts')).toBe(true)
    expect(covers('apps/web/pages/api/**')('apps/web/pages/apis/me.ts')).toBe(false)
  })

  it('keep a file at the root to the root, with no folder of its own', () => {
    expect(scopesOf('README.MD')).toEqual([
      { scope: 'file', pattern: '/README.MD' },
      { scope: 'type', pattern: '*.MD' },
    ])
    expect(covers('/README.md')('README.md')).toBe(true)
    expect(covers('/README.md')('docs/README.md')).toBe(false)
  })

  it('name a file without an extension by its name, wherever it is', () => {
    expect(scopesOf('docker/Dockerfile').at(-1)).toEqual({ scope: 'type', pattern: 'Dockerfile' })
    expect(covers('Dockerfile')('Dockerfile')).toBe(true)
    expect(covers('Dockerfile')('api/Dockerfile')).toBe(true)
    expect(scopesOf('.env').at(-1)).toEqual({ scope: 'type', pattern: '.env' })
  })

  it('keep the signs in a path, as a route’s `[slug]`, as they are', () => {
    for (const path of [
      'app/blog/[slug]/page.tsx',
      'src/routes/[...all]/+page.svelte',
      '#notes/a.md',
      'a/b*c/d.ts',
      'README.MD',
      'assets/IMG_1.JPG',
    ])
      for (const { pattern } of scopesOf(path)) expect(covers(pattern)(path)).toBe(true)
    const [file, folder] = scopesOf('app/blog/[slug]/page.tsx')
    expect(covers(file.pattern)('app/blog/s/page.tsx')).toBe(false)
    expect(covers(folder.pattern)('app/blog/s/page.tsx')).toBe(false)
  })
})

describe('the files a pattern names', () => {
  it('reads as a type’s, a folder’s, one file, files by a name, or else the pattern', () => {
    expect(filesOf('*.vue')).toEqual({ as: 'type', name: '.vue' })
    expect(filesOf('src/components/**')).toEqual({ as: 'folder', name: 'src/components/' })
    expect(filesOf('app/blog/\\[slug\\]/**')).toEqual({ as: 'folder', name: 'app/blog/[slug]/' })
    // One file goes by its name, as the card it's made from shows its path.
    expect(filesOf('src/a.ts')).toEqual({ as: 'file', name: 'a.ts' })
    expect(filesOf('/bun.lock')).toEqual({ as: 'file', name: 'bun.lock' })
    expect(filesOf('Dockerfile')).toEqual({ as: 'named', name: 'Dockerfile' })
    expect(filesOf('src/**/*.ts')).toEqual({ as: 'pattern', name: 'src/**/*.ts' })
    expect(filesOf('docs/')).toEqual({ as: 'pattern', name: 'docs/' })
  })

  it('takes a bare extension the reader writes as every file of that type', () => {
    expect(patternOf(' .MD ')).toBe('*.MD')
    expect(covers(patternOf('.PNG'))('logo.PNG')).toBe(true)
    expect(patternOf('docs/**')).toBe('docs/**')
    expect(patternOf('.github/')).toBe('.github/')
  })
})

// A rule for long lines.
const lines = (id: string, pattern: string, repo: string | null, value: 'wrap' | 'scroll'): Rule => ({
  id,
  pattern,
  repo,
  kind: 'lines',
  value,
})

describe('a rule put among the others', () => {
  it('takes the place of the rule for the same files and where, whatever the case of its repository', () => {
    const rules = [lines('a', '*.md', 'acme/web', 'wrap'), lines('b', 'docs/**', null, 'wrap')]
    expect(withRule(rules, lines('c', '*.md', 'Acme/Web', 'scroll')).map((rule) => rule.id)).toEqual(['c', 'b'])
    expect(ruleKey(rules[0])).toBe(ruleKey({ ...rules[0], repo: 'ACME/web' }))
  })

  it('goes last, or where it’s put back, among rules for other files or other places', () => {
    const rules = [lines('a', '*.md', 'acme/web', 'wrap'), lines('b', 'docs/**', null, 'wrap')]
    expect(withRule(rules, lines('c', '*.md', null, 'scroll')).map((rule) => rule.id)).toEqual(['a', 'b', 'c'])
    expect(withRule(rules, lines('c', '*.md', null, 'scroll'), 0).map((rule) => rule.id)).toEqual(['c', 'a', 'b'])
    // Of another kind, it's for other files.
    const docs: Rule = { id: 'd', pattern: '*.md', repo: 'acme/web', kind: 'area', value: 'docs' }
    expect(withRule(rules, docs).map((rule) => rule.id)).toEqual(['a', 'b', 'd'])
  })
})
