import { describe, expect, it } from 'vitest'

import { diffFiles, visibleBlocks } from '@/lib/diff'
import { headingsOf } from '@/lib/headings'

/** A file whose text didn't change, so each of its lines is the diff's line at the same place. */
const unchanged = (path: string, lines: string[]) => {
  const text = lines.join('\n')
  return headingsOf(path, diffFiles({ old: text, new: text }))
}
/** The heading on a bar whose first line below is the one marked `>>`, in a file of these lines. */
function headingAt(path: string, lines: string[]) {
  const at = lines.findIndex((line) => line.startsWith('>>'))
  if (at < 0) throw new Error('No line is marked as the first below the bar')
  return unchanged(
    path,
    lines.map((line) => line.replace(/^>>/, '')),
  )(at)
}

describe('a bar in a language GitHub names by its own rule', () => {
  // Hunks from real pull requests, with the header GitHub gave them.
  it.each([
    [
      'vendor-gems.rb',
      ['', '      sig { override.void }', '      def run', '        Utils::GemSetup.setup!', '', '>>        x = 1'],
      'def run',
    ],
    [
      'expressions.py',
      [
        '        return self.expression.copy()',
        '',
        '    def as_sql(self, compiler, connection):',
        '        try:',
        '            sql, params = super().as_sql(compiler, connection)',
        '        except EmptyResultSet:',
        '            return compiler.compile(Value(True))',
        '>>        ops = compiler.connection.ops',
      ],
      'def as_sql(self, compiler, connection):',
    ],
    [
      'MappedObject.java',
      [
        '\t\t}',
        '',
        '\t\tprivate String getName(String name) {',
        '\t\t\tStringBuilder result = new StringBuilder(name);',
        '\t\t\tif (name.startsWith(GET)) {',
        '>>\t\t\t\tresult = new StringBuilder(name.substring(GET.length()));',
      ],
      'private String getName(String name) {',
    ],
    [
      'SymfonyStyle.php',
      [
        '    }',
        '',
        '    private function autoPrependText(): void',
        '    {',
        '        $fetched = $this->bufferedOutput->fetch();',
        '>>        if ($fetched) {',
      ],
      'private function autoPrependText(): void',
    ],
    [
      'RequestDelegateFactoryTests.cs',
      [
        '        void TestInferredInvalidAction(Todo value1, Todo value2) { }',
        '        void TestBothInvalidAction(Todo value1, [FromBody] int value2) { }',
        '',
        '        Assert.Throws<InvalidOperationException>(() => Create(TestBothInvalidAction));',
        '>>        Assert.Throws<InvalidOperationException>(() => Create(TestInferredInvalidAction));',
      ],
      'void TestBothInvalidAction(Todo value1, [FromBody] int value2) { }',
    ],
    // Every other file: the nearest line that isn't indented.
    [
      'ci.yml',
      ['  cancel-in-progress: true', 'jobs:', '  macOS:', '    name: macOS', '>>    timeout-minutes: 10'],
      'jobs:',
    ],
    [
      'InstantTests.swift',
      ['@Suite', 'struct InstantTests {', '    @Test', '    func increments() {', '>>        #expect(true)'],
      'struct InstantTests {',
    ],
  ])('%s', (path, lines, github) => expect(headingAt(path, lines)).toBe(github))

  it('looks from the line above the bar, as Git does', () => {
    expect(headingAt('a.rb', ['class Shelf', '  def first', '    1', '  end', '', '>>  def second', '    2'])).toBe(
      'def first',
    )
  })

  it('shows nothing where nothing above is taken, as in JSON', () => {
    expect(headingAt('package.json', ['{', '  "scripts": {', '    "dev": "vite",', '>>    "test": "vitest"'])).toBe('')
  })
})

describe("a bar in a language whose methods are indented, by Git's rule GitHub doesn't use", () => {
  it('names the method, not the type around it', () => {
    expect(
      headingAt('source.rs', [
        'impl TimeSource {',
        '    pub fn tick(&self) -> u64 {',
        '        let a = 1;',
        '>>        a',
      ]),
    ).toBe('pub fn tick(&self) -> u64 {')
    expect(
      headingAt('Http2.kt', ['class Http2(', ') {', '  fun writeData(', '    x: Int,', '  ) {', '>>    send(x)']),
    ).toBe('fun writeData(')
  })

  it('names a function in C, but not a label, and a function in shell or Elixir', () => {
    expect(
      headingAt('io.c', ['static int read_all(int fd)', '{', 'retry:', '  n = read(fd);', '>>  goto retry;']),
    ).toBe('static int read_all(int fd)')
    expect(headingAt('brew.sh', ['realpath() {', '  cd "$1" || exit', '  then', '>>  pwd'])).toBe('realpath() {')
    expect(
      headingAt('presence.ex', ['defmodule Presence do', '  def handle_metas(topic, metas) do', '    x', '>>    y']),
    ).toBe('def handle_metas(topic, metas) do')
  })

  it('names the section, in Markdown', () => {
    expect(
      headingAt('README.md', ['# Alamofire', '', '### Known issues', '', 'It builds on Linux.', '>>But not all.']),
    ).toBe('### Known issues')
    expect(headingAt('rules.mdc', ['## Tests', '', 'Run them all.', '>>Then lint.'])).toBe('## Tests')
  })
})

