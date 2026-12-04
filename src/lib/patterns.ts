// Patterns as Git matches them in .gitattributes, and what a .gitattributes file says of one attribute. The reader's
// rules take the same patterns.
const isPattern = (line: string) => !!line.trim() && !line.trim().startsWith('#')

/**
 * Turns a .gitattributes pattern, or a rule's, into a test of a path, the way Git matches them. Null for a line without
 * a pattern, and for a pattern no test can be made of, such as a range backwards like `[z-a]`: Git skips those too.
 */
export function patternTest(pattern: string): RegExp | null {
  if (!isPattern(pattern)) return null
  let glob = pattern.trim()
  const anchored = glob.startsWith('/') || glob.slice(0, -1).includes('/')
  glob = glob.replace(/^\//, '')
  let source = ''
  for (let index = 0; index < glob.length; index++) {
    const char = glob[index]
    // A backslash keeps the sign after it as it is, as Git reads it: `\[slug]` is a folder's name, not a range.
    if (char === '\\' && index + 1 < glob.length) source += glob[++index].replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')
    else if (char === '*' && glob[index + 1] === '*') {
      const slash = glob[index + 2] === '/'
      source += slash ? '(?:.*/)?' : '.*'
      index += slash ? 2 : 1
    } else if (char === '*') source += '[^/]*'
    else if (char === '?') source += '[^/]'
    else if (char === '{') {
      const end = glob.indexOf('}', index)
      if (end < 0) source += '\\{'
      else {
        source += `(?:${glob
          .slice(index + 1, end)
          .split(',')
          .map((part) => part.replace(/[.+^$()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*'))
          .join('|')})`
        index = end
      }
    } else if (char === '[') {
      const end = glob.indexOf(']', index)
      if (end < 0) source += '\\['
      else {
        source += glob.slice(index, end + 1).replace('[!', '[^')
        index = end
      }
    } else source += char.replace(/[.+^$()|\\]/g, '\\$&')
  }
  // A pattern for a folder takes everything in it.
  if (source.endsWith('/')) source += '.*'
  try {
    return new RegExp(`${anchored ? '^' : '(^|/)'}${source}(/.*)?$`)
  } catch {
    return null
  }
}

/**
 * What a .gitattributes file says of one attribute, as Linguist's `linguist-generated`: a test of a path, true where
 * the last line that matches it sets the attribute, false where it unsets it, and null where no line says. Other
 * lines aren't read, so one this can't read, about something else, changes nothing.
 */
export function attributeTest(text: string | null, name: string) {
  const rules: { test: RegExp; set: boolean }[] = []
  for (const line of (text ?? '').split('\n')) {
    const [pattern, ...attributes] = line.trim().split(/\s+/)
    const marks = attributes.flatMap((attribute) =>
      attribute === name || attribute === `${name}=true`
        ? [true]
        : attribute === `-${name}` || attribute === `${name}=false`
          ? [false]
          : [],
    )
    const test = marks.length && pattern ? patternTest(pattern) : null
    if (test) for (const set of marks) rules.push({ test, set })
  }
  return (path: string): boolean | null => rules.findLast((rule) => rule.test.test(path))?.set ?? null
}
