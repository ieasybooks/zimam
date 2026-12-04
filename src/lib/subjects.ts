// Which changed file a test is named for: `user_spec.rb` tests `user.rb`, `Button.test.tsx` tests `Button.tsx`,
// `test_api.py` tests `api.py`, `UserTest.java` tests `User.java`, and Rust's `tests/parse.rs` tests `parse.rs`. A file
// in a test folder that isn't named as a test, as a fixture or a helper, tests none.

const TEST_NAMES = [
  /^(.+?)\.(test|spec|cy|e2e|stories|bench)\.([cm]?[jt]sx?|mdx)$/,
  /^(.+?)\.(test|spec)-d\.[cm]?ts$/,
  /^(.+?)_(spec|test)\.(rb|py|exs|go|dart)$/,
  /^test_(.+?)\.py$/,
  /^(.+?)(Test|Tests|IT|TestCase|Spec)\.(java|kt|php|swift|cs|m)$/,
]
const RUST_TESTS = /(^|\/)tests\/([^/]+)\.rs$/
// Folders that say nothing of what a file is about.
const NOISE = new Set([
  'app',
  'src',
  'lib',
  'spec',
  'test',
  'tests',
  '__tests__',
  'specs',
  'unit',
  'integration',
  'e2e',
])

const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1)
const foldersOf = (path: string) => path.split('/').slice(0, -1)
// Names compare without case, dashes and underscores: `user-card` is `UserCard`.
const plain = (name: string) => name.replaceAll(/[-_]/g, '').toLowerCase()
// A template's name is without its format: `show.html.erb` is `show`.
const bare = (name: string) =>
  name.replace(/\.(erb|haml|slim|jbuilder)$/, '').replace(/\.(html|json|text|turbo_stream)$/, '')

/** The name a test is named for, without its extension, or null for a file not named as a test. */
function testedName(path: string): string | null {
  const name = nameOf(path)
  for (const pattern of TEST_NAMES) {
    const found = pattern.exec(name)
    if (found) return plain(bare(found[1]))
  }
  const rust = RUST_TESTS.exec(path)?.[2]
  return rust ? plain(rust) : null
}

/**
 * The file each test is named for, of `sources`: one with the test's name, or else with a controller's or a plural's
 * ending more or less. Of several, the one in the test's folder, or beside its tests folder, else the one with the most
 * folder names in common; none when two are as near.
 */
export function subjectsOf(tests: readonly string[], sources: readonly string[]): Map<string, string> {
  const byName = new Map<string, string[]>()
  for (const source of sources) {
    const name = plain(bare(nameOf(source).replace(/\.[^.]+$/, '')))
    if (!name) continue
    const named = byName.get(name)
    if (named) named.push(source)
    else byName.set(name, [source])
  }
  const found = new Map<string, string>()
  for (const test of tests) {
    const name = testedName(test)
    if (!name) continue
    const near = [name, name.replace(/controller$/, ''), name.replace(/s$/, ''), `${name}controller`, `${name}s`]
    const subject = nearest(
      test,
      [...new Set(near)].map((each, at) => ({ names: byName.get(each) ?? [], exact: !at })),
    )
    if (subject) found.set(test, subject)
  }
  return found
}

/** Of the files named for a test, exactly first, the nearest to it, or null when two are as near. */
function nearest(test: string, named: { names: string[]; exact: boolean }[]): string | null {
  const folders = foldersOf(test)
  const tests = folders.slice(0, -1).join('/')
  const score = (source: string, exact: boolean) => {
    const own = foldersOf(source)
    const same =
      own.join('/') === folders.join('/') ||
      (own.join('/') === tests && ['__tests__', 'tests', 'test'].includes(folders.at(-1)!))
    const shared = own.filter((folder) => !NOISE.has(folder) && folders.includes(folder)).length
    return [Number(exact), Number(same), shared, -Math.abs(own.length - folders.length)]
  }
  let best: { source: string; score: number[] } | null = null
  let tie = false
  for (const { names, exact } of named)
    for (const source of names) {
      const scored = score(source, exact)
      const order = best ? compare(scored, best.score) : 1
      if (order > 0) [best, tie] = [{ source, score: scored }, false]
      else if (order === 0) tie = true
    }
  return best && !tie ? best.source : null
}

const compare = (a: number[], b: number[]) => a.map((part, index) => part - b[index]).find((part) => part) ?? 0
