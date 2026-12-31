import { attachWarm, type WarmCache } from './warm'

const API = 'https://api.github.com'
const MAX_IN_FLIGHT = 4
const NETWORK_RETRIES = 2
// A request that hangs would hold up every sync after it, so it is given up on after this long.
const TIMEOUT = 30_000
// A file's bytes, as a video's, can take minutes to come on a slow connection.
const FILE_TIMEOUT = 10 * 60_000
// When GitHub asks for a pause without saying how long, each pause in a row is twice the last, up to the longest.
const FIRST_PAUSE = 30_000
const LONGEST_PAUSE = 15 * 60_000

export interface RateLimit {
  limit: number
  remaining: number
  resetAt: number
}

export type ErrorKind = 'auth' | 'rate' | 'network' | 'server' | 'query'

export class GitHubError extends Error {
  constructor(
    message: string,
    readonly kind: ErrorKind,
    readonly retryAt?: number,
  ) {
    super(message)
  }
}

/** A definitive 404 or GraphQL NOT_FOUND refusal (distinct from transient `{ data: null }` query errors). */
export class NotFoundError extends GitHubError {
  constructor(message = 'Not found') {
    super(message, 'query')
  }
}

/**
 * A resource- or org-scoped GraphQL FORBIDDEN refusal: keeps `kind: 'query'` so multi-source sync only flags the
 * denied source instead of disabling the entire token, while page caches still recognize it as a definitive refusal.
 */
export class ForbiddenError extends GitHubError {
  constructor(message = 'Forbidden') {
    super(message, 'query')
  }
}

/** Whether `error` is a definitive access/existence refusal (401/403, GraphQL FORBIDDEN, 404, or GraphQL NOT_FOUND). */
export const isDefinitiveRefusal = (error: unknown): boolean =>
  error instanceof NotFoundError ||
  error instanceof ForbiddenError ||
  (error instanceof GitHubError && error.kind === 'auth')

/** A problem GitHub reports beside the data it could give, such as one node it couldn't find. */
export interface QueryError {
  type?: string
  path?: (string | number)[]
  message: string
}

/** The data a query asked for, with the errors GitHub reported beside it. */
export interface Answer<T> {
  data: T
  errors: QueryError[]
}

/** What a conditional request found: no change, a change, no earlier answer to compare with, or nothing usable. */
export type Probe = 'same' | 'changed' | 'new' | 'unsupported' | 'failed'

export interface GitHub {
  query<T>(query: string, variables?: Record<string, unknown>): Promise<T>
  /** Like `query`, with the errors GitHub reported beside the data. */
  request<T>(query: string, variables?: Record<string, unknown>): Promise<Answer<T>>
  /**
   * Asks a REST address whether its answer changed since this client last asked. GitHub doesn't count an unchanged
   * answer against any limit, and none of these count against the GraphQL points the rest of the sync spends.
   */
  probe(path: string): Promise<Probe>
  /** Reads a REST address. GitHub counts these against its REST allowance, apart from the GraphQL points. */
  rest<T>(path: string): Promise<T>
  /** Reads a file's bytes from a REST address, as `rest` does: a blob's, or a file's at a commit. */
  raw(path: string): Promise<Blob>
  /** Markdown as GitHub draws it on its pages, its references linked in `repo`: one REST request. */
  markdown(text: string, repo: string): Promise<string>
  /**
   * Reads a REST list as `rest` does, and the next pages GitHub links it to, up to `pages` in all, asking whether it
   * changed since this client last read it: an unchanged one comes from that read, and GitHub doesn't count it against
   * any limit. Only the first page is asked so, as of a list whose news comes first: unchanged, so are the pages after.
   * Once `stop` is aborted, no page after is asked, and the read fails for its reason.
   */
  restKept<T>(path: string, pages?: number, stop?: AbortSignal): Promise<T[]>
  /** The token's classic OAuth scopes, or null for fine-grained tokens, which report none. */
  scopes(): string[] | null
  /** The hourly allowance as of the last answer, or null before the first and once that hour is over. */
  rate(): RateLimit | null
  /** The same client, whose requests go ahead of those waiting for their turn: for what the reader waits on. */
  first(): GitHub
}

export interface GitHubOptions {
  /** Workspace-scoped warm cache for persisting conditional ETags and immutable Git reads. */
  warm?: WarmCache
}

interface ProbeControl {
  commit(): Promise<void>
  discard(): void
}

const probeControls = new WeakMap<GitHub, ProbeControl>()
const unchangedPathsFor = new WeakMap<GitHub, Set<string>>()
const keptFor = new WeakMap<GitHub, Map<string, { etag: string }>>()

