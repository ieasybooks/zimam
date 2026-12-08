import { describe, expect, it } from 'vitest'

import { languageOf } from '@/lib/languages'

describe('the language of a file', () => {
  it('goes by the names and extensions GitHub knows, in any folder, the name first, then the longest extension', () => {
    expect(languageOf('lib/tasks/release.thor', '')).toBe('ruby')
    expect(languageOf('lib/tasks/seed.rake', '')).toBe('ruby')
    expect(languageOf('Thorfile', '')).toBe('ruby')
    expect(languageOf('docker/Dockerfile', '')).toBe('docker')
    expect(languageOf('infra/main.tf', '')).toBe('hcl')
    expect(languageOf('views/home.blade.php', '')).toBe('blade')
    expect(languageOf('src/app.test.ts', '')).toBe('typescript')
    expect(languageOf('tsconfig.json', '')).toBe('jsonc')
    expect(languageOf('docs/NOTES.MD', '')).toBe('markdown')
    expect(languageOf('README', '')).toBeNull()
  })

  it('is in the grammar GitHub colors the language with, before one named for it', () => {
    expect(languageOf('paper.tex', '')).toBe('latex')
  })

  it('goes by the program a script’s first line runs when its name and extension don’t tell', () => {
    expect(languageOf('bin/rails', '#!/usr/bin/env ruby\nrequire_relative "../config/boot"')).toBe('ruby')
    expect(languageOf('bin/serve', '#!/usr/bin/env -S deno run --allow-net\n')).toBe('typescript')
    expect(languageOf('scripts/check', '#! /usr/bin/python3.12\n')).toBe('python')
    expect(languageOf('scripts/tidy', '#!/usr/bin/env /usr/local/bin/ruby\n')).toBe('ruby')
    expect(languageOf('scripts/seed', '#!/usr/bin/env RAILS_ENV=test ruby\r\nputs 1')).toBe('ruby')
    expect(languageOf('hooks/pre-commit.sample', '#!/bin/sh\n')).toBe('shellscript')
    expect(languageOf('lib/report.pl', '#!/usr/bin/perl\n')).toBe('perl')
    expect(languageOf('src/cli.ts', '#!/usr/bin/env node\n')).toBe('typescript')
    expect(languageOf('bin/cli', '#!/usr/bin/env node\n')).toBe('javascript')
    expect(languageOf('notes', 'not a script\n#!/bin/sh')).toBeNull()
  })

  it('is Zimam’s pick for an extension GitHub gives more than one language, or a grammar less fit', () => {
    expect(languageOf('src/app.ts', '')).toBe('typescript')
    expect(languageOf('include/diff.h', '')).toBe('c')
    expect(languageOf('config.json5', '')).toBe('json5')
  })

  it('is none for a name or extension GitHub gives more than one language, without a pick', () => {
    expect(languageOf('lib/Foo.pm', '')).toBeNull()
    // Lex's, and Go's module list, which Shiki can't color: not Common Lisp's or XML's, which share their extensions.
    expect(languageOf('src/scanner.l', '')).toBeNull()
    expect(languageOf('go.mod', '')).toBeNull()
  })

  it('is none for a name or extension that is also a name every object has', () => {
    for (const path of ['constructor', 'lib/toString', 'a.constructor', 'b.hasOwnProperty', '__proto__', 'c.valueOf'])
      expect(languageOf(path, '')).toBeNull()
  })
})
