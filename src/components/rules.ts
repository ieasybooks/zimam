// What the page says of the reader's rules, on a file's card and in Settings alike.
import { areaName } from '@/components/pull/looks'
import { filesOf } from '@/lib/rules'
import { formatPath, i18n } from '@/locale'
import type { Does, Rule } from '@/types'

const { t } = i18n.global

/**
 * The files a pattern is for: in the middle of a sentence, as "all .vue files" or "the files in docs/"; or as a choice
 * of them, as "All .vue files", "Files in docs/" or "Just FileDiff.vue". A pattern of another shape says itself.
 */
export function filesName(pattern: string, as: 'files' | 'choice' = 'files') {
  const files = filesOf(pattern)
  const name = formatPath(files.name)
  if (files.as === 'pattern' || (files.as === 'file' && as === 'files')) return name
  return t(`rules.${as}.${files.as}`, { name })
}

/** The reader's rule, as what decides for a file: "Your rule for all .vue files, in every repository". */
export const yoursName = (rule: Rule) =>
  t('rules.yours', { files: filesName(rule.pattern), where: whereName(rule.repo) })

/** Where a rule holds, in a sentence: "in acme/web", "in every repository". */
export const whereName = (repo: string | null) =>
  repo ? t('rules.in', { repo: formatPath(repo) }) : t('rules.everywhere')

// How the strings name a rule's value: an area's own name, and `yes` or `no` for being generated.
const valueKey = (rule: Does) => (rule.kind === 'generated' ? (rule.value ? 'yes' : 'no') : rule.value)

/** What a rule does, under its kind: an area's name, "Generated", "Wrap". */
export const valueName = (rule: Does) =>
  rule.kind === 'area' ? areaName(rule.value) : t(`rules.values.${valueKey(rule)}`)

/** What a rule does, alone: an area's name, "Generated", "Wrap long lines". */
export const doesName = (rule: Does) => (rule.kind === 'lines' ? t(`rules.does.${rule.value}`) : valueName(rule))

const ICONS = {
  yes: 'i-octicon-cpu-16',
  no: 'i-octicon-code-16',
  wrap: 'i-octicon-wrap-16',
  scroll: 'i-octicon-unwrap-16',
}

/** The icon of what a rule does, but an area's, which shows its swatch. */
export const iconOf = (rule: Exclude<Does, { kind: 'area' }>) => ICONS[valueKey(rule) as keyof typeof ICONS]

/** A rule in a sentence, as a toast says it: "Wrap long lines in all .vue files". */
export const ruleSentence = (rule: Does & { pattern: string }) =>
  rule.kind === 'area'
    ? t('rules.say.area', { files: filesName(rule.pattern), area: areaName(rule.value) })
    : t(`rules.say.${valueKey(rule)}`, { files: filesName(rule.pattern) })
