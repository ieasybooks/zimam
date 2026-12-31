import { computed, reactive, ref, shallowRef, triggerRef, watch } from 'vue'

import { deleteCache, seenKey } from '@/lib/cache'
import {
  peekCheckRuns as peekPullCheckRuns,
  peekCheckRunsSync as peekPullCheckRunsSync,
  peekCommitRuns,
  peekCommitRunsSync,
  readCheckRuns,
  readCommitRuns,
  type CheckRuns,
} from '@/lib/checks'
import { stackValue, type Context } from '@/lib/filters'
import { createGitHub, type GitHub } from '@/lib/github'
import { readIssue, readMoreComments, type Thread } from '@/lib/issue'
import { readPostHtml } from '@/lib/posts'
import type { CompareAddress, IssueRef } from '@/lib/refs'
import { inSight } from '@/lib/sight'
import { idleStatus, syncKey, Syncer, TICK, type SyncStatus, type SyncStore } from '@/lib/sync'
import { deleteWarm, openWarm, type WarmCache } from '@/lib/warm'
import { noOne, type Item, type ListItem, type Me, type Repo, type StackPlace, type Workspace } from '@/types'

import { now } from './clock'
import { activeWorkspace, removeWorkspace } from './settings'

/** How long a row that just changed stays marked. */
export const FRESH_MS = 8000

// Each opened workspace gets its own maps and status, so a syncer that is still finishing can't touch the next one's.
export const repos = shallowRef(new Map<string, Repo>())
export const items = shallowRef(new Map<string, Item>())
/** Whose token reads the open workspace, and the open pull requests that ask them for a review. */
export const me = shallowRef<Me>(noOne())
export const status = shallowRef<SyncStatus>(reactive(idleStatus()))
export const highlighted = shallowRef(new Set<string>())
export const loaded = ref(false)
/** True from opening a workspace through the end of its initial or running sync (eliminating startup lock gaps). */
export const syncing = ref(false)

/** Every account the open workspace's repositories belong to, with its avatar. */
export const owners = computed(() => new Map([...repos.value.values()].map((repo) => [repo.owner, repo.ownerAvatar])))
const oneOwner = computed(() => owners.value.size <= 1)

/** Where a listed issue or pull request lives, or null for a branch, or for a repository that isn't loaded. */
export function itemRef(item: ListItem): IssueRef | null {
  const repo = repos.value.get(item.repoId)
  return repo && item.number !== null ? { repo: repo.fullName, number: item.number } : null
}

/** The branches a listed branch compares, from its repository's default branch, or null for any other item. */
export function itemBranches(item: ListItem): CompareAddress | null {
  const repo = repos.value.get(item.repoId)
  return repo && item.kind === 'branch' ? { repo: repo.fullName, base: null, head: item.branch } : null
}

/** Where a listed issue lives, or null for a pull request or a repository that isn't loaded. */
export const issueRef = (item: ListItem): IssueRef | null => (item.kind === 'issue' ? itemRef(item) : null)

export function displayRepo(fullName: string): string {
  return oneOwner.value ? (fullName.split('/')[1] ?? fullName) : fullName
}

/** The stack a listed pull request is in, as the list's filter names it, or null. */
function stackValueOf(item: ListItem): string | null {
  const repo = repos.value.get(item.repoId)
  return repo && item.stack ? stackValue(repo.fullName, item.stack.number) : null
}

/** The pull requests of each stack the list holds, bottom first, by their stack's value. */
const stacks = computed(() => {
  const found = new Map<string, Item[]>()
  for (const item of items.value.values()) {
    const stack = item.kind === 'pr' ? stackValueOf(item) : null
    if (stack) found.set(stack, [...(found.get(stack) ?? []), item])
  }
  for (const layers of found.values()) layers.sort((a, b) => a.stack!.position - b.stack!.position)
  return found
})

/**
 * The stack a listed pull request is in, as the list's filter names it, and where it sits there, in a stack as big as
 * the list knows it to be: a merged one isn't read again, so its own copy misses layers put on top since.
 */
export function stackOf(item: ListItem): { value: string; place: StackPlace } | null {
  const value = stackValueOf(item)
  if (!value || !item.stack) return null
  const size = Math.max(item.stack.size, ...(stacks.value.get(value) ?? []).map((layer) => layer.stack!.size))
  return { value, place: { ...item.stack, size } }
}

/** A listed pull request with the others of its stack the list holds, bottom first: alone, outside a stack. */
export function withStack(item: Item): Item[] {
  const value = stackValueOf(item)
  return (value && stacks.value.get(value)) || [item]
}

