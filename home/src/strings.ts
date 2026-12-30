// The words the page's scripts draw. The Arabic is the app's own (src/locales/ar.json), so the demo reads like Zimam.
const en = {
  title: 'Everything open',
  issues: 'Issues',
  prs: 'Pull requests',
  active: 'Active',
  archived: 'Archived',
  owner: 'Account',
  repo: 'Repository',
  label: 'Label',
  author: 'Author',
  review: 'Review',
  checks: 'Checks',
  find: 'Find',
  by: (login: string) => `by ${login}`,
  updated: (time: string) => `updated ${time}`,
  more: (n: string) => `${n} more`,
  open: (n: string) => `${n} open`,
  nothing: 'Nothing matches',
  clear: 'Clear filters',
  approved: 'Approved',
  changes: 'Changes requested',
  required: 'Review required',
  draft: 'Draft',
  passing: 'Passing',
  failing: 'Failing',
  running: 'Running',
  conflicts: 'Conflicts',
  justNow: 'just now',
  issue: 'Open issue',
  pr: 'Open pull request',
  draftPr: 'Draft pull request',
  comments: (n: number) => (n === 1 ? '1 comment' : `${n} comments`),
}

type Strings = typeof en

const ar: Strings = {
  title: 'كلّ ما لم يُحسم',
  issues: 'المسائل',
  prs: 'طلبات الدمج',
  active: 'العاملة',
  archived: 'المطويّة',
  owner: 'الحساب',
  repo: 'المستودع',
  label: 'الوسم',
  author: 'الكاتب',
  review: 'المراجعة',
  checks: 'الفحوص',
  find: 'ابحث',
  by: (login) => `بقلم ${login}`,
  updated: (time) => `تحرّك ${time}`,
  more: (n) => `و${n} غيرها`,
  open: (n) => `المفتوح: ${n}`,
  nothing: 'لا شيء يطابق',
  clear: 'أزِل التصفية',
  approved: 'مُجاز',
  changes: 'مطلوب تعديله',
  required: 'تلزمه مراجعة',
  draft: 'مسوّدة',
  passing: 'ناجحة',
  failing: 'متعثّرة',
  running: 'جارية',
  conflicts: 'فيه تعارض',
  justNow: 'الآن',
  issue: 'مسألة مفتوحة',
  pr: 'طلب دمج مفتوح',
  draftPr: 'مسوّدة طلب دمج',
  comments: (n) =>
    ({
      zero: 'لا تعليقات',
      one: 'تعليق واحد',
      two: 'تعليقان',
      few: `${n} تعليقات`,
      many: `${n} تعليقًا`,
      other: `${n} تعليق`,
    })[new Intl.PluralRules('ar').select(n)],
}

// The words of the pull request on the page.
const read = {
  areas: 'Areas',
  files: 'Files',
  stack: 'Stack',
  approved: 'Approved',
  changes: 'Changes requested',
  since: 'Since your last visit',
  sinceWhat: '4 commits, 4 files changed',
  diff: 'What the file changed',
  area: { b: 'Backend', f: 'Frontend', l: 'Translations', t: 'Tests' },
  lines: (n: number) => `${n} changed lines`,
  inFiles: (n: number) => `in ${n} files`,
  howMany: (n: number) => `${n} files`,
  viewed: (a: number, b: number) => `${a} of ${b} viewed`,
  same: (n: number) => (n === 1 ? '1 unchanged line' : `${n} unchanged lines`),
  // As it was, and with changes.
  moved: { to: ['Moved to', 'Moved with changes to'], from: ['Moved from', 'Moved with changes from'] },
  linesAt: 'lines',
  tick: (name: string) => `Viewed: ${name}`,
  merging: 'Merging #7544 merges #7543 with it',
  blocked: '#7543 has changes requested',
  passing: 'Checks pass on both',
}
const count = (n: number, one: string, two: string, few: string, many: string) =>
  ({ zero: many, one, two, few: `${n} ${few}`, many: `${n} ${many}`, other: `${n} ${many}` })[
    new Intl.PluralRules('ar').select(n)
  ]
const readAr: typeof read = {
  areas: 'المجالات',
  files: 'الملفات',
  stack: 'المكدّس',
  approved: 'مُجاز',
  changes: 'مطلوب تعديله',
  since: 'منذ زيارتك الأخيرة',
  sinceWhat: '4 إيداعات، تغيّرت 4 ملفات',
  diff: 'ما تغيّر في الملف',
  area: { b: 'الواجهة الخلفية', f: 'الواجهة الأمامية', l: 'الترجمات', t: 'الاختبارات' },
  lines: (n) => count(n, 'سطر واحد تغيّر', 'سطران تغيّرا', 'أسطر تغيّرت', 'سطرًا تغيّر'),
  inFiles: (n) => `في ${count(n, 'ملف واحد', 'ملفين', 'ملفات', 'ملفًا')}`,
  howMany: (n) => count(n, 'ملف واحد', 'ملفان', 'ملفات', 'ملفًا'),
  viewed: (a, b) => `قُرئ ${a} من ${b}`,
  same: (n) => count(n, 'سطر واحد لم يتغيّر', 'سطران لم يتغيّرا', 'أسطر لم تتغيّر', 'سطرًا لم يتغيّر'),
  moved: { to: ['نُقلت إلى', 'نُقلت مع تعديلات إلى'], from: ['نُقلت من', 'نُقلت مع تعديلات من'] },
  linesAt: 'الأسطر',
  tick: (name) => `قُرئ: ${name}`,
  merging: 'دمج ‎#7544 يدمج معه ‎#7543',
  blocked: 'مطلوب تعديل ‎#7543',
  passing: 'الفحوص ناجحة في كليهما',
}

export const lang = document.documentElement.lang === 'ar' ? 'ar' : 'en'
export const s: Strings = lang === 'ar' ? ar : en
export const r = lang === 'ar' ? readAr : read
// Western digits in both languages, as in the app.
export const locale = lang === 'ar' ? 'ar-u-nu-latn' : 'en'
const numbers = new Intl.NumberFormat(locale)
export const n = (x: number) => numbers.format(x)
const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' })
export const ago = (minutes: number) => {
  if (minutes < 1) return s.justNow
  if (minutes < 60) return rtf.format(-minutes, 'minute')
  const hours = Math.round(minutes / 60)
  if (hours < 24) return rtf.format(-hours, 'hour')
  const days = Math.round(hours / 24)
  if (days < 30) return rtf.format(-days, 'day')
  const months = Math.round(days / 30.4)
  if (months < 12) return rtf.format(-months, 'month')
  return rtf.format(-Math.round(days / 365), 'year')
}
