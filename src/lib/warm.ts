// What a workspace keeps warm across navigations and reloads: conditional HTTP answers, immutable Git objects, and
// recent page snapshots shown at once while GitHub is asked for news. Everything is scoped to one workspace and one
// token's fingerprint, bounded in memory and in IndexedDB, and dropped when the workspace resets or goes.
//
// IndexedDB splits lightweight metadata (`meta`) from raw payloads (`values`) so startup token pruning, LRU eviction,
// and lazy `touchedAt` updates never deserialize or re-write multi-megabyte cached blobs and snapshots.
import type { GitHub } from './github'

export type WarmKind = 'http' | 'git' | 'view'

/** A full Git SHA-1 or SHA-256 object ID: only these are immutable, never a branch name. */
const FULL_OID = /^[0-9a-f]{40,64}$/i
export const isImmutableOid = (value: string | null | undefined): value is string => !!value && FULL_OID.test(value)

/**
 * A non-reversible fingerprint of a token, so cached data and ETags stay isolated when a workspace's token changes
 * without ever storing the token itself.
 */
export function tokenFingerprint(token: string): string {
  const hash = (seedA: number, seedB: number) => {
    let a = seedA
    let b = seedB
    for (let index = 0; index < token.length; index++) {
      const code = token.charCodeAt(index)
      a = Math.imul(a ^ code, 2654435761)
      b = Math.imul(b ^ code, 1597334677)
    }
    a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909)
    b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909)
    return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36)
  }
  return `${hash(0xdeadbeef, 0x41c6ce57)}-${hash(0x9e3779b9, 0x85ebca6b)}`
}

export interface WarmLimits {
  entries: number
  bytes: number
}

// Per-kind bounds in IndexedDB and in memory. Immutable Git blobs get the largest share; views and HTTP caches stay
// nimble so eviction is cheap and storage never grows without bound.
export const IDB_LIMITS: Record<WarmKind, WarmLimits> = {
  http: { entries: 300, bytes: 4 * 1024 * 1024 },
  git: { entries: 2500, bytes: 40 * 1024 * 1024 },
  view: { entries: 400, bytes: 20 * 1024 * 1024 },
}
export const MEM_LIMITS: Record<WarmKind, WarmLimits> = {
  http: { entries: 250, bytes: 2 * 1024 * 1024 },
  git: { entries: 600, bytes: 16 * 1024 * 1024 },
  view: { entries: 150, bytes: 8 * 1024 * 1024 },
}
// A touch on a recent read needn't write to IndexedDB every time.
const TOUCH_EVERY = 60_000
const EVICT_DELAY = 2000

/** Lightweight index row (~100 bytes), kept separate from the payload so scans and touches stay O(metadata). */
interface MetaRow {
  /** Storage key: `${scope}\0${kind}\0${name}`. */
  key: string
  ws: string
  scope: string
  kind: WarmKind
  touchedAt: number
  bytes: number
}

/** Raw payload row, read only on an actual cache lookup for that specific key. */
interface ValueRow {
  key: string
  value: unknown
}

const DB_NAME = 'zimam-warm'
const DB_VERSION = 2
const META_STORE = 'meta'
const VALUE_STORE = 'values'
const CHANNEL = 'zimam-warm'
const epochKey = (ws: string) => `__epoch__\0${ws}`

let database: Promise<IDBDatabase | null> | null = null
let blocked = false

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined' || blocked) return Promise.resolve(null)
  database ??= new Promise((resolve) => {
    let settled = false
    const finish = (db: IDBDatabase | null) => {
      if (settled) return
      settled = true
      resolve(db)
    }
    try {
      const request = indexedDB.open(DB_NAME, DB_VERSION)
      request.addEventListener('upgradeneeded', () => {
        const db = request.result
        // Drop the legacy v1 single-store layout; the warm cache rebuilds cleanly from GitHub.
        if (db.objectStoreNames.contains('entries')) db.deleteObjectStore('entries')
        if (!db.objectStoreNames.contains(META_STORE)) {
          const meta = db.createObjectStore(META_STORE, { keyPath: 'key' })
          meta.createIndex('byWs', 'ws')
          meta.createIndex('byKindLru', ['kind', 'touchedAt'])
        }
        if (!db.objectStoreNames.contains(VALUE_STORE)) db.createObjectStore(VALUE_STORE, { keyPath: 'key' })
      })
      request.addEventListener('success', () => {
        blocked = false
        const db = request.result
        db.addEventListener('versionchange', () => {
          db.close()
          database = null
        })
        database = Promise.resolve(db)
        finish(db)
      })
      request.addEventListener('blocked', () => {
        // Keep returning null without queuing duplicate opens until the pending upgrade finishes.
        blocked = true
        finish(null)
      })
      request.addEventListener('error', () => {
        blocked = false
        database = null
        finish(null)
      })
    } catch {
      blocked = false
      database = null
      finish(null)
    }
  })
  return database
}

