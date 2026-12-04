// The reader's own rules for files: which of them decides for a file, and the patterns a rule made from a file takes.
// Of the rules of a kind that cover a file, the narrowest decides, as a rule for a folder is about that folder; then one
// for its repository over one for every repository; then the latest.
import type { Rule, RuleKind, RuleOf } from '@/types'

import { patternTest } from './patterns'
import { sameRepo } from './refs'

/** A rule's pattern as the reader reads it: without the backslashes that keep its signs as they are. */
export const patternName = (pattern: string) => pattern.replace(/\\(.)/g, '$1')

/** Which paths a pattern covers, as the reader matches them. */
export function covers(pattern: string): (path: string) => boolean {
  const test = patternTest(pattern)
  return (path) => !!test?.test(path)
}

/**
 * How narrow a pattern is: by the folders it names before any sign that matches more, deeper narrower, and a file
 * alone narrower than its folder. A pattern that matches at any depth is the broadest.
 */
export function narrowness(pattern: string) {
  const glob = pattern.trim()
  if (!glob.slice(0, -1).includes('/')) return 0
  const parts = glob.replace(/^\//, '').split('/')
  const folder = parts.at(-1) === '' || parts.at(-1) === '**'
  if (folder) parts.pop()
  const wild = parts.findIndex((part) => /(^|[^\\])[*?[{]/.test(part))
  return wild < 0 ? 2 * parts.length + (folder ? 0 : 1) : 2 * wild
}

/** The rules that hold in a repository, as what decides for a file: the rule of a kind that covers it, if any. */
export function rulesIn(rules: readonly Rule[], repo: string) {
  const held = rules
    .flatMap((rule, index) => {
      const test = rule.repo === null || sameRepo(rule.repo, repo) ? patternTest(rule.pattern) : null
      return test ? [{ rule, test, index }] : []
    })
    .toSorted(
      (a, b) =>
        narrowness(b.rule.pattern) - narrowness(a.rule.pattern) ||
        Number(b.rule.repo !== null) - Number(a.rule.repo !== null) ||
        b.index - a.index,
    )
  return <Kind extends RuleKind>(kind: Kind, path: string) =>
    (held.find(({ rule, test }) => rule.kind === kind && test.test(path))?.rule as RuleOf<Kind> | undefined) ?? null
}

/** What a rule is for, which one rule at most says: its kind, its files and where. Repositories' names in any case. */
export const ruleKey = (rule: Pick<Rule, 'kind' | 'pattern' | 'repo'>) =>
  `${rule.kind} ${rule.repo?.toLowerCase() ?? ''} ${rule.pattern}`

/**
 * The rules with one put in place of the rule for the same files, where that one stands, as the latest decides between
 * rules as narrow; or else `at` a place, last by default.
 */
export function withRule(rules: readonly Rule[], rule: Rule, at = rules.length) {
  const was = rules.findIndex((other) => ruleKey(other) === ruleKey(rule))
  return was < 0 ? rules.toSpliced(Math.min(at, rules.length), 0, rule) : rules.with(was, rule)
}

// --- The files a rule made from a file is for ---------------------------------------------------------------------

export const SCOPES = ['file', 'folder', 'type'] as const
export type Scope = (typeof SCOPES)[number]

// Signs a pattern reads, as Next's `[slug]`, and a `#` that would make it a comment, are kept as they are.
const plain = (text: string) => text.replace(/[[\]*?{}\\]|^#/g, '\\$&')

/**
 * The patterns of the rules a file can make: for it alone, for the folder it's in with what's under it, and for its
 * type, by its extension or, without one, its name, as a Dockerfile's. A file at the root has no folder of its own, and
 * the slash before it keeps it to the root.
 */
export function scopesOf(path: string): { scope: Scope; pattern: string }[] {
  const at = path.lastIndexOf('/')
  const name = path.slice(at + 1)
  const dot = name.lastIndexOf('.')
  const type = dot > 0 ? `*${plain(name.slice(dot))}` : plain(name)
  if (at < 0)
    return [
      { scope: 'file', pattern: `/${plain(path)}` },
      { scope: 'type', pattern: type },
    ]
  return [
    { scope: 'file', pattern: plain(path) },
    { scope: 'folder', pattern: `${plain(path.slice(0, at))}/**` },
    { scope: 'type', pattern: type },
  ]
}

/**
 * The files a pattern names, to say in a sentence: a type's, by its extension; a folder's; one file, by its name; files
 * by a name, anywhere; or else the pattern as it's written.
 */
export function filesOf(pattern: string): { as: 'type' | 'folder' | 'file' | 'named' | 'pattern'; name: string } {
  const name = patternName(pattern)
  // What's left of a pattern's signs once those its backslashes keep are taken out.
  const signs = pattern.replace(/\\./g, 'x')
  if (/^\*\.[^/*?[\]{}]+$/.test(signs)) return { as: 'type', name: name.slice(1) }
  if (/^[^*?[\]{}]+\/\*\*$/.test(signs)) return { as: 'folder', name: name.slice(0, -2) }
  if (/[*?[\]{}]/.test(signs) || signs.endsWith('/')) return { as: 'pattern', name }
  // With a slash, it's the file at that path; without one, a file's name anywhere.
  return signs.includes('/') ? { as: 'file', name: name.slice(name.lastIndexOf('/') + 1) } : { as: 'named', name }
}

/** A pattern as the reader writes one: a bare extension, as `.vue`, is every file of that type. */
export function patternOf(text: string) {
  const written = text.trim()
  return /^\.[\w-]+$/.test(written) ? `*${written}` : written
}
