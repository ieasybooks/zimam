import { ar as uiAr, en as uiEn } from '@nuxt/ui/locale'
import { computed, watchEffect } from 'vue'
import { createI18n } from 'vue-i18n'

import ar from '@/locales/ar.json'
import en from '@/locales/en.json'
import { settings } from '@/stores/settings'
import { LOCALES, type Locale } from '@/types'

type MessageSchema = typeof en

declare module 'vue-i18n' {
  export interface DefineLocaleMessage extends MessageSchema {}
}

const ARABIC_FORMS: Record<Intl.LDMLPluralRule, number> = { zero: 0, one: 1, two: 2, few: 3, many: 4, other: 5 }
const arabicRules = new Intl.PluralRules('ar')

// Arabic counts have six forms: «لا نتائج، نتيجة واحدة، نتيجتان، 3 نتائج، 11 نتيجة، 100 نتيجة».
function arabicPlural(count: number, forms: number): number {
  if (forms < 6) return Math.min(count, forms - 1)
  return ARABIC_FORMS[arabicRules.select(count)]
}

export const i18n = createI18n<[MessageSchema], Locale, false>({
  legacy: false,
  locale: settings.locale,
  fallbackLocale: 'en',
  messages: { ar, en },
  pluralRules: { ar: arabicPlural },
})

const LANGUAGES: Record<Locale, { name: string; dir: 'rtl' | 'ltr'; intl: string; ui: typeof uiEn; comma: string }> = {
  // Arabic text with Western digits, as agreed: `-u-nu-latn` keeps Intl from switching to Arabic-Indic digits.
  ar: { name: 'العربية', dir: 'rtl', intl: 'ar-u-nu-latn', ui: uiAr, comma: '، ' },
  en: { name: 'English', dir: 'ltr', intl: 'en', ui: uiEn, comma: ', ' },
}

const language = computed(() => LANGUAGES[settings.locale])
export const languageName = (locale: Locale) => LANGUAGES[locale].name
export const otherLocale = computed(() => LOCALES.find((locale) => locale !== settings.locale) ?? settings.locale)
/** Whether the page reads from right to left. */
export const rtl = computed(() => language.value.dir === 'rtl')
// Nuxt UI places panels by physical side, so the reading start and end swap with the language.
export const sides = computed(() =>
  rtl.value ? ({ start: 'right', end: 'left' } as const) : ({ start: 'left', end: 'right' } as const),
)
export const uiLocale = computed(() => language.value.ui)

watchEffect(() => {
  i18n.global.locale.value = settings.locale
  document.documentElement.lang = settings.locale
  document.documentElement.dir = language.value.dir
  document.title = i18n.global.t('app.name')
})

const numbers = computed(() => new Intl.NumberFormat(language.value.intl))
const relative = computed(() => new Intl.RelativeTimeFormat(language.value.intl, { numeric: 'auto' }))
const dates = computed(() => new Intl.DateTimeFormat(language.value.intl, { dateStyle: 'long', timeStyle: 'short' }))
const clock = computed(() => new Intl.DateTimeFormat(language.value.intl, { timeStyle: 'short' }))
const months = computed(() => new Intl.DateTimeFormat(language.value.intl, { month: 'long', year: 'numeric' }))
const compact = computed(() => new Intl.NumberFormat(language.value.intl, { notation: 'compact' }))
const percents = computed(
  () => new Intl.NumberFormat(language.value.intl, { style: 'percent', maximumFractionDigits: 0 }),
)

export const formatNumber = (value: number) => numbers.value.format(value)
const tenths = computed(() => new Intl.NumberFormat(language.value.intl, { maximumFractionDigits: 1 }))
/** A file's size, in the unit that keeps it short, of 1,024 of the one before as GitHub counts: «3.2 KB». */
export function formatBytes(bytes: number): string {
  const { t } = i18n.global
  if (bytes < 1024) return t('bytes.b', { n: numbers.value.format(bytes) })
  if (bytes < 1024 * 1024) return t('bytes.kb', { n: tenths.value.format(bytes / 1024) })
  return t('bytes.mb', { n: tenths.value.format(bytes / 1024 / 1024) })
}
export const fullDate = (time: string | number) => dates.value.format(new Date(time))
export const clockTime = (time: number) => clock.value.format(new Date(time))
/** A month and its year: «March 2014». */
export const monthYear = (time: string | number) => months.value.format(new Date(time))
/** A number rounded to a short form: «1.2K». */
export const compactNumber = (value: number) => compact.value.format(value)
export const formatList = (values: string[]) => values.join(language.value.comma)
/** A share of a whole, as a whole percent: «24%». A share too small to round to one still shows as «<1%». */
export const formatShare = (part: number, whole: number) =>
  part > 0 && part < whole / 200 ? `<${percents.value.format(0.01)}` : percents.value.format(whole ? part / whole : 0)
/**
 * An issue's, a pull request's or a stack's number in a sentence, `#12`, as GitHub writes it. It's kept whole in either
 * direction: in an Arabic sentence, the sign would otherwise end up after the figures.
 */
export const formatHash = (number: number) => `\u2066#${number}\u2069`
/** A path or a pattern in a sentence, kept left to right in Arabic's right to left. */
export const formatPath = (path: string) => `\u2066${path}\u2069`

const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ['year', 365 * 86_400],
  ['month', 30 * 86_400],
  ['week', 7 * 86_400],
  ['day', 86_400],
  ['hour', 3600],
  ['minute', 60],
]

export function relativeTime(time: number, now: number): string {
  const seconds = Math.round((time - now) / 1000)
  for (const [unit, size] of UNITS) {
    if (Math.abs(seconds) >= size) return relative.value.format(Math.trunc(seconds / size), unit)
  }
  return relative.value.format(0, 'second')
}
