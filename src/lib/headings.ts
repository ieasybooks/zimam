// What a run of code sits in, as the bar over hidden lines names it: its method, its class or its section's heading.
// A patch names it after its `@@ … @@`, and GitHub shows Git's choice: the nearest line above that one of Git's rules
// takes, by the file's extension. This follows Git's rules where they name the method, so those bars read as GitHub's.
// In JavaScript, TypeScript and Vue, Git's rule takes any unindented line, an import or the function before, so the
// code's indentation finds what the lines are in instead.
import type { FileDiff } from '@/lib/diff'

/** A line's name, as one of Git's rules gives it, or null when the rule doesn't take the line. */
type Rule = (line: string) => string | null

/**
 * Git's rule for a language: its patterns in order, the first that matches wins, and a `not` one rejects the line. A
 * pattern can be a rule of its own, where a regular expression would be too slow.
 */
function rule(...patterns: (RegExp | { not: RegExp } | Rule)[]): Rule {
  return (line) => {
    for (const pattern of patterns) {
      if (typeof pattern === 'function') {
        const name = pattern(line)
        if (name !== null) return name
        continue
      }
      const match = pattern instanceof RegExp ? pattern.exec(line) : pattern.not.exec(line)
      if (!match) continue
      if (!(pattern instanceof RegExp)) return null
      return match[1] ?? match[0]
    }
    return null
  }
}