/**
 * The open pull requests below one in its stack, bottom first: they merge with it, so it waits on them. A closed one
 * isn't read again, so the list can't tell it's still in the stack: the page says so.
 */
export function waitingOn(item: ListItem): Item[] {
  const value = stackValueOf(item)
  const position = item.stack?.position ?? 0
  return (value ? (stacks.value.get(value) ?? []) : []).filter(
    (layer) => layer.state === 'open' && layer.stack!.position < position,
  )
}

export const people = computed(() => {
  const avatars = new Map<string, string>()
  const colors = new Map<string, string>()
  for (const item of items.value.values()) {
    if (item.author) avatars.set(item.author.login, item.author.avatarUrl)
    for (const person of item.assignees) avatars.set(person.login, person.avatarUrl)
    for (const label of item.labels) colors.set(label.name, label.color)
  }
  return { avatars, colors }
})

/** How far the closed history has loaded, in percent. */
export const historyPercent = computed(() => {
  const { history } = status.value
  return history.total ? Math.round((history.done / history.total) * 100) : 0
})

/** How far loading has got, in percent: the open items while they load, then the closed history until it's all in. */
export const progress = computed(() => {
  const { phase, done, total, history, historyDone } = status.value
  if (phase === 'open') return total ? Math.round((done / total) * 100) : null
  return !historyDone && history.total ? historyPercent.value : null
})

/** What the filters need besides the items: the repositories, the time and who is looking. */
export const context = computed<Context>(() => ({ repos: repos.value, now: now.value, me: me.value }))

/**
 * Whether a page is still gathering what it lists, or why it failed to, while it has none of it. `size` is how much
 * it has.
 */
export function gathered(size: () => number) {
  const empty = computed(() => loaded.value && size() === 0)
  return {
    gathering: computed(
      () =>
        !loaded.value ||
        (empty.value && (status.value.phase !== 'idle' || !status.value.syncedAt) && !status.value.error),
    ),
    failed: computed(() => (empty.value ? status.value.error : null)),
  }
}

let syncer: Syncer | null = null
let warm: WarmCache | null = null
let opening = 0

/** Bumped each time the reader explicitly refreshes the workspace, so open panels revalidate too. */
export const manualSyncTick = ref(0)

/** The open workspace's GitHub client, from the moment it's chosen. */
export const client = shallowRef<GitHub | null>(null)
/**
 * The open workspace's client for what the list reads besides the sync, as the reader's branches: of its own, so what
 * the reader opens doesn't wait behind it, and neither does the sync.
 */
export const backgroundClient = shallowRef<GitHub | null>(null)
/** The open workspace's GitHub client. Throws without one. */
export function gitHub(): GitHub {
  if (!client.value) throw new Error('No workspace')
  return client.value
}

// Each change a sync makes has the list, its counts and the views' counts look through every item again, and a sync
// makes one with every page it reads. Changes close together show together: at most once a second, and while the
// closed history fills in, which few lists show, every few seconds. What this browser kept shows at once.
const SHOW_EVERY = 1000
const SHOW_HISTORY_EVERY = 4000

function session(): SyncStore {
  let shownAt = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let news: string[] = []
  function show() {
    clearTimeout(timer)
    timer = undefined
    if (repos.value !== store.repos) return
    shownAt = Date.now()
    triggerRef(repos)
    triggerRef(items)
    triggerRef(me)
    if (news.length) markFresh(news)
    news = []
  }
  const store: SyncStore = {
    repos: new Map(),
    items: new Map(),
    me: noOne(),
    changed(fresh, whole) {
      news.push(...fresh)
      const every = status.value.phase === 'history' ? SHOW_HISTORY_EVERY : SHOW_EVERY
      const wait = shownAt + every - Date.now()
      if (whole || wait <= 0) show()
      else timer ??= setTimeout(show, wait)
    },
  }
  repos.value = store.repos
  items.value = store.items
  me.value = store.me
  status.value = reactive(idleStatus())
  return store
}

async function open(ws: Workspace | null) {
  const ticket = ++opening
  syncer?.stop()
  syncer = null
  warm?.close()
  warm = null
  loaded.value = false
  syncing.value = !!ws
  const store = session()
  if (ws) warm = openWarm(ws.id, ws.token)
  const options = warm ? { warm } : undefined
  client.value = ws && createGitHub(ws.token, options)
  backgroundClient.value = ws && createGitHub(ws.token, options)
  if (!ws || !client.value) return
  // The sync asks through a client of its own, with its own requests at a time, so what the reader opens doesn't wait
  // behind a page of the closed history.
  const next = await Syncer.open(ws, createGitHub(ws.token, options), store, status.value)
  if (ticket !== opening) return
  syncer = next
  loaded.value = true
  void next.start().finally(() => {
    if (syncer === next) syncing.value = false
  })
}

