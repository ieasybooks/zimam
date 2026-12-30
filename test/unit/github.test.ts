import { afterEach, describe, expect, it, vi } from 'vitest'

import { createGitHub, GitHubError } from '@/lib/github'

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } })

function answering(...responses: (() => Response | Promise<Response>)[]) {
  const fetch = vi.fn<typeof globalThis.fetch>()
  for (const response of responses) fetch.mockImplementationOnce(async () => response())
  vi.stubGlobal('fetch', fetch)
  return fetch
}

const hang = () => Promise.reject(new DOMException('The operation timed out.', 'TimeoutError'))
const limited = () => new Response('You have exceeded a secondary rate limit', { status: 403 })
const abuse = () => new Response('You have triggered an abuse detection mechanism', { status: 403 })
// GitHub's link from a list's page to the one after.
const next = (after: string) => ({
  link: `<https://api.github.com/repositories/1/activity?after=${after}>; rel="next"`,
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('createGitHub', () => {
  it('forgets the hourly allowance once its hour is over', async () => {
    const reset = Math.floor(Date.now() / 1000) + 60
    answering(() =>
      json({ data: {} }, 200, {
        'x-ratelimit-limit': '5000',
        'x-ratelimit-remaining': '3',
        'x-ratelimit-reset': String(reset),
      }),
    )
    const gh = createGitHub('t')
    await gh.query('{ viewer { login } }')
    expect(gh.rate()).toEqual({ limit: 5000, remaining: 3, resetAt: reset * 1000 })
    vi.spyOn(Date, 'now').mockReturnValue(reset * 1000)
    expect(gh.rate()).toBeNull()
  })

  it('gives up on a request GitHub leaves unanswered for 30 seconds', async () => {
    vi.useFakeTimers()
    // The environment's own timeout signal runs on real time, so it is given one on the fake clock.
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      const controller = new AbortController()
      setTimeout(() => controller.abort(new DOMException('The operation timed out.', 'TimeoutError')), ms)
      return controller.signal
    })
    // A request that never answers, until it is called off.
    const silent = vi.fn<typeof globalThis.fetch>(
      (_url, init) =>
        new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal?.reason))),
    )
    vi.stubGlobal('fetch', silent)
    const result = createGitHub('t')
      .query('{ ok }')
      .catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(29_000)
    expect(silent).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(2_000)
    // Given up on, then asked again after a second.
    expect(silent).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(2 * 32_000 + 4_000)
    expect(await result).toMatchObject({ kind: 'network' })
  })

  it('tries a failed request twice more, then reports the network', async () => {
    vi.useFakeTimers()
    const fetch = answering(hang, hang, hang)
    const result = createGitHub('t')
      .query('{ ok }')
      .catch((error: unknown) => error)
    await vi.runAllTimersAsync()
    expect(await result).toMatchObject({ kind: 'network' })
    expect(fetch).toHaveBeenCalledTimes(3)
  })

  it('pauses twice as long each time GitHub asks for a pause without saying how long', async () => {
    const now = 1_000_000
    vi.spyOn(Date, 'now').mockReturnValue(now)
    answering(limited, abuse, limited, () => json({ data: {} }), limited)
    const gh = createGitHub('t')
    const pauses: number[] = []
    for (let index = 0; index < 5; index++) {
      try {
        await gh.query('{ ok }')
      } catch (error) {
        pauses.push(((error as GitHubError).retryAt ?? 0) - now)
      }
    }
    // An answer in between starts the count again.
    expect(pauses).toEqual([30_000, 60_000, 120_000, 30_000])
  })

  it('comes back when GitHub says to', async () => {
    const now = 1_000_000
    vi.spyOn(Date, 'now').mockReturnValue(now)
    answering(() => new Response('slow down', { status: 429, headers: { 'retry-after': '90' } }))
    await expect(createGitHub('t').query('{ ok }')).rejects.toMatchObject({ kind: 'rate', retryAt: now + 90_000 })
  })

  it('takes any other refusal as the token being refused', async () => {
    answering(() => new Response('Resource protected by organization SAML enforcement', { status: 403 }))
    await expect(createGitHub('t').query('{ ok }')).rejects.toMatchObject({ kind: 'auth' })
  })

  it('returns the errors GitHub reports beside the data', async () => {
    const errors = [{ type: 'NOT_FOUND', path: ['nodes', 0], message: 'gone' }]
    answering(() => json({ data: { nodes: [null] }, errors }))
    expect(await createGitHub('t').request('{ nodes }')).toEqual({ data: { nodes: [null] }, errors })
  })
})