async function runMeta<T>(mode: IDBTransactionMode, action: (meta: IDBObjectStore) => () => T): Promise<T | null> {
  const db = await openDb()
  if (!db) return null
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(META_STORE, mode)
      const read = action(tx.objectStore(META_STORE))
      tx.addEventListener('complete', () => resolve(read()))
      tx.addEventListener('abort', () => resolve(null))
      tx.addEventListener('error', () => resolve(null))
    } catch {
      resolve(null)
    }
  })
}

async function runBoth<T>(
  mode: IDBTransactionMode,
  action: (meta: IDBObjectStore, values: IDBObjectStore) => () => T,
): Promise<T | null> {
  const db = await openDb()
  if (!db) return null
  return new Promise((resolve) => {
    try {
      const tx = db.transaction([META_STORE, VALUE_STORE], mode)
      const read = action(tx.objectStore(META_STORE), tx.objectStore(VALUE_STORE))
      tx.addEventListener('complete', () => resolve(read()))
      tx.addEventListener('abort', () => resolve(null))
      tx.addEventListener('error', () => resolve(null))
    } catch {
      resolve(null)
    }
  })
}

/** Rough byte size of a stored value, for bounded LRU eviction. */
function estimateBytes(value: unknown, seen = 0): number {
  if (seen > 8 || value === null || value === undefined) return 8
  if (typeof value === 'string') return value.length * 2 + 16
  if (typeof value === 'number' || typeof value === 'boolean') return 8
  if (value instanceof Uint8Array) return value.byteLength + 32
  if (value instanceof ArrayBuffer) return value.byteLength + 32
  if (Array.isArray(value)) {
    let total = 24
    for (let index = 0; index < value.length; index++) total += estimateBytes(value[index], seen + 1)
    return total
  }
  if (typeof value === 'object') {
    let total = 32
    for (const [k, v] of Object.entries(value)) total += k.length * 2 + estimateBytes(v, seen + 1)
    return total
  }
  return 16
}

/** Makes a value safe for IndexedDB structured clone and L1 storage, stripping Vue reactive proxies. */
function plain<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value
  if (value instanceof Uint8Array || value instanceof ArrayBuffer) return value
  if (Array.isArray(value)) return value.map((item) => plain(item)) as T
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(value)) if (v !== undefined) out[k] = plain(v)
  return out as T
}

interface MemBucket {
  map: Map<string, { value: unknown; bytes: number }>
  bytes: number
}

function lruSet(bucket: MemBucket, key: string, value: unknown, bytes: number, limit: WarmLimits) {
  const existing = bucket.map.get(key)
  if (existing) {
    bucket.bytes -= existing.bytes
    bucket.map.delete(key)
  }
  // Never keep a single huge value (e.g. a 2 MiB image) in L1 if it exceeds half the L1 byte budget; IDB still holds it.
  if (bytes > limit.bytes / 2) return
  bucket.map.set(key, { value, bytes })
  bucket.bytes += bytes
  while (bucket.map.size > limit.entries || bucket.bytes > limit.bytes) {
    const oldest = bucket.map.entries().next().value
    if (oldest === undefined) break
    bucket.bytes -= oldest[1].bytes
    bucket.map.delete(oldest[0])
  }
}

function lruDelete(bucket: MemBucket, key: string) {
  const existing = bucket.map.get(key)
  if (!existing) return
  bucket.bytes -= existing.bytes
  bucket.map.delete(key)
}

