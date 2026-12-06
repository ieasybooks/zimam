import { describe, expect, it, vi } from 'vitest'

import { languageOf, tokenize, type Answer, type Asked } from '@/lib/highlight'

// A worker that keeps what it's asked, and answers as it's told.
const asked: Asked[] = []
let hear: (answer: Answer) => void = () => {}
vi.stubGlobal(
  'Worker',
  class {
    addEventListener(type: string, listener: (event: { data: Answer }) => void) {
      if (type === 'message') hear = (answer) => listener({ data: answer })
    }
    postMessage(message: Asked) {
      asked.push(message)
    }
  },
)

describe('the language of a file', () => {
  it('goes by its name, then its extension', () => {
    expect(languageOf('src/app.ts')).toBe('typescript')
    expect(languageOf('docker/Dockerfile')).toBe('docker')
    expect(languageOf('README')).toBeNull()
  })

  it('is none for a name or extension that is also a name every object has', () => {
    for (const path of ['constructor', 'lib/toString', 'a.constructor', 'b.hasOwnProperty', '__proto__', 'c.valueOf'])
      expect(languageOf(path)).toBeNull()
  })
})

describe('a text’s tokens', () => {
  it('are asked for again in another code theme, and not again in the same', () => {
    const content = { text: 'const paid = true' }
    for (const theme of ['zimam', 'github', 'github', 'zimam'] as const) void tokenize(content, 'typescript', theme)
    expect(asked.splice(0).map((each) => each.theme)).toEqual([
      undefined,
      { light: 'github-light-default', dark: 'github-dark-default' },
      undefined,
    ])
  })

  it('are asked for again when the worker couldn’t give them, unless they were asked for again since', async () => {
    const content = { text: 'const paid = true' }
    const failing = tokenize(content, 'typescript', 'github')
    const [first] = asked.splice(0)
    void tokenize(content, 'typescript', 'zimam')
    hear({ id: first.id, colors: [], lines: null, failed: true })
    expect(await failing).toBeNull()
    void tokenize(content, 'typescript', 'zimam')
    expect(asked.splice(0)).toHaveLength(1)

    const again = { text: 'const paid = false' }
    const answer = tokenize(again, 'typescript', 'github')
    hear({ id: asked.splice(0)[0].id, colors: [], lines: null, failed: true })
    expect(await answer).toBeNull()
    void tokenize(again, 'typescript', 'github')
    expect(asked.splice(0)).toHaveLength(1)
  })
})
