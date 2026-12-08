// The languages the diff colors, by a file's name, by its extension and by the program its first line runs: GitHub's
// own list, Linguist's, cut to the languages Shiki has a grammar for. Vite builds it into the page as
// `virtual:languages`, so it follows both packages as they're updated.
import * as linguist from 'linguist-languages'
import { bundledLanguagesInfo, type BundledLanguage } from 'shiki/langs'
import type { Plugin } from 'vite'

/** Shiki's grammar for each file name, program and extension (lowercase, with its dot). */
export interface LanguageTable {
  names: Record<string, BundledLanguage>
  programs: Record<string, BundledLanguage>
  extensions: Record<string, BundledLanguage>
}

// Where GitHub's list gives more than one language, none Shiki colors, or a grammar less fit than Shiki's own, Zimam
// picks: the language such files are in nearly always. TypeScript's grammar colors JavaScript too.
const PICKS: {
  programs: Record<string, BundledLanguage>
  extensions: Record<`.${Lowercase<string>}`, BundledLanguage>
} = {
  programs: {
    node: 'javascript',
    deno: 'typescript',
    bun: 'typescript',
    perl: 'perl',
    perl6: 'raku',
    lua: 'lua',
    ocaml: 'ocaml',
  },
  extensions: {
    '.md': 'markdown',
    '.yml': 'yaml',
    '.yaml': 'yaml',
    '.html': 'html',
    '.ts': 'typescript',
    '.tsx': 'tsx',
    '.json5': 'json5',
    '.h': 'c',
    '.rs': 'rust',
    '.sql': 'sql',
    '.php': 'php',
    '.cs': 'csharp',
    '.svg': 'xml',
    '.mdc': 'markdown',
  },
}

const ID = 'virtual:languages'

export function languages(): Plugin {
  return {
    name: 'zimam-languages',
    resolveId: (id) => (id === ID ? `\0${ID}` : undefined),
    load: async (id) => (id === `\0${ID}` ? `export default ${JSON.stringify(await languageTable())}` : undefined),
  }
}

async function languageTable(): Promise<LanguageTable> {
  // A language's grammar is the one GitHub colors it with, which it names by scope, as C's for OpenCL; or else, for a
  // grammar GitHub hasn't, the one named for the language.
  const named = new Map<string, BundledLanguage>()
  const scoped = new Map<string, BundledLanguage>()
  for (const info of bundledLanguagesInfo) {
    const id = info.id as BundledLanguage
    named.set(id, id)
    if (!named.has(key(info.name))) named.set(key(info.name), id)
    const grammars = (await info.import()).default
    const own = grammars.find((grammar) => grammar.name === id)
    if (own) scoped.set(own.scopeName, id)
  }
  const grammarOf = (language: linguist.Language) =>
    scoped.get(language.tmScope) ??
    [language.name, ...(language.aliases ?? [])].map((name) => named.get(key(name))).find(Boolean)

  const names = new Map<string, Set<BundledLanguage | null>>()
  const programs = new Map<string, Set<BundledLanguage | null>>()
  const extensions = new Map<string, Set<BundledLanguage | null>>()
  for (const language of Object.values(linguist) as linguist.Language[]) {
    // A language Shiki can't color counts too: a file that may be in it isn't colored as another, Lex's `.l` as
    // Common Lisp, say.
    const grammar = grammarOf(language) ?? null
    for (const name of language.filenames ?? []) add(names, name, grammar)
    for (const program of language.interpreters ?? []) add(programs, program, grammar)
    for (const extension of language.extensions ?? []) add(extensions, extension.toLowerCase(), grammar)
  }
  return {
    names: one(names),
    programs: { ...one(programs), ...PICKS.programs },
    extensions: { ...one(extensions), ...PICKS.extensions },
  }
}

const key = (name: string) => name.toLowerCase().replaceAll(' ', '-')

const add = (to: Map<string, Set<BundledLanguage | null>>, what: string, grammar: BundledLanguage | null) =>
  to.set(what, (to.get(what) ?? new Set()).add(grammar))

// What could be in more than one language, or only in one Shiki can't color, is left out, unless Zimam picks: GitHub
// tells which by reading the file.
const one = (from: Map<string, Set<BundledLanguage | null>>): Record<string, BundledLanguage> =>
  Object.fromEntries(
    [...from].flatMap(([what, grammars]) => {
      const [only] = grammars
      return grammars.size === 1 && only ? [[what, only]] : []
    }),
  )
