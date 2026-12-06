// Syntax colors for the diff, with Shiki. Zimam's own are CSS variables, set in style.css for each theme; another
// tool's come as `light-dark()` pairs of its light and dark kinds, which follow the color scheme Nuxt UI sets on the
// body by Zimam's theme.
import type { ThemedToken } from 'shiki/core'
import type { BundledTheme } from 'shiki/themes'

import type { CodeTheme } from '@/types'

export type Token = Pick<ThemedToken, 'content' | 'color' | 'fontStyle'>

/** The code themes besides Zimam's own: another tool's, by name, in its light and dark kinds as Shiki calls them. */
export const OTHER_THEMES: Record<
  Exclude<CodeTheme, 'zimam'>,
  { name: string; light: BundledTheme; dark: BundledTheme }
> = {
  github: { name: 'GitHub', light: 'github-light-default', dark: 'github-dark-default' },
  vscode: { name: 'VS Code', light: 'light-plus', dark: 'dark-plus' },
  one: { name: 'One', light: 'one-light', dark: 'one-dark-pro' },
  catppuccin: { name: 'Catppuccin', light: 'catppuccin-latte', dark: 'catppuccin-mocha' },
  solarized: { name: 'Solarized', light: 'solarized-light', dark: 'solarized-dark' },
  'rose-pine': { name: 'Rosé Pine', light: 'rose-pine-dawn', dark: 'rose-pine' },
  gruvbox: { name: 'Gruvbox', light: 'gruvbox-light-medium', dark: 'gruvbox-dark-medium' },
}

const BY_EXTENSION: Record<string, string> = {
  ts: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  tsx: 'tsx',
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  jsx: 'jsx',
  vue: 'vue',
  json: 'json',
  jsonc: 'jsonc',
  json5: 'json5',
  md: 'markdown',
  mdc: 'markdown',
  yaml: 'yaml',
  yml: 'yaml',
  css: 'css',
  scss: 'scss',
  html: 'html',
  sh: 'shellscript',
  bash: 'shellscript',
  zsh: 'shellscript',
  rb: 'ruby',
  erb: 'erb',
  py: 'python',
  go: 'go',
  rs: 'rust',
  java: 'java',
  kt: 'kotlin',
  swift: 'swift',
  c: 'c',
  h: 'c',
  cc: 'cpp',
  cpp: 'cpp',
  toml: 'toml',
  sql: 'sql',
  graphql: 'graphql',
  gql: 'graphql',
  xml: 'xml',
  svg: 'xml',
  php: 'php',
  cs: 'csharp',
  dart: 'dart',
}

const BY_NAME: Record<string, string> = {
  Dockerfile: 'docker',
  Gemfile: 'ruby',
  Rakefile: 'ruby',
  Makefile: 'make',
}

// Only the lists' own names count: a file called `constructor` or `toString` would find the object's own functions.
export function languageOf(path: string): string | null {
  const name = path.split('/').pop() ?? ''
  if (Object.hasOwn(BY_NAME, name)) return BY_NAME[name]
  const extension = name.includes('.') ? name.split('.').pop()!.toLowerCase() : ''
  return Object.hasOwn(BY_EXTENSION, extension) ? BY_EXTENSION[extension] : null
}

/** What the page asks the highlighting worker: a text, in a language, in another tool's colors or Zimam's own. */
export interface Asked {
  id: number
  text: string
  lang: string
  theme?: { light: BundledTheme; dark: BundledTheme }
}

/**
 * What the worker answers: each line's tokens as three numbers each, their length, their color among `colors`, and
 * their font style. Null when the language couldn't be highlighted, and `failed` when that may pass, as when its
 * grammar or theme didn't load: then the text is asked about again the next time.
 */
export interface Answer {
  id: number
  colors: string[]
  lines: number[][] | null
  failed?: true
}

let worker: Worker | null = null
let asked = 0
const waiting = new Map<number, { content: { text: string }; done: (tokens: Token[][] | null) => void }>()

// A worker that fails to start, say for a chunk a deploy renamed, leaves what it was asked plain, and is started again
// the next time.
function highlighter(): Worker {
  if (worker) return worker
  const started = new Worker(new URL('./highlight.worker.ts', import.meta.url), { type: 'module' })
  started.addEventListener('message', (event: MessageEvent<Answer>) => {
    const { id, colors, lines, failed } = event.data
    const asking = waiting.get(id)
    waiting.delete(id)
    if (!asking) return
    if (failed) forget(asking.content, id)
    asking.done(lines && spell(asking.content.text, colors, lines))
  })
  started.addEventListener('error', () => {
    if (worker === started) worker = null
    started.terminate()
    for (const [id, asking] of waiting) {
      forget(asking.content, id)
      asking.done(null)
    }
    waiting.clear()
  })
  worker = started
  return started
}

/** Each line's tokens, their text cut from the line's own. */
function spell(text: string, colors: string[], lines: number[][]): Token[][] {
  const texts = text.split('\n')
  return lines.map((line, index) => {
    const own = texts[index] ?? ''
    const tokens: Token[] = []
    for (let at = 0, start = 0; at < line.length; at += 3) {
      const end = start + line[at]
      tokens.push({ content: own.slice(start, end), color: colors[line[at + 1]] || undefined, fontStyle: line[at + 2] })
      start = end
    }
    return tokens
  })
}

// Highlighting a long file holds up even the worker, and its answer the page, so files past this many lines stay plain.
const MAX_LINES = 6000
// Tokens last as long as their text does, in the theme last asked: a long pull request's in every theme tried would
// take a lot of memory.
const cache = new WeakMap<{ text: string }, { theme: CodeTheme; id: number; answer: Promise<Token[][] | null> }>()
// A text whose tokens couldn't be had is asked about again the next time, unless it's been asked about since.
function forget(content: { text: string }, id: number) {
  if (cache.get(content)?.id === id) cache.delete(content)
}

/** The tokens of each line of a text in a code theme, or null when it isn't highlighted. */
export function tokenize(content: { text: string }, lang: string | null, theme: CodeTheme): Promise<Token[][] | null> {
  if (!lang) return Promise.resolve(null)
  const cached = cache.get(content)
  if (cached?.theme === theme) return cached.answer
  const { text } = content
  const id = ++asked
  const answer =
    text.split('\n', MAX_LINES + 1).length > MAX_LINES
      ? Promise.resolve(null)
      : new Promise<Token[][] | null>((resolve) => {
          waiting.set(id, { content, done: resolve })
          const other = theme === 'zimam' ? undefined : OTHER_THEMES[theme]
          highlighter().postMessage(
            { id, text, lang, theme: other && { light: other.light, dark: other.dark } } satisfies Asked,
            [],
          )
        })
  cache.set(content, { theme, id, answer })
  return answer
}