describe('requests at a time', () => {
  it('asks four at once, and lets what the reader waits on go before the others waiting', async () => {
    // Each answer waits until the test lets it go, and says which address it was for.
    const asked: string[] = []
    const answers: (() => void)[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof globalThis.fetch>(async (url) => {
        asked.push((url as string).replace('https://api.github.com', ''))
        await new Promise<void>((resolve) => answers.push(resolve))
        return json({})
      }),
    )
    const gh = createGitHub('t')
    const reads = ['/a', '/b', '/c', '/d', '/e'].map((path) => gh.rest(path))
    reads.push(gh.first().rest('/now'))
    await vi.waitFor(() => expect(asked).toEqual(['/a', '/b', '/c', '/d']))
    answers.shift()!()
    await vi.waitFor(() => expect(asked).toEqual(['/a', '/b', '/c', '/d', '/now']))
    answers.shift()!()
    await vi.waitFor(() => expect(asked.at(-1)).toBe('/e'))
    for (const answer of answers.splice(0)) answer()
    await Promise.all(reads)
  })

  it('reads files’ bytes four at once in a lane of their own, so other reads never wait behind a slow one', async () => {
    const asked: string[] = []
    const answers: (() => void)[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof globalThis.fetch>(async (url) => {
        asked.push((url as string).replace('https://api.github.com', ''))
        await new Promise<void>((resolve) => answers.push(resolve))
        return (url as string).includes('/f') ? new Response('x') : json({})
      }),
    )
    const gh = createGitHub('t')
    const files = ['/f1', '/f2', '/f3', '/f4', '/f5'].map((path) => gh.raw(path))
    const reads = ['/a', '/b'].map((path) => gh.rest(path))
    await vi.waitFor(() => expect(asked).toEqual(['/f1', '/f2', '/f3', '/f4', '/a', '/b']))
    for (const answer of answers.splice(0)) answer()
    await vi.waitFor(() => expect(asked.at(-1)).toBe('/f5'))
    for (const answer of answers.splice(0)) answer()
    await Promise.all([...files, ...reads])
  })
})

describe('raw', () => {
  it('reads a file’s bytes as GitHub gives them, given longer than other reads', async () => {
    const fetch = answering(() => new Response(new Uint8Array([137, 80, 78, 71])))
    const timeout = vi.spyOn(AbortSignal, 'timeout')
    const blob = await createGitHub('t').raw('/repos/o/r/git/blobs/abc')
    expect([...new Uint8Array(await blob.arrayBuffer())]).toEqual([137, 80, 78, 71])
    expect(fetch.mock.calls[0][0]).toBe('https://api.github.com/repos/o/r/git/blobs/abc')
    expect(fetch.mock.calls[0][1]?.headers).toMatchObject({ Accept: 'application/vnd.github.raw+json' })
    expect(timeout).toHaveBeenCalledWith(10 * 60_000)
  })

  it('says why GitHub refused', async () => {
    answering(() => new Response('Not Found', { status: 404 }))
    await expect(createGitHub('t').raw('/repos/o/r/git/blobs/abc')).rejects.toMatchObject({ kind: 'query' })
  })
})

describe('markdown', () => {
  it('asks GitHub to draw Markdown as its pages do, references linked in the repository, and gives the HTML', async () => {
    const fetch = answering(() => new Response('<h1>Guide</h1>', { headers: { 'Content-Type': 'text/html' } }))
    expect(await createGitHub('t').markdown('# Guide', 'acme/web')).toBe('<h1>Guide</h1>')
    const [url, init] = fetch.mock.calls[0]
    expect([url, init?.method, JSON.parse(init?.body as string)]).toEqual([
      'https://api.github.com/markdown',
      'POST',
      { text: '# Guide', mode: 'gfm', context: 'acme/web' },
    ])
  })
})