describe('a bar in JavaScript, TypeScript or Vue', () => {
  it('names the innermost block the lines are in', () => {
    const lines = [
      "describe('useKeys', () => {",
      "  it('leaves keys alone while typing', () => {",
      '    const input = document.createElement("input")',
      '    if (input) {',
      '>>      press("j")',
    ]
    expect(headingAt('keys.test.ts', lines)).toBe("it('leaves keys alone while typing', () => {")
  })

  it("names a class's method, and an object's", () => {
    expect(headingAt('a.ts', ['export class Shelf {', '  private place(book: Book): number {', '>>    return 1'])).toBe(
      'private place(book: Book): number {',
    )
    expect(headingAt('a.js', ['export default {', '  methods: {', '    save() {', '>>      this.x = 1'])).toBe(
      'save() {',
    )
  })

  it("names nothing at the file's top level, though a declaration ends above", () => {
    const lines = [
      'export interface PullAddress {',
      '  repo: string',
      '}',
      '',
      '/** Where a pull request is. */',
      '>>export const x = 1',
    ]
    expect(headingAt('refs.ts', lines)).toBe('')
  })

  it('takes a closing line as part of the block it closes', () => {
    expect(headingAt('a.ts', ['function load() {', '  const a = 1', '>>}'])).toBe('function load() {')
  })

  it('takes a blank line as part of the code after it', () => {
    expect(headingAt('a.ts', ['function load() {', '  const a = 1', '>>', '  return a', '}'])).toBe('function load() {')
  })

  it("names what's in a Vue file's script, and nothing in its template or style", () => {
    const file = [
      '<script setup lang="ts">',
      'const historyShown = computed(() => {',
      '  const a = 1',
      '  return a',
      '})',
      '</script>',
      '',
      '<template>',
      '  <div class="enter">',
      '    {{',
      '      format(when, {',
      "        style: 'short',",
      '      })',
      '    }}',
      '  </div>',
      '</template>',
      '',
      '<style>',
      '.grid {',
      '  grid-template-columns: repeat(',
      '    auto-fill,',
      '    minmax(8rem, 1fr)',
      '  );',
      '}',
      '</style>',
    ]
    const at = unchanged('FilterBar.vue', file)
    expect(at(3)).toBe('const historyShown = computed(() => {')
    // A call in the template and a style's value, which in a script would name what's in them.
    expect(at(file.indexOf("        style: 'short',"))).toBe('')
    expect(at(file.indexOf('    auto-fill,'))).toBe('')
  })
})

describe("a diff's bars", () => {
  it('name what the lines below each are in, on the new side, and the last bar nothing', () => {
    const old = [
      'class Shelf',
      '  def place',
      ...Array.from({ length: 12 }, (_, n) => `    a${n}`),
      '  end',
      '',
      '  def take',
      ...Array.from({ length: 12 }, (_, n) => `    b${n}`),
      '  end',
      'end',
      ...Array.from({ length: 8 }, (_, n) => `TAIL_${n} = ${n}`),
    ]
    // The method renamed, and a line changed near its end, so the bar between finds the new name above it.
    const next = old.map((line) => line.replace('def take', 'def take_out').replace('    b11', '    b11!'))
    const diff = diffFiles({ old: old.join('\n'), new: next.join('\n') })
    const heading = headingsOf('shelf.rb', diff)
    const gaps = visibleBlocks(diff, 3, {}).filter((block) => block.kind === 'gap')
    expect(gaps.map((gap) => heading(gap.to))).toEqual(['def place', 'def take_out', ''])
  })
})

describe('a long line', () => {
  it('is read at once, though it holds a run of spaces or `<…>` inside `<…>`', () => {
    // As regular expressions, JavaScript's read Git's patterns along each of these for seconds or minutes.
    expect(headingAt('a.cs', [`${' a<b, c<d> e> '.repeat(26)};`, '>>x'])).toBe('')
    expect(headingAt('a.cs', [`${' '.repeat(100_000)}x`, '>>x'])).toBe('')
    expect(headingAt('a.rs', [`fn${' '.repeat(100_000)};`, '>>x'])).toBe('')
  })

  it('names nothing in JavaScript once it is minified', () => {
    expect(headingAt('a.js', [`export function a(${'b, '.repeat(400)}) {`, '>>  return b'])).toBe('')
  })
})

describe('the text a bar shows', () => {
  it('drops the line end of a Windows file, and a line past what anyone reads, as minified code', () => {
    const text = 'class Shelf\r\n  def place\r\n    x\r\n'
    expect(headingsOf('a.rb', diffFiles({ old: text, new: text }))(2)).toBe('def place')
    const long = `body{${'margin:0;'.repeat(40)}}`
    expect(headingAt('site.css', [long, '>>  x'])).toBe(`${long.slice(0, 160)}…`)
  })
})
