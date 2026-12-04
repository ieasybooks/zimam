import { beforeEach, describe, expect, it, vi } from 'vitest'

import { changeRule, dropRule, generatedIn, linesOf, putRule } from '@/stores/rules'
import { settings } from '@/stores/settings'

// jsdom has no media queries.
vi.hoisted(() => {
  globalThis.matchMedia = () => ({ matches: true, addEventListener: () => {} }) as unknown as MediaQueryList
})

const said = () => settings.rules.map((rule) => [rule.pattern, rule.repo, rule.value])

beforeEach(() => {
  settings.rules = []
  settings.longLines = 'scroll'
})

describe('a file’s long lines', () => {
  it('wrap or scroll by the reader’s rule for them, or else by Settings’ Long lines', () => {
    putRule({ kind: 'lines', pattern: '*.md', repo: null, value: 'wrap' })
    putRule({ kind: 'lines', pattern: 'docs/changelog.md', repo: 'acme/web', value: 'scroll' })
    expect(linesOf('acme/web', 'docs/guide.md')).toMatchObject({ value: 'wrap', rule: { pattern: '*.md' } })
    expect(linesOf('acme/web', 'docs/changelog.md').value).toBe('scroll')
    expect(linesOf('acme/api', 'docs/changelog.md').value).toBe('wrap')
    expect(linesOf('acme/web', 'src/a.ts')).toEqual({ value: 'scroll', rule: null, ruled: null })
    // A rule marks the file only where it makes its lines read otherwise than Settings' Long lines.
    expect(linesOf('acme/web', 'docs/guide.md').ruled).toBe('wrap')
    expect(linesOf('acme/web', 'docs/changelog.md').ruled).toBeNull()
    settings.longLines = 'wrap'
    expect(linesOf('acme/web', 'src/a.ts').value).toBe('wrap')
    expect(linesOf('acme/web', 'docs/guide.md').ruled).toBeNull()
    expect(linesOf('acme/web', 'docs/changelog.md').ruled).toBe('scroll')
  })
})

describe('which files are generated', () => {
  it('goes by the reader’s rules first, in their repository', () => {
    putRule({ kind: 'generated', pattern: 'yarn.lock', repo: 'acme/web', value: false })
    expect(generatedIn('Acme/Web', null)('yarn.lock')).toMatchObject({ generated: false, by: 'rule' })
    expect(generatedIn('acme/api', null)('yarn.lock')).toEqual({ generated: true, by: 'github' })
  })
})

describe('putting a rule in', () => {
  it('keeps the place and id of the rule for the same files, whatever the case of its repository', () => {
    putRule({ kind: 'lines', pattern: '*.md', repo: 'acme/web', value: 'wrap' })
    putRule({ kind: 'area', pattern: 'docs/**', repo: null, value: 'docs' })
    const id = settings.rules[0].id
    putRule({ kind: 'lines', pattern: '*.md', repo: 'Acme/Web', value: 'scroll' })
    expect(settings.rules.map((rule) => [rule.id === id, rule.value])).toEqual([
      [true, 'scroll'],
      [false, 'docs'],
    ])
  })

  it('takes back a removal with the rule as it was, in its place', () => {
    putRule({ kind: 'lines', pattern: '*.md', repo: null, value: 'wrap' })
    putRule({ kind: 'lines', pattern: '*.txt', repo: null, value: 'wrap' })
    const [first] = settings.rules
    const undo = dropRule(first)
    expect(said()).toEqual([['*.txt', null, 'wrap']])
    undo()
    expect(settings.rules[0]).toEqual(first)
    expect(said()).toEqual([
      ['*.md', null, 'wrap'],
      ['*.txt', null, 'wrap'],
    ])
  })
})

describe('changing a rule in Settings', () => {
  it('changes it in place, what it does or where', () => {
    putRule({ kind: 'lines', pattern: '*.md', repo: null, value: 'wrap' })
    putRule({ kind: 'area', pattern: 'docs/**', repo: null, value: 'docs' })
    const [first] = settings.rules
    expect(changeRule(first, { kind: 'generated', value: true }).replaced).toBeNull()
    expect(settings.rules[0]).toMatchObject({ id: first.id, pattern: '*.md', kind: 'generated', value: true })
    changeRule(settings.rules[0], { repo: 'acme/web' })
    expect(settings.rules[0]).toMatchObject({ id: first.id, repo: 'acme/web' })
  })

  it('replaces another rule it now says the same of, which its Undo brings back', () => {
    putRule({ kind: 'lines', pattern: '*.md', repo: null, value: 'wrap' })
    putRule({ kind: 'lines', pattern: '*.md', repo: 'acme/web', value: 'scroll' })
    const before = settings.rules.map((rule) => ({ ...rule }))
    const { replaced, undo } = changeRule(settings.rules[1], { repo: null })
    expect(replaced).toMatchObject({ pattern: '*.md', repo: null, value: 'wrap' })
    expect(said()).toEqual([['*.md', null, 'scroll']])
    undo()
    expect(settings.rules).toEqual(before)
  })
})