/**
 * Persists ETags gathered by `probe()` to the warm cache once the caller has finished consuming and saving the changes
 * those probes signaled. Prevents a crash or failed search from persisting an advanced ETag ahead of the watermark.
 */
export function commitProbes(gh: GitHub): Promise<void> {
  return probeControls.get(gh)?.commit() ?? Promise.resolve()
}

/** Reverts uncommitted in-memory probe ETags after a failed or aborted sync so the next tick sees the change again. */
export function discardProbes(gh: GitHub): void {
  probeControls.get(gh)?.discard()
}

/** Whether the client's most recent `restKept` read of `path` answered 304 Not Modified. */
export function wasKeptUnchanged(gh: GitHub, path: string): boolean {
  return unchangedPathsFor.get(gh)?.has(path) ?? false
}

/** The ETag validator held by `gh` for its most recent `restKept` read of `path`, if any. */
export function keptEtag(gh: GitHub, path: string): string | undefined {
  return keptFor.get(gh)?.get(path)?.etag
}

export function createGitHub(token: string, options: GitHubOptions = {}): GitHub {
  const { warm } = options
  let scopes: string[] | null = null
  let rate: RateLimit | null = null
  // Pauses GitHub asked for in a row without saying how long.
  let strikes = 0
  const etags = new Map<string, string>()
  // Last ETags persisted alongside a completed sync, and newly observed ETags awaiting commit.
  const committedEtags = new Map<string, string>()
  const pendingProbes = new Map<string, string | null>()
  const kept = new Map<string, { etag: string; body: unknown; pages: number }>()
  const unchangedPaths = new Set<string>()
  warm?.onClear(() => {
    etags.clear()
    committedEtags.clear()
    pendingProbes.clear()
    kept.clear()
    unchangedPaths.clear()
  })
  const slot = lane(MAX_IN_FLIGHT)
  // Files' bytes go in a lane of their own: a video can take minutes, and syncs and texts won't wait for it.
  const fileSlot = lane(MAX_IN_FLIGHT)

  const probeControl: ProbeControl = {
    async commit() {
      if (!pendingProbes.size) return
      const entries = [...pendingProbes]
      pendingProbes.clear()
      const writes: { name: string; value: string }[] = []
      const removals: string[] = []
      for (const [path, etag] of entries) {
        if (etag === null) {
          committedEtags.delete(path)
          removals.push(path)
        } else {
          committedEtags.set(path, etag)
          writes.push({ name: `etag:${path}`, value: etag })
        }
      }
      if (!warm) return
      const gen = warm.generation()
      await Promise.all([
        writes.length ? warm.setMany('http', writes, gen) : Promise.resolve(),
        ...removals.map((path) => warm.remove('http', `etag:${path}`)),
      ])
    },
    discard() {
      for (const path of pendingProbes.keys()) {
        const committed = committedEtags.get(path)
        if (committed !== undefined) etags.set(path, committed)
        else etags.delete(path)
      }
      pendingProbes.clear()
    },
  }

  function request<T>(text: string, variables: Record<string, unknown>, first: boolean): Promise<Answer<T>> {
    return slot(() => send<T>(text, variables), first)
  }

  /**
   * Asks GitHub, and tries again twice when the network fails. Gives a good answer, parsed, or throws why GitHub said
   * no. The body is read under the same time limit, since it can stall too.
   */
  async function ask(
    path: string,
    init: {
      method?: string
      headers: Record<string, string>
      body?: string
      cache?: RequestCache
      /** What the answer is, when it isn't JSON: a file's bytes, or text. */
      answer?: 'bytes' | 'text'
    },
    attempt = 0,
  ): Promise<{ response: Response; body: unknown }> {
    let response: Response
    let body: unknown
    const { answer, ...sent } = init
    try {
      response = await fetch(`${API}${path}`, {
        ...sent,
        headers: { Authorization: `bearer ${token}`, ...init.headers },
        signal: AbortSignal.timeout(answer === 'bytes' ? FILE_TIMEOUT : TIMEOUT),
      })
      readHeaders(response.headers)
      // Not modified, to a read that asked: no body.
      if (response.status === 304) return { response, body: undefined }
      body = await (!response.ok || answer === 'text'
        ? response.text()
        : answer === 'bytes'
          ? response.blob()
          : response.json())
    } catch {
      if (attempt >= NETWORK_RETRIES) throw new GitHubError('network', 'network')
      await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** attempt))
      return ask(path, init, attempt + 1)
    }
    if (!response.ok) throw refusal(response, String(body))
    return { response, body }
  }

  /** Why GitHub said no. `message`: what it said, where its limits only say so in words. */
  function refusal(response: Response, message: string): GitHubError {
    if (response.status === 401) return new GitHubError('Bad credentials', 'auth')
    if (response.status === 403 || response.status === 429) {
      // GitHub's secondary limits once called themselves abuse detection, and some answers still do.
      const limited = response.status === 429 || retryTime(response) || /rate limit|abuse/i.test(message)
      // Any other 403 is the token being refused, such as by an organization's SAML single sign-on.
      return limited ? rateLimited('Rate limited', response) : new GitHubError('Forbidden', 'auth')
    }
    if (response.status === 404) return new NotFoundError('Not found')
    return new GitHubError(`GitHub answered ${response.status}`, 'server')
  }

  async function send<T>(text: string, variables: Record<string, unknown>): Promise<Answer<T>> {
    const { response, body } = await ask('/graphql', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: text, variables }),
    })
    const { data, errors = [] } = (body ?? {}) as { data?: T | null; errors?: QueryError[] }
    const limit = errors.find((error) => error.type === 'RATE_LIMITED')
    if (limit) throw rateLimited(limit.message, response)
    if (!data) {
      const forbidden = errors.find((error) => error.type === 'FORBIDDEN')
      if (forbidden) throw new ForbiddenError(forbidden.message)
      const missing = errors.find((error) => error.type === 'NOT_FOUND')
      if (missing) throw new NotFoundError(missing.message)
      throw new GitHubError(errors[0]?.message ?? 'Empty answer', 'query')
    }
    strikes = 0
    return { data, errors }
  }

  async function probe(path: string, first: boolean): Promise<Probe> {
    return slot(async () => {
      const gen = warm?.generation()
      let etag = etags.get(path)
      if (etag === undefined && warm) {
        const stored = await warm.get<string>('http', `etag:${path}`)
        if (stored && warm.generation() === gen) {
          etag = stored
          etags.set(path, stored)
          committedEtags.set(path, stored)
        }
      }
      let response: Response
      try {
        response = await fetch(`${API}${path}`, {
          headers: {
            Authorization: `bearer ${token}`,
            Accept: 'application/vnd.github+json',
            ...(etag && { 'If-None-Match': etag }),
          },
          // The browser's own cache would answer for GitHub instead of passing its "not modified" on.
          cache: 'no-store',
          signal: AbortSignal.timeout(TIMEOUT),
        })
        void response.body?.cancel().catch(() => {})
      } catch {
        return 'failed'
      }
      if (response.status === 304) return 'same'
      if (response.ok) {
        const next = response.headers.get('etag')
        if (!warm || warm.generation() === gen) {
          if (next) {
            etags.set(path, next)
            pendingProbes.set(path, next)
          } else {
            etags.delete(path)
            pendingProbes.set(path, null)
          }
        }
        return etag && next ? 'changed' : 'new'
      }
      // These say the address won't work for this token, such as an organization it isn't a member of.
      const limited = retryTime(response) !== null || response.headers.get('x-ratelimit-remaining') === '0'
      if ([404, 410, 422].includes(response.status) || (response.status === 403 && !limited)) return 'unsupported'
      return 'failed'
    }, first)
  }

  function rest<T>(path: string, first: boolean): Promise<T> {
    return slot(async () => {
      const { body } = await ask(path, { headers: { Accept: 'application/vnd.github+json' } })
      strikes = 0
      return body as T
    }, first)
  }

  function raw(path: string, first: boolean): Promise<Blob> {
    return fileSlot(async () => {
      const { body } = await ask(path, { headers: { Accept: 'application/vnd.github.raw+json' }, answer: 'bytes' })
      strikes = 0
      return body as Blob
    }, first)
  }

  function markdown(text: string, repo: string, first: boolean): Promise<string> {
    return slot(async () => {
      const { body } = await ask('/markdown', {
        method: 'POST',
        headers: { Accept: 'application/vnd.github+json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, mode: 'gfm', context: repo }),
        answer: 'text',
      })
      strikes = 0
      return body as string
    }, first)
  }

  function restKept<T>(path: string, pages: number, stop: AbortSignal | undefined, first: boolean): Promise<T[]> {
    return slot(async () => {
      const gen = warm?.generation()
      let last = kept.get(path)
      if (!last && warm) {
        const stored = await warm.get<{ etag: string; body: unknown; pages?: number }>('http', `kept:${path}`)
        if (stored && warm.generation() === gen) {
          last = { etag: stored.etag, body: stored.body, pages: stored.pages ?? 1 }
          kept.set(path, last)
        }
      }
      // Only reuse a kept answer when it read at least as many pages as asked for now.
      const usable = last && (last.pages >= pages || last.pages === Infinity) ? last : undefined
      const headers: Record<string, string> = { Accept: 'application/vnd.github+json' }
      if (usable) headers['If-None-Match'] = usable.etag
      // The browser's own cache would answer for GitHub instead of passing its "not modified" on.
      const answer = await ask(path, { headers, cache: 'no-store' })
      strikes = 0
      if (answer.response.status === 304 && usable) {
        if (!warm || warm.generation() === gen) unchangedPaths.add(path)
        return usable.body as T[]
      }
      unchangedPaths.delete(path)
      const list = [...(answer.body as T[])]
      let next = nextPage(answer.response)
      for (let read = 1; next && read < pages; read++) {
        stop?.throwIfAborted()
        const page = await ask(next, { headers: { Accept: 'application/vnd.github+json' }, cache: 'no-store' })
        list.push(...(page.body as T[]))
        next = nextPage(page.response)
      }
      if (!warm || warm.generation() === gen) {
        const etag = answer.response.headers.get('etag')
        if (etag) {
          // Store a finite sentinel for Infinity since JSON/IDB preserves Infinity, or keep exact number.
          const saved = { etag, body: list, pages: next ? pages : Infinity }
          kept.set(path, saved)
          void warm?.set('http', `kept:${path}`, saved, undefined, gen)
        } else {
          kept.delete(path)
          void warm?.remove('http', `kept:${path}`)
        }
      }
      return list
    }, first)
  }

  function readHeaders(headers: Headers) {
    const oauthScopes = headers.get('x-oauth-scopes')
    if (oauthScopes !== null)
      scopes = oauthScopes
        .split(',')
        .map((scope) => scope.trim())
        .filter(Boolean)
    const limit = Number(headers.get('x-ratelimit-limit'))
    const remaining = headers.get('x-ratelimit-remaining')
    const reset = Number(headers.get('x-ratelimit-reset'))
    if (limit && remaining !== null && reset) rate = { limit, remaining: Number(remaining), resetAt: reset * 1000 }
  }

  function rateLimited(message: string, response: Response): GitHubError {
    const at = retryTime(response)
    if (at) return new GitHubError(message, 'rate', at)
    const pause = Math.min(FIRST_PAUSE * 2 ** strikes, LONGEST_PAUSE)
    strikes++
    return new GitHubError(message, 'rate', Date.now() + pause)
  }

  const client = (first: boolean): GitHub => ({
    query: async (text, variables = {}) => (await request<never>(text, variables, first)).data,
    request: (text, variables = {}) => request(text, variables, first),
    probe: (path) => probe(path, first),
    rest: (path) => rest(path, first),
    raw: (path) => raw(path, first),
    markdown: (text, repo) => markdown(text, repo, first),
    restKept: (path, pages = 1, stop) => restKept(path, pages, stop, first),
    scopes: () => scopes,
    // Once the hour it describes is over, the allowance is full again whatever it said.
    rate: () => (rate && Date.now() < rate.resetAt ? rate : null),
    first: () => ahead,
  })
  const ahead = client(true)
  const normal = client(false)
  probeControls.set(normal, probeControl)
  probeControls.set(ahead, probeControl)
  unchangedPathsFor.set(normal, unchangedPaths)
  unchangedPathsFor.set(ahead, unchangedPaths)
  keptFor.set(normal, kept)
  keptFor.set(ahead, kept)
  if (warm) {
    attachWarm(normal, warm)
    attachWarm(ahead, warm)
  }
  return normal
}