export interface WarmCache {
  readonly ws: string
  readonly scope: string
  /** Synchronous L1 lookup: returns undefined on miss. */
  peek(kind: WarmKind, name: string): unknown
  /** L1, then L2 IndexedDB lookup: returns undefined on miss. */
  get<T>(kind: WarmKind, name: string): Promise<T | undefined>
  /** Reads many keys in a single IndexedDB readonly transaction, returning found entries by `name`. */
  getMany<T>(kind: WarmKind, names: readonly string[]): Promise<Map<string, T>>
  /** Writes to L1 immediately and persists to L2 IndexedDB asynchronously. Pass `expectedGen` to drop stale writes after a clear, and `shouldReplace` for atomic cross-tab ordering. */
  set(
    kind: WarmKind,
    name: string,
    value: unknown,
    bytes?: number,
    expectedGen?: number,
    shouldReplace?: (existing: unknown) => boolean,
  ): Promise<void>
  /** Writes several entries in one IndexedDB transaction. Pass `expectedGen` to drop stale writes after a clear. */
  setMany(
    kind: WarmKind,
    entries: readonly { name: string; value: unknown; bytes?: number }[],
    expectedGen?: number,
  ): Promise<void>
  /** Removes an entry from both L1 and L2 and notifies peer tabs. Pass `shouldRemove` for atomic conditional purges. */
  remove(kind: WarmKind, name: string, shouldRemove?: (existing: unknown) => boolean): Promise<void>
  /** Coalesces concurrent identical in-flight reads for this workspace. */
  dedupe<T>(key: string, load: () => Promise<T>): Promise<T>
  /** Monotonic counter incremented on every workspace clear/close so in-flight fetches don't repopulate stale data. */
  generation(): number
  /** Registers a listener invoked whenever this workspace's cache is wiped (e.g. cross-tab reset/delete) or closed. */
  onClear(listener: () => void): () => void
  /** Registers a listener invoked when a key is definitively removed (`fromPeer` is true for peer handles/tabs). */
  onRemove(listener: (kind: WarmKind, name: string, fromPeer: boolean) => void): () => void
  /** Clears L1 memory, notifies clear listeners, and closes its cross-tab listener. */
  close(): void
}

function touchMetas(metas: MetaRow[], now: number) {
  if (!metas.length) return
  void runMeta('readwrite', (store) => {
    for (const row of metas) store.put({ ...row, touchedAt: now })
    return () => true
  })
}

function readEpoch(ws: string, onRead?: (epoch: number) => void): Promise<number> {
  return runBoth('readonly', (_metaStore, valueStore) => {
    const req = valueStore.get(epochKey(ws)) as IDBRequest<ValueRow | undefined>
    let value = 0
    req.addEventListener('success', () => {
      value = (req.result?.value as number | undefined) ?? 0
      onRead?.(value)
    })
    return () => value
  }).then((result) => result ?? 0)
}

interface BroadcastPayload {
  clearWs?: string
  epoch?: number
  removeKey?: { ws: string; scope: string; kind: WarmKind; name: string }
  from?: string
}

// Coordinates workspace wipes and definitive key removals across tabs and same-tab handles without duplicate echoes.
const TAB_ID = Math.random().toString(36).slice(2)
let lastMonotonic = 0
/** Monotonic millisecond timestamp (cross-tab comparable via timeOrigin+now, strictly increasing within a tab). */
export function monotonicNow(): number {
  const now = performance.timeOrigin + performance.now()
  lastMonotonic = now > lastMonotonic ? now : lastMonotonic + 0.001
  return lastMonotonic
}
const activeCaches = new Set<{
  ws: string
  scope: string
  clear: (nextEpoch?: number) => void
  evictKey: (kind: WarmKind, name: string, fromPeer: boolean, shouldRemove?: (existing: unknown) => boolean) => boolean
}>()
// Workspaces currently running `deleteWarm(ws)` so concurrent IDB reads cannot repopulate L1 before rows are deleted.
const deleting = new Map<string, number>()

/**
 * Opens a workspace's warm cache, isolated by workspace ID and token fingerprint. Persisted data from an earlier token
 * on the same workspace is pruned asynchronously via metadata-only scan so stale credentials leave nothing behind.
 */