// Git's own patterns, from its userdiff.c, as JavaScript sees them. Where one takes a run of spaces that what comes
// next could take too, as C#'s `not` and Rust's do, here it takes one: that finds the same lines, where a run is tried
// at every length, which on a long line of spaces takes seconds.
const ruby = rule(/^[ \t]*((class|module|def)[ \t].*)$/)
const python = rule(/^[ \t]*((class|(async[ \t]+)?def)[ \t].*)$/)
const java = rule(
  { not: /^[ \t]*(catch|do|for|if|instanceof|new|return|switch|throw|while)/ },
  /^[ \t]*(([a-z-]+[ \t]+)*(class|enum|interface|record)[ \t]+.*)$/,
  /^[ \t]*(([A-Za-z_<>&][\][?&<>.,A-Za-z_0-9]*[ \t]+)+[A-Za-z_][A-Za-z_0-9]*[ \t]*\([^;]*)$/,
)
const html = rule(/^[ \t]*(<[Hh][1-6]([ \t].*)?>.*)$/)
const php = rule(
  /^[\t ]*(((public|protected|private|static|abstract|final)[\t ]+)*function.*)$/,
  /^[\t ]*((((final|abstract)[\t ]+)?class|enum|interface|trait).*)$/,
)
// C#'s patterns for a method's line and a property's, from Git: two or more words of letters, digits and `@_.[]`, with
// spaces between and a `<…>` after any of their characters, then `(` with no `;` after it, or else none of `;=:,()`.
// As regular expressions, JavaScript's try one reading of a line after another, and a line of `<…>` inside `<…>` has
// more than they could try in minutes, where Git's follow them all at once. So this reads the line once, as Git's do,
// keeping every reading it could still be.
const WORD = /[\][A-Za-z0-9@_.]/
const IN_TYPE = /[\][A-Za-z0-9@_, \t<>]/
const SPACE = /[ \t]/
const NOT_AFTER = /[;=:,()]/
// Where a reading can be, one bit each: at the start; in a word, just inside a `<` or further inside one, each before a
// second word has begun and after; in the spaces after a word; then past the words, in the spaces before `(`, after
// `(`, or in what follows a property's words.
const START = 1
const IN_WORD = [2, 4]
const OPENED = [8, 16]
const TYPED = [32, 64]
const SPACED = 128
const BEFORE_PAREN = 256
const ARGUMENTS = 512
const AFTER = 1024
function csharpMember(line: string): string | null {
  const text = line.replace(/^[ \t]*/, '')
  let can = START
  for (const char of text) {
    const word = WORD.test(char)
    const space = SPACE.test(char)
    let next = 0
    if (can & START && word) next |= IN_WORD[0]
    for (const words of [0, 1]) {
      if (can & IN_WORD[words]) {
        if (word) next |= IN_WORD[words]
        if (char === '<') next |= OPENED[words]
        if (space) next |= SPACED
      }
      if (can & (OPENED[words] | TYPED[words]) && IN_TYPE.test(char)) next |= TYPED[words]
      if (can & TYPED[words] && char === '>') next |= IN_WORD[words]
    }
    if (can & SPACED) {
      if (space) next |= SPACED
      if (word) next |= IN_WORD[1]
    }
    if (can & (IN_WORD[1] | BEFORE_PAREN)) {
      if (space) next |= BEFORE_PAREN
      if (char === '(') next |= ARGUMENTS
    }
    if (can & ARGUMENTS && char !== ';') next |= ARGUMENTS
    if (can & (IN_WORD[1] | AFTER) && !NOT_AFTER.test(char)) next |= AFTER
    if (!next) return null
    can = next
  }
  return can & (IN_WORD[1] | ARGUMENTS | AFTER) ? text : null
}
const csharp = rule(
  {
    not: /(^|[ \t])(do|while|for|foreach|if|else|new|default|return|switch|case|throw|catch|using|lock|fixed)([ \t(]|$)/,
  },
  csharpMember,
  /^[ \t]*(((static|public|internal|private|protected|new|unsafe|sealed|abstract|partial)[ \t]+)*(class|enum|interface|struct|record)[ \t]+.*)$/,
  /^[ \t]*(namespace[ \t]+.*)$/,
)
const cpp = rule(
  { not: /^[ \t]*[A-Za-z_][A-Za-z_0-9]*:[ \t\n\r\f\v]*($|\/[/*])/ },
  /^((::[ \t\n\r\f\v]*)?[A-Za-z_].*)$/,
)
const rust = rule(
  /^[\t ]*((pub(\([^\\)]+\))?[\t ]+)?((async|const|unsafe|extern([\t ]+"[^"]+"))[\t ]+)?(struct|enum|union|mod|trait|fn|impl|macro_rules!)[< \t][^;]*)$/,
)
const kotlin = rule(/^[ \t]*(([a-z]+[ \t]+)*(fun|class|interface)[ \t]+.*)$/)
const elixir = rule(/^[ \t]*((def(macro|module|impl|protocol|p)?|test)[ \t].*)$/)
const shell = rule(
  /^[ \t]*((([a-zA-Z_][a-zA-Z0-9_]*[ \t]*\([ \t]*\))|(function[ \t]+[a-zA-Z_][a-zA-Z0-9_]*(([ \t]*\([ \t]*\))|([ \t]+)))).*$)/,
)
const markdown = rule(/^ {0,3}#{1,6}[ \t].*/)
/** Git's rule for every other file: a line that starts with a letter, `_` or `$`, so isn't indented. */
const unindented: Rule = (line) => (/^[A-Za-z_$]/.test(line) ? line : null)

// By the file's extension alone, as GitHub picks them: a Gemfile keeps the general rule, though it's highlighted as
// Ruby. GitHub uses Git's rule for a language only for the first seven: Ruby, Python, Java, HTML, PHP, C# and C or
// C++. The rest are Git's too, for languages where GitHub's unindented line names the type around a method, or a
// sentence.
const RULES = new Map<string, Rule>([
  ['rb', ruby],
  ['py', python],
  ['pyi', python],
  ['java', java],
  ['html', html],
  ['htm', html],
  ['php', php],
  ['cs', csharp],
  ['c', cpp],
  ['h', cpp],
  ['cc', cpp],
  ['cpp', cpp],
  ['hpp', cpp],
  ['cxx', cpp],
  ['rs', rust],
  ['kt', kotlin],
  ['kts', kotlin],
  ['ex', elixir],
  ['exs', elixir],
  ['sh', shell],
  ['bash', shell],
  ['zsh', shell],
  ['md', markdown],
  ['markdown', markdown],
  ['mdx', markdown],
  ['mdc', markdown],
])
const SCRIPT = new Set(['ts', 'tsx', 'mts', 'cts', 'js', 'jsx', 'mjs', 'cjs'])

// A name past this many characters is a line no one wrote to be read, as minified code is.
const LONGEST = 160
const shown = (name: string) => {
  const text = name.trim()
  return text.length > LONGEST ? `${text.slice(0, LONGEST)}…` : text
}

/**
 * What the lines of a file's diff are in: for the bar above the diff's line at `index`, the line that names it, as a
 * method's or a class's, or '' when nothing does, as at a file's top level or past its end. Read on the new side, so a
 * renamed method shows its new name, where GitHub, reading the old side as Git does, shows the old one.
 */
export function headingsOf(path: string, diff: FileDiff): (index: number) => string {
  const nameAt = namesOf(
    path,
    diff.lines.filter((line) => line.new !== null).map((line) => line.text),
  )
  return (index) => {
    const number = diff.lines[index]?.new
    return number ? nameAt(number - 1) : ''
  }
}

/** For a bar above a file's line at `at`, from 0, what that line is in. */
function namesOf(path: string, lines: string[]): (at: number) => string {
  const extension = /\.([^./]+)$/.exec(path)?.[1]?.toLowerCase() ?? ''
  if (SCRIPT.has(extension)) {
    const named = enclosing(lines)
    return (at) => (named[at] >= 0 ? shown(lines[named[at]]) : '')
  }
  if (extension === 'vue') {
    // Only the script's lines: in the template, the nearest unindented line is a line of the script, and a tag would
    // name a box, not what the lines do.
    const named = enclosing(lines)
    const script = scriptLines(lines)
    return (at) => (script[at] && named[at] >= 0 ? shown(lines[named[at]]) : '')
  }
  // Git looks from the line above the bar's first, up.
  const take = RULES.get(extension) ?? unindented
  const above = new Int32Array(lines.length)
  let last = -1
  lines.forEach((line, index) => {
    above[index] = last
    if (take(line) !== null) last = index
  })
  return (at) => (above[at] >= 0 ? shown(take(lines[above[at]]) ?? '') : '')
}

function scriptLines(lines: string[]) {
  const inside = new Uint8Array(lines.length)
  let open = false
  lines.forEach((line, index) => {
    if (/^<script\b/.test(line)) open = true
    else if (line.startsWith('</script>')) open = false
    inside[index] = open ? 1 : 0
  })
  return inside
}

// --- JavaScript and TypeScript, by indentation ---

// A line that opens a block on the lines after it.
const OPENS = /([{([`]|=>|,)\s*(\/\/.*|\/\*.*\*\/)?$/
const CONTROL =
  /^\s*(if|else|for|while|do|switch|case|catch|try|finally|return|throw|await|yield|new|import|from|delete|typeof)\b/
// Whole declarations, which name what's in them wherever their line ends.
const DECLARATION =
  /^\s*(export\s+)?(default\s+)?(declare\s+)?(abstract\s+)?(async\s+)?(function\b|class\b|interface\b|enum\b|namespace\b|module\b)/
const NAMING = [
  DECLARATION,
  // type X = {
  /^\s*(export\s+)?(declare\s+)?type\s+[\w$]+.*=\s*\{?\s*$/,
  // const x = …
  /^\s*(export\s+)?(declare\s+)?(const|let|var)\s+[\w${[]/,
  /^\s*export\s+default\b/,
  // A class's or an object's method: [modifiers] name<T>(…) {, or a signature that goes on: name(
  /^\s*((public|private|protected|static|readonly|async|override|abstract|get|set|declare)\s+)*\*?[#\w$]+\s*(<[^>]*>)?\s*\(.*(\)\s*(:\s*[^={]+)?\{|\()\s*$/,
  // A property that holds a function, an object or a list: key: () => {, key: function, key: {, key: [
  /^\s*(['"]?[\w$-]+['"]?|\[[^\]]+\])\s*:\s*(async\s+)?(function\b|\(.*\)\s*(:\s*[^=]+)?=>|[\w$]+\s*=>|\{\s*$|\[\s*$|[\w$.]+\()/,
  // A call that takes a block: describe('…', () => {, watch(, onMounted(() => {
  /^\s*[\w$]+(\.[\w$]+)*\s*\(.*(=>\s*\{|function\b.*\{|\(|\{)\s*$/,
]
// Some patterns above take seconds along a line this long, and one this long is minified code, not a block's first.
const MINIFIED = 1000
const names = (line: string) =>
  line.length < MINIFIED &&
  !CONTROL.test(line) &&
  (OPENS.test(line) || DECLARATION.test(line)) &&
  NAMING.some((pattern) => pattern.test(line))

const BLANK = /^\s*$/
const COMMENT = /^\s*(\/\/|\/\*|\*|<!--)/
const CLOSES = /^\s*([}\])]|<\/)/
// A blank line is in what the next line with code is in, within a few lines.
const BLANK_RUN = 8
const indentOf = (line: string) => {
  let width = 0
  for (const char of line) {
    if (char === ' ') width++
    else if (char === '\t') width += 4
    else break
  }
  return width
}

/**
 * For each line, the innermost line around it, by indentation, that names what it's in, as a function's, a class's or
 * a `describe(…, () => {`'s first line: its index, or -1. Lines in between that don't name anything, as an `if`, are
 * passed through.
 */
function enclosing(lines: string[]) {
  const named = new Int32Array(lines.length).fill(-1)
  // A line's own name, if it names what's in it, or the name of what it's in.
  const own = new Int32Array(lines.length).fill(-1)
  const open: { index: number; indent: number }[] = []
  lines.forEach((line, index) => {
    if (BLANK.test(line)) return
    const indent = indentOf(line)
    // A closing line belongs to the block it closes, at its own indentation.
    const closes = CLOSES.test(line)
    let around = open.length - 1
    while (around >= 0 && (closes ? open[around].indent > indent : open[around].indent >= indent)) around--
    named[index] = around >= 0 ? own[open[around].index] : -1
    if (closes || COMMENT.test(line)) return
    while (open.length && open[open.length - 1].indent >= indent) open.pop()
    own[index] = names(line) ? index : open.length ? own[open[open.length - 1].index] : -1
    open.push({ index, indent })
  })
  for (let index = lines.length - 1; index >= 0; index--) {
    if (!BLANK.test(lines[index])) continue
    let next = index + 1
    while (next < lines.length && next < index + BLANK_RUN && BLANK.test(lines[next])) next++
    named[index] = next < lines.length && next < index + BLANK_RUN && !BLANK.test(lines[next]) ? named[next] : -1
  }
  return named
}