/**
 * Runs tasks `most` at a time, and those waiting in turn: the reader's first, the others after. Each GitHub request
 * takes a slot, so a sync's burst of them doesn't trip GitHub's limits on requests at once.
 */
function lane(most: number) {
  let inFlight = 0
  const waiting = { first: [] as (() => void)[], rest: [] as (() => void)[] }
  return async function slot<T>(task: () => Promise<T>, first: boolean): Promise<T> {
    if (inFlight < most) inFlight++
    else await new Promise<void>((resolve) => waiting[first ? 'first' : 'rest'].push(resolve))
    try {
      return await task()
    } finally {
      const next = waiting.first.shift() ?? waiting.rest.shift()
      if (next) next()
      else inFlight--
    }
  }
}

// The address of a list's next page, as GitHub links an answer to it, or null after the last.
function nextPage(response: Response): string | null {
  const next = /<([^>]+)>;\s*rel="next"/.exec(response.headers.get('link') ?? '')?.[1]
  return next?.startsWith(API) ? next.slice(API.length) : null
}

// GitHub says when to come back: Retry-After for its secondary limits, X-RateLimit-Reset for the hourly one.
function retryTime(response: Response): number | null {
  const after = Number(response.headers.get('retry-after'))
  if (after) return Date.now() + after * 1000
  const reset = Number(response.headers.get('x-ratelimit-reset'))
  if (response.headers.get('x-ratelimit-remaining') === '0' && reset) return reset * 1000
  return null
}