export function openWarm(ws: string, token: string): WarmCache {
  const scope = `${ws}:${tokenFingerprint(token)}`
  const mem: Record<WarmKind, MemBucket> = {
    http: { map: new Map(), bytes: 0 },
    git: { map: new Map(), bytes: 0 },
    view: { map: new Map(), bytes: 0 },
  }
  const inFlight = new Map<string, Promise<unknown>>()
  const keyVer = new Map<string, number>()
  let activeReads = 0
  const clearListeners = new Set<() => void>()
  const removeListeners = new Set<(kind: WarmKind, name: string, fromPeer: boolean) => void>()
  const keyOf = (kind: WarmKind, name: string) => `${scope}\0${kind}\0${name}`
  const bumpKey = (key: string) => {
    if (activeReads > 0) keyVer.set(key, (keyVer.get(key) ?? 0) + 1)
  }
  let closed = false
  let gen = 0
  let resetGen = 0
  // Persisted workspace epoch recorded per `gen` by the initial `readEpoch` tx (queued FIFO ahead of all writes).
  const genEpochs = new Map<number, number>()
  void readEpoch(ws, (ep) => {
    if (!genEpochs.has(0)) genEpochs.set(0, ep)
  })
  let opSeq = 0
  const latestOp = new Map<string, number>()
  const evictTimers: Partial<Record<WarmKind, ReturnType<typeof setTimeout>>> = {}

  function evictLocalKey(
    kind: WarmKind,
    name: string,
    fromPeer: boolean,
    shouldRemove?: (existing: unknown) => boolean,
  ): boolean {
    if (shouldRemove) {
      const cur = mem[kind].map.get(name)?.value
      if (cur === undefined || !shouldRemove(cur)) return false
    }
    const key = keyOf(kind, name)
    bumpKey(key)
    if (fromPeer) latestOp.delete(key)
    lruDelete(mem[kind], name)
    for (const listener of removeListeners) listener(kind, name, fromPeer)
    return true
  }

  let channel: BroadcastChannel | null = null
  if ('BroadcastChannel' in globalThis) {
    channel = new BroadcastChannel(CHANNEL)
    channel.addEventListener('message', (event: MessageEvent<BroadcastPayload>) => {
      const msg = event.data
      if (!msg || msg.from === TAB_ID) return
      if (msg.clearWs === ws) clearMem(msg.epoch, true)
      else if (msg.removeKey && msg.removeKey.ws === ws && msg.removeKey.scope === scope)
        evictLocalKey(msg.removeKey.kind, msg.removeKey.name, true)
    })
  }
  const handle = { ws, scope, clear: (nextEpoch?: number) => clearMem(nextEpoch, true), evictKey: evictLocalKey }
  activeCaches.add(handle)

  function clearMem(nextEpoch?: number, isReset = true) {
    gen++
    if (isReset) {
      resetGen++
      const targetGen = gen
      genEpochs.clear()
      if (nextEpoch !== undefined) {
        genEpochs.set(targetGen, nextEpoch)
      } else {
        void readEpoch(ws, (ep) => {
          if (gen === targetGen && !genEpochs.has(targetGen)) genEpochs.set(targetGen, ep)
        })
      }
    }
    for (const kind of ['http', 'git', 'view'] as const) {
      mem[kind].map.clear()
      mem[kind].bytes = 0
    }
    inFlight.clear()
    keyVer.clear()
    for (const listener of clearListeners) listener()
  }

  function scheduleEvict(kind: WarmKind) {
    if (closed || evictTimers[kind]) return
    evictTimers[kind] = setTimeout(() => {
      delete evictTimers[kind]
      if (!closed) void evictWarm(kind)
    }, EVICT_DELAY)
  }

  // Drop records left by an earlier token on this workspace (reads only tiny metadata rows) and schedule a lazy
  // eviction check in case a previous tab closed before its eviction timer ran.
  void pruneOtherTokens(ws, scope)
  for (const kind of ['http', 'git', 'view'] as const) scheduleEvict(kind)

  const warm: WarmCache = {
    ws,
    scope,

    peek(kind: WarmKind, name: string): unknown {
      const bucket = mem[kind]
      const entry = bucket.map.get(name)
      if (!entry) return undefined
      // Refresh LRU order.
      bucket.map.delete(name)
      bucket.map.set(name, entry)
      return entry.value
    },

    async get<T>(kind: WarmKind, name: string): Promise<T | undefined> {
      const hit = warm.peek(kind, name) as T | undefined
      if (hit !== undefined) return hit
      if (closed || deleting.has(ws)) return undefined
      const startGen = gen
      const key = keyOf(kind, name)
      const startVer = keyVer.get(key) ?? 0
      activeReads++
      try {
        const read = await runBoth('readonly', (metaStore, valueStore) => {
          const metaReq = metaStore.get(key) as IDBRequest<MetaRow | undefined>
          const valueReq = valueStore.get(key) as IDBRequest<ValueRow | undefined>
          return () => ({ meta: metaReq.result, value: valueReq.result })
        })
        if (closed || deleting.has(ws) || gen !== startGen) return undefined
        // If a concurrent set()/remove() touched this key while IndexedDB was reading, never resurrect stale data in L1.
        if ((keyVer.get(key) ?? 0) !== startVer) return warm.peek(kind, name) as T | undefined
        if (!read?.meta || !read.value) return undefined
        lruSet(mem[kind], name, read.value.value, read.meta.bytes || estimateBytes(read.value.value), MEM_LIMITS[kind])
        const now = Date.now()
        if (now - read.meta.touchedAt >= TOUCH_EVERY) touchMetas([read.meta], now)
        return read.value.value as T
      } finally {
        if (--activeReads === 0) keyVer.clear()
      }
    },

    async getMany<T>(kind: WarmKind, names: readonly string[]): Promise<Map<string, T>> {
      const found = new Map<string, T>()
      const missing: string[] = []
      const seen = new Set<string>()
      for (const name of names) {
        if (seen.has(name)) continue
        seen.add(name)
        const hit = warm.peek(kind, name) as T | undefined
        if (hit !== undefined) found.set(name, hit)
        else missing.push(name)
      }
      if (!missing.length || closed || deleting.has(ws)) return found
      const startGen = gen
      const startVers = new Map(missing.map((name) => [name, keyVer.get(keyOf(kind, name)) ?? 0]))
      activeReads++
      try {
        const rows = await runBoth('readonly', (metaStore, valueStore) => {
          const requests = missing.map((name) => {
            const key = keyOf(kind, name)
            return [
              name,
              metaStore.get(key) as IDBRequest<MetaRow | undefined>,
              valueStore.get(key) as IDBRequest<ValueRow | undefined>,
            ] as const
          })
          return () => requests.map(([name, metaReq, valueReq]) => [name, metaReq.result, valueReq.result] as const)
        })
        if (closed || deleting.has(ws) || gen !== startGen) return new Map()
        if (!rows) return found
        const staleTouch: MetaRow[] = []
        const now = Date.now()
        for (const [name, meta, val] of rows) {
          const key = keyOf(kind, name)
          if ((keyVer.get(key) ?? 0) !== startVers.get(name)) {
            const newer = warm.peek(kind, name) as T | undefined
            if (newer !== undefined) found.set(name, newer)
            continue
          }
          if (!meta || !val) continue
          lruSet(mem[kind], name, val.value, meta.bytes || estimateBytes(val.value), MEM_LIMITS[kind])
          found.set(name, val.value as T)
          if (now - meta.touchedAt >= TOUCH_EVERY) staleTouch.push(meta)
        }
        touchMetas(staleTouch, now)
        return found
      } finally {
        if (--activeReads === 0) keyVer.clear()
      }
    },

    async set(
      kind: WarmKind,
      name: string,
      value: unknown,
      bytes?: number,
      expectedGen?: number,
      shouldReplace?: (existing: unknown) => boolean,
    ): Promise<void> {
      if (closed || deleting.has(ws) || (expectedGen !== undefined && expectedGen !== gen)) return
      const clean = plain(value)
      if (shouldReplace) {
        const cur = mem[kind].map.get(name)?.value
        if (cur !== undefined && !shouldReplace(cur)) return
      }
      const startGen = expectedGen ?? gen
      const startReset = resetGen
      const size = bytes ?? estimateBytes(clean)
      const key = keyOf(kind, name)
      const op = ++opSeq
      latestOp.set(key, op)
      bumpKey(key)
      lruSet(mem[kind], name, clean, size, MEM_LIMITS[kind])
      try {
        if (size > IDB_LIMITS[kind].bytes / 2) {
          // Delete any older smaller persisted value so an oversized replacement never restores stale data on reload.
          await runBoth('readwrite', (metaStore, valueStore) => {
            metaStore.delete(key)
            valueStore.delete(key)
            return () => true
          })
          return
        }
        // Queue the readwrite transaction synchronously (after openWarm's FIFO readEpoch tx) so subsequent reads
        // on peer handles observe this write without waiting for an extra microtask.
        const result = await writeEntries(
          [{ meta: { key, ws, scope, kind, touchedAt: Date.now(), bytes: size }, value: clean }],
          kind,
          [],
          ws,
          () =>
            deleting.has(ws) || resetGen !== startReset || latestOp.get(key) !== op ? null : genEpochs.get(startGen),
          shouldReplace,
        )
        if (result?.status === 'stale-epoch') {
          if (resetGen === startReset) clearMem(result.epoch, true)
          return
        }
        if (result?.status === 'rejected') {
          // `latestOp` tracks every concurrent write/remove on this key independently of `activeReads`/`keyVer`.
          if (gen === startGen && latestOp.get(key) === op)
            lruSet(mem[kind], name, result.existing, estimateBytes(result.existing), MEM_LIMITS[kind])
          return
        }
        if (result?.status === 'ok') scheduleEvict(kind)
      } finally {
        if (latestOp.get(key) === op) latestOp.delete(key)
      }
    },

    async setMany(
      kind: WarmKind,
      entries: readonly { name: string; value: unknown; bytes?: number }[],
      expectedGen?: number,
    ): Promise<void> {
      if (closed || deleting.has(ws) || !entries.length || (expectedGen !== undefined && expectedGen !== gen)) return
      const startGen = expectedGen ?? gen
      const startReset = resetGen
      const rows: { meta: MetaRow; value: unknown; op: number }[] = []
      const oversized: { key: string; op: number }[] = []
      const now = Date.now()
      const maxOne = IDB_LIMITS[kind].bytes / 2
      for (const entry of entries) {
        const clean = plain(entry.value)
        const size = entry.bytes ?? estimateBytes(clean)
        const key = keyOf(kind, entry.name)
        const op = ++opSeq
        latestOp.set(key, op)
        bumpKey(key)
        lruSet(mem[kind], entry.name, clean, size, MEM_LIMITS[kind])
        if (size > maxOne) {
          oversized.push({ key, op })
          continue
        }
        rows.push({
          meta: { key, ws, scope, kind, touchedAt: now, bytes: size },
          value: clean,
          op,
        })
      }
      if (!rows.length && !oversized.length) return
      try {
        const result = await writeEntries(
          rows,
          kind,
          oversized.map((item) => item.key),
          ws,
          () => (deleting.has(ws) || resetGen !== startReset ? null : genEpochs.get(startGen)),
        )
        if (result?.status === 'stale-epoch') {
          if (resetGen === startReset) clearMem(result.epoch, true)
          return
        }
        if (result?.status === 'ok' && rows.length) scheduleEvict(kind)
      } finally {
        for (const row of rows) if (latestOp.get(row.meta.key) === row.op) latestOp.delete(row.meta.key)
        for (const item of oversized) if (latestOp.get(item.key) === item.op) latestOp.delete(item.key)
      }
    },

    async remove(kind: WarmKind, name: string, shouldRemove?: (existing: unknown) => boolean): Promise<void> {
      const key = keyOf(kind, name)
      if (shouldRemove) {
        const cur = mem[kind].map.get(name)?.value
        if (cur !== undefined && !shouldRemove(cur)) return
        const op = ++opSeq
        latestOp.set(key, op)
        // Synchronously evict any L1 entry already known to satisfy `shouldRemove` so immediate sync peeks see the
        // purge, while leaving any newer L1 entry on this or peer handles untouched until IDB decides atomically.
        const evictedLocal = cur !== undefined ? evictLocalKey(kind, name, false) : false
        const evictedPeers = new Set<object>()
        for (const entry of activeCaches) {
          if (
            entry !== handle &&
            entry.ws === ws &&
            entry.scope === scope &&
            entry.evictKey(kind, name, true, shouldRemove)
          )
            evictedPeers.add(entry)
        }
        let deleted: boolean | null = null
        let existing: unknown
        let stillLatest = false
        try {
          deleted = await runBoth<boolean>('readwrite', (metaStore, valueStore) => {
            let allow = true
            const curReq = valueStore.get(key) as IDBRequest<ValueRow | undefined>
            curReq.addEventListener('success', () => {
              existing = curReq.result?.value
              if (existing !== undefined && !shouldRemove(existing)) {
                allow = false
                return
              }
              metaStore.delete(key)
              valueStore.delete(key)
            })
            return () => allow
          })
          stillLatest = latestOp.get(key) === op
        } finally {
          if (latestOp.get(key) === op) latestOp.delete(key)
        }
        if (deleted === false) {
          if (stillLatest && existing !== undefined && !closed && !deleting.has(ws))
            lruSet(mem[kind], name, existing, estimateBytes(existing), MEM_LIMITS[kind])
          return
        }
        if (!stillLatest || closed || deleting.has(ws)) return
        if (!evictedLocal) evictLocalKey(kind, name, false)
        for (const entry of activeCaches) {
          if (entry !== handle && entry.ws === ws && entry.scope === scope && !evictedPeers.has(entry))
            entry.evictKey(kind, name, true)
        }
        if ('BroadcastChannel' in globalThis) {
          const bc = new BroadcastChannel(CHANNEL)
          BroadcastChannel.prototype.postMessage.call(bc, {
            removeKey: { ws, scope, kind, name },
            from: TAB_ID,
          } satisfies BroadcastPayload)
          bc.close()
        }
        return
      }
      const op = ++opSeq
      latestOp.set(key, op)
      evictLocalKey(kind, name, false)
      for (const entry of activeCaches) {
        if (entry !== handle && entry.ws === ws && entry.scope === scope) entry.evictKey(kind, name, true)
      }
      try {
        await runBoth('readwrite', (metaStore, valueStore) => {
          metaStore.delete(key)
          valueStore.delete(key)
          return () => true
        })
      } finally {
        if (latestOp.get(key) === op) latestOp.delete(key)
      }
      if ('BroadcastChannel' in globalThis) {
        const bc = new BroadcastChannel(CHANNEL)
        BroadcastChannel.prototype.postMessage.call(bc, {
          removeKey: { ws, scope, kind, name },
          from: TAB_ID,
        } satisfies BroadcastPayload)
        bc.close()
      }
    },

    dedupe<T>(key: string, load: () => Promise<T>): Promise<T> {
      const existing = inFlight.get(key)
      if (existing) return existing as Promise<T>
      const running = load().finally(() => {
        if (inFlight.get(key) === running) inFlight.delete(key)
      })
      inFlight.set(key, running)
      return running
    },

    generation(): number {
      return gen
    },

    onClear(listener: () => void): () => void {
      clearListeners.add(listener)
      return () => clearListeners.delete(listener)
    },

    onRemove(listener: (kind: WarmKind, name: string, fromPeer: boolean) => void): () => void {
      removeListeners.add(listener)
      return () => removeListeners.delete(listener)
    },

    close() {
      closed = true
      activeCaches.delete(handle)
      for (const timer of Object.values(evictTimers)) clearTimeout(timer)
      clearMem(undefined, false)
      clearListeners.clear()
      removeListeners.clear()
      channel?.close()
      channel = null
    },
  }
  return warm
}