watch(
  () => activeWorkspace.value && syncKey(activeWorkspace.value),
  () => void open(activeWorkspace.value),
  {
    immediate: true,
  },
)

export function syncNow(manual = false) {
  if (manual) manualSyncTick.value++
  const current = syncer
  if (!current) return Promise.resolve()
  syncing.value = true
  return current.sync(manual).finally(() => {
    if (syncer === current) syncing.value = false
  })
}

/** A read with the open workspace's client, which fails, rather than throws, without one. */
const asking = <T>(read: () => Promise<T>): Promise<T> => Promise.resolve().then(read)

/** Synchronously checks L1 caches for an item's check runs so popovers open with zero skeleton flash. */
export function peekCheckRunsSync(item: ListItem): { runs: CheckRuns; fresh: boolean } | null {
  const gh = client.value
  if (!gh) return null
  if (item.kind !== 'branch') return peekPullCheckRunsSync(gh, item)
  const repo = repos.value.get(item.repoId)
  return repo ? peekCommitRunsSync(gh, repo.fullName, item.head, `${item.updatedAt} ${item.checks}`) : null
}

/** Checks L1 and IndexedDB for an item's check runs so popovers hydrate immediately across reloads. */
export function peekCheckRuns(item: ListItem): Promise<{ runs: CheckRuns; fresh: boolean } | null> {
  const gh = client.value
  if (!gh) return Promise.resolve(null)
  if (item.kind !== 'branch') return peekPullCheckRuns(gh, item)
  const repo = repos.value.get(item.repoId)
  return repo ? peekCommitRuns(gh, repo.fullName, item.head, `${item.updatedAt} ${item.checks}`) : Promise.resolve(null)
}

/** The checks on an open pull request's last commit, or on the commit a branch is at, read when asked for. */
export const checkRuns = (item: ListItem, force = false): Promise<CheckRuns> =>
  asking(() => {
    if (item.kind !== 'branch') return readCheckRuns(gitHub(), item, force)
    const repo = repos.value.get(item.repoId)
    if (!repo) throw new Error('No repository')
    return readCommitRuns(gitHub(), repo.fullName, item.head, `${item.updatedAt} ${item.checks}`, force)
  })

/** An issue and its first comments, read from GitHub with the open workspace's token when it's opened. */
export const issueThread = (issue: IssueRef, version?: string, force = false): Promise<Thread> =>
  asking(() => readIssue(gitHub(), issue, version, force))

export const moreComments = (thread: Thread): Promise<Thread> => asking(() => readMoreComments(gitHub(), thread))

export const postHtml = (id: string): Promise<string | null> => asking(() => readPostHtml(gitHub(), id))

/** Drops what this browser saved for the open workspace and fetches it again. */
export async function reloadWorkspace() {
  const ws = activeWorkspace.value
  if (!ws) return
  syncer?.stop()
  warm?.close()
  warm = null
  await Promise.all([deleteCache(ws.id), deleteWarm(ws.id)])
  // The reader may have opened another workspace meanwhile, which stays open.
  if (activeWorkspace.value?.id === ws.id) await open(ws)
}

export async function deleteWorkspace() {
  const ws = activeWorkspace.value
  if (!ws) return
  syncer?.stop()
  warm?.close()
  warm = null
  await Promise.all([deleteCache(ws.id), deleteWarm(ws.id)])
  try {
    localStorage.removeItem(seenKey(ws.id))
  } catch {
    // Without storage, nothing was kept.
  }
  removeWorkspace(ws.id)
}

function markFresh(ids: string[]) {
  highlighted.value = new Set([...highlighted.value, ...ids])
  setTimeout(() => {
    const next = new Set(highlighted.value)
    for (const id of ids) next.delete(id)
    highlighted.value = next
  }, FRESH_MS)
}

let lastTick = Date.now()

function tick() {
  if (!inSight()) return
  lastTick = Date.now()
  void syncNow()
}

setInterval(tick, TICK)
document.addEventListener('visibilitychange', () => {
  if (inSight() && Date.now() - lastTick > TICK / 2) tick()
})
// Back online: catch up now, not at the next tick.
addEventListener('online', tick)
