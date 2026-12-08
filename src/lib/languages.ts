// The language a file in the diff is colored in, from GitHub's own list: see language-table.ts, which builds it.
import type { BundledLanguage } from 'shiki/langs'
import table from 'virtual:languages'

const names = new Map(Object.entries(table.names))
const programs = new Map(Object.entries(table.programs))
const extensions = new Map(Object.entries(table.extensions))

/**
 * The grammar a file is colored with, as GitHub's list tells it: by the file's name, by its extension, the longest it
 * has, then by the program its first line runs, as in `#!/usr/bin/env ruby`. GitHub reads the program before the
 * extension; Zimam after, so its pick for `node` doesn't color a `.ts` file as JavaScript. Null when none of them tells.
 */
export function languageOf(path: string, text: string): BundledLanguage | null {
  const name = baseName(path)
  return names.get(name) ?? extensionOf(name.toLowerCase()) ?? programOf(text) ?? null
}

// After `env`, its options and settings come before the program. A version, as python3.12's, doesn't count.
function programOf(text: string) {
  const words = /^#!(.*)/.exec(text)?.[1].trim().split(/\s+/) ?? []
  const program = baseName(words[0]) === 'env' ? words.slice(1).find((word) => !/^-|=/.test(word)) : words[0]
  return program ? programs.get(baseName(program).replace(/\.\d+$/, '')) : undefined
}

const baseName = (path = '') => path.slice(path.lastIndexOf('/') + 1)

function extensionOf(name: string) {
  for (let at = name.indexOf('.'); at !== -1; at = name.indexOf('.', at + 1)) {
    const grammar = extensions.get(name.slice(at))
    if (grammar) return grammar
  }
  return undefined
}