type WriteOutcome =
  | { status: 'ok' }
  | { status: 'skipped' }
  | { status: 'stale-epoch'; epoch: number }
  | { status: 'rejected'; existing: unknown }

async function writeEntries(
  rows: { meta: MetaRow; value: unknown }[],
  kind: WarmKind,
  removeKeys: readonly string[] = [],
  ws?: string,
  getExpectedEpoch?: () => number | null | undefined,
  shouldReplace?: (existing: unknown) => boolean,
): Promise<WriteOutcome | null> {
  const putAll = () =>
    runBoth<WriteOutcome>('readwrite', (metaStore, valueStore) => {
      let outcome: WriteOutcome = { status: 'ok' }
      const commit = () => {
        for (const key of removeKeys) {
          metaStore.delete(key)
          valueStore.delete(key)
        }
        for (const row of rows) {
          metaStore.put(row.meta)
          valueStore.put({ key: row.meta.key, value: row.value } satisfies ValueRow)
        }
      }
      const writeChecked = () => {
        if (shouldReplace && rows.length === 1) {
          const curReq = valueStore.get(rows[0].meta.key) as IDBRequest<ValueRow | undefined>
          curReq.addEventListener('success', () => {
            const existing = curReq.result?.value
            if (existing !== undefined && !shouldReplace(existing)) {
              outcome = { status: 'rejected', existing }
              return
            }
            commit()
          })
          return
        }
        commit()
      }
      if (ws !== undefined && getExpectedEpoch) {
        const epReq = valueStore.get(epochKey(ws)) as IDBRequest<ValueRow | undefined>
        epReq.addEventListener('success', () => {
          const expected = getExpectedEpoch()
          if (expected === null) {
            outcome = { status: 'skipped' }
            return
          }
          const currentEpoch = (epReq.result?.value as number | undefined) ?? 0
          if (expected !== undefined && currentEpoch !== expected) {
            outcome = { status: 'stale-epoch', epoch: currentEpoch }
            return
          }
          writeChecked()
        })
      } else {
        writeChecked()
      }
      return () => outcome
    })
  const res = await putAll()
  // If storage is full, evict aggressively and retry once.
  if (res === null) {
    await evictWarm(kind, {
      entries: Math.floor(IDB_LIMITS[kind].entries * 0.5),
      bytes: Math.floor(IDB_LIMITS[kind].bytes * 0.5),
    })
    return putAll()
  }
  return res
}

