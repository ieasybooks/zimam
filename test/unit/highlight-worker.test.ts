import { describe, expect, it, vi } from 'vitest'

import type { Answer, Asked } from '@/lib/highlight'

// The worker as the page talks to it: a message in, an answer posted back.
const heard: ((event: { data: Asked }) => Promise<void>)[] = []
const answers: Answer[] = []
vi.stubGlobal('addEventListener', (_type: string, listener: (typeof heard)[number]) => heard.push(listener))
vi.stubGlobal('postMessage', (answer: Answer) => answers.push(answer))
await import('@/lib/highlight.worker')

async function colorOfFirst(asked: Omit<Asked, 'id' | 'text' | 'lang'>) {
  await heard[0]({ data: { id: 1, text: 'const paid = true', lang: 'typescript', ...asked } })
  const { colors, lines } = answers.pop()!
  return colors[lines![0][1]].toLowerCase()
}

describe('the highlighting worker', () => {
  it('colors code in Zimam’s own colors, which style.css sets for each theme', async () => {
    expect(await colorOfFirst({})).toBe('var(--shiki-token-keyword)')
  })

  it('colors code in another tool’s light and dark colors at once, for the page’s theme to pick from', async () => {
    const theme = { light: 'github-light-default', dark: 'github-dark-default' } as const
    expect(await colorOfFirst({ theme })).toBe('light-dark(#cf222e, #ff7b72)')
  })
})