describe('restKept', () => {
  it('asks again with the last answer, and keeps it while GitHub says it’s unchanged', async () => {
    const fetch = answering(
      () => json([1], 200, { etag: '"a"' }),
      () => new Response(null, { status: 304 }),
      () => json([1, 2], 200, { etag: '"b"' }),
    )
    const gh = createGitHub('t')
    expect(await gh.restKept('/repos/acme/web/activity')).toEqual([1])
    expect(await gh.restKept('/repos/acme/web/activity')).toEqual([1])
    expect(await gh.restKept('/repos/acme/web/activity')).toEqual([1, 2])
    const headers = fetch.mock.calls.map(
      ([, init]) => (init?.headers as Record<string, string> | undefined)?.['If-None-Match'],
    )
    expect(headers).toEqual([undefined, '"a"', '"a"'])
    expect(fetch.mock.calls[0][1]?.cache).toBe('no-store')
  })

  it('reads the pages GitHub links the list to, up to those asked for, and keeps them all with the first', async () => {
    const fetch = answering(
      () => json([1, 2], 200, { etag: '"a"', ...next('p2') }),
      () => json([3], 200, next('p3')),
      () => json([4], 200),
      () => new Response(null, { status: 304 }),
      () => json([0, 1], 200, { etag: '"b"', ...next('p2') }),
    )
    const gh = createGitHub('t')
    expect(await gh.restKept('/repos/acme/web/activity', Infinity)).toEqual([1, 2, 3, 4])
    expect(await gh.restKept('/repos/acme/web/activity', Infinity)).toEqual([1, 2, 3, 4])
    expect(await gh.restKept('/repos/acme/web/activity')).toEqual([0, 1])
    expect(fetch.mock.calls.map(([url]) => (url as string).replace('https://api.github.com', ''))).toEqual([
      '/repos/acme/web/activity',
      '/repositories/1/activity?after=p2',
      '/repositories/1/activity?after=p3',
      '/repos/acme/web/activity',
      '/repos/acme/web/activity',
    ])
  })
  it('asks no page after once told to stop, and keeps nothing of that read', async () => {
    const stop = new AbortController()
    const fetch = answering(
      () => {
        stop.abort(new Error('stopped'))
        return json([1], 200, { etag: '"a"', ...next('p2') })
      },
      () => json([0], 200, { etag: '"b"' }),
    )
    const gh = createGitHub('t')
    await expect(gh.restKept('/repos/acme/web/activity', Infinity, stop.signal)).rejects.toThrow('stopped')
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(await gh.restKept('/repos/acme/web/activity')).toEqual([0])
    expect(fetch.mock.calls[1][1]?.headers).not.toHaveProperty('If-None-Match')
  })
})

describe('probe', () => {
  it('asks again with the last answer, and hears whether it changed', async () => {
    const fetch = answering(
      () => new Response('[]', { status: 200, headers: { etag: '"a"' } }),
      () => new Response(null, { status: 304 }),
      () => new Response('[1]', { status: 200, headers: { etag: '"b"' } }),
    )
    const gh = createGitHub('t')
    expect(await gh.probe('/orgs/acme/issues')).toBe('new')
    expect(await gh.probe('/orgs/acme/issues')).toBe('same')
    expect(await gh.probe('/orgs/acme/issues')).toBe('changed')
    const headers = fetch.mock.calls.map(
      ([, init]) => (init?.headers as Record<string, string> | undefined)?.['If-None-Match'],
    )
    expect(headers).toEqual([undefined, '"a"', '"a"'])
    expect(fetch.mock.calls[0][1]?.cache).toBe('no-store')
  })

  it("tells an address the token can't use from one that failed this time", async () => {
    answering(
      () => new Response('', { status: 404 }),
      () => new Response('', { status: 403 }),
      () => new Response('', { status: 403, headers: { 'retry-after': '60' } }),
      () => new Response('', { status: 502 }),
      () => Promise.reject(new TypeError('offline')),
    )
    const gh = createGitHub('t')
    const results = []
    for (let index = 0; index < 5; index++) results.push(await gh.probe('/orgs/acme/issues'))
    expect(results).toEqual(['unsupported', 'unsupported', 'failed', 'failed', 'failed'])
  })
})