/**
 * Evicts oldest entries of `kind` until both count and byte totals fit within `limits`, walking newest-first over the
 * lightweight `meta` store only so cached payloads are never deserialized during eviction.
 */
export async function evictWarm(kind: WarmKind, limits: WarmLimits = IDB_LIMITS[kind]): Promise<void> {
  const db = await openDb()
  if (!db) return
  const range = IDBKeyRange.bound([kind, 0], [kind, Number.MAX_SAFE_INTEGER])
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction([META_STORE, VALUE_STORE], 'readwrite')
      const metaStore = tx.objectStore(META_STORE)
      const valueStore = tx.objectStore(VALUE_STORE)
      const req = metaStore.index('byKindLru').openCursor(range, 'prev')
      let keptCount = 0
      let keptBytes = 0
      req.addEventListener('success', () => {
        const cursor = req.result
        if (!cursor) return
        const row = cursor.value as MetaRow
        const nextBytes = keptBytes + (row.bytes || 0)
        if (keptCount + 1 <= limits.entries && nextBytes <= limits.bytes) {
          keptCount++
          keptBytes = nextBytes
        } else {
          cursor.delete()
          valueStore.delete(row.key)
        }
        cursor.continue()
      })
      tx.addEventListener('complete', () => resolve())
      tx.addEventListener('abort', () => resolve())
      tx.addEventListener('error', () => resolve())
    } catch {
      resolve()
    }
  })
}

async function pruneOtherTokens(ws: string, keepScope: string) {
  const rows = await runMeta('readonly', (metaStore) => {
    const req = metaStore.index('byWs').getAll(IDBKeyRange.only(ws)) as IDBRequest<MetaRow[]>
    return () => req.result
  })
  if (!rows?.length) return
  const stale = rows.filter((row) => row.scope !== keepScope).map((row) => row.key)
  if (!stale.length) return
  await runBoth('readwrite', (metaStore, valueStore) => {
    for (const key of stale) {
      metaStore.delete(key)
      valueStore.delete(key)
    }
    return () => true
  })
}

/** Drops every warm-cached record for a workspace (across all tokens) and notifies this and other tabs. */
export async function deleteWarm(ws: string): Promise<void> {
  deleting.set(ws, (deleting.get(ws) ?? 0) + 1)
  for (const entry of activeCaches) if (entry.ws === ws) entry.clear()
  let nextEpoch: number | undefined
  try {
    // Increment the persisted workspace epoch and delete all workspace records in one atomic readwrite transaction
    // so concurrent writes from other tabs either land before the delete or fail their epoch check.
    const bumped = await runBoth<number>('readwrite', (metaStore, valueStore) => {
      let epoch = 1
      const epReq = valueStore.get(epochKey(ws)) as IDBRequest<ValueRow | undefined>
      epReq.addEventListener('success', () => {
        epoch = ((epReq.result?.value as number | undefined) ?? 0) + 1
        valueStore.put({ key: epochKey(ws), value: epoch } satisfies ValueRow)
      })
      const cursorReq = metaStore.index('byWs').openKeyCursor(IDBKeyRange.only(ws))
      cursorReq.addEventListener('success', () => {
        const cursor = cursorReq.result
        if (!cursor) return
        metaStore.delete(cursor.primaryKey)
        valueStore.delete(cursor.primaryKey)
        cursor.continue()
      })
      return () => epoch
    })
    if (bumped !== null) nextEpoch = bumped
  } finally {
    const left = (deleting.get(ws) ?? 1) - 1
    if (left <= 0) deleting.delete(ws)
    else deleting.set(ws, left)
    for (const entry of activeCaches) if (entry.ws === ws) entry.clear(nextEpoch)
    // Broadcast after IndexedDB rows are deleted so other tabs clear L1 and adopt the bumped workspace epoch.
    if ('BroadcastChannel' in globalThis) {
      const channel = new BroadcastChannel(CHANNEL)
      BroadcastChannel.prototype.postMessage.call(channel, {
        clearWs: ws,
        epoch: nextEpoch,
        from: TAB_ID,
      } satisfies BroadcastPayload)
      channel.close()
    }
  }
}

/** Resets the cached DB handle (for tests using fresh fake-indexeddb instances). */
export function resetWarmDb() {
  database = null
  blocked = false
}

// Associates a workspace's warm cache with each of its GitHub clients, without changing callers' signatures.
const attached = new WeakMap<GitHub, WarmCache>()

export function attachWarm(gh: GitHub, warm: WarmCache) {
  attached.set(gh, warm)
}

export const warmOf = (gh: GitHub): WarmCache | undefined => attached.get(gh)

/**
 * Returns the per-client L1 cache map for `gh`, creating it on first use and wiring it to the workspace's `onClear`
 * hook so cross-tab resets and workspace switches wipe derived L1 caches automatically.
 */
export function clientCache<V>(table: WeakMap<GitHub, Map<string, V>>, gh: GitHub): Map<string, V> {
  let map = table.get(gh)
  if (!map) {
    map = new Map()
    table.set(gh, map)
    warmOf(gh)?.onClear(() => map!.clear())
  }
  return map
}
