// The reader's own branches without a pull request, which the list shows beside its issues and pull requests. They're
// read after each sync, which keeps the repositories' last pushes and, from its first answers, the reader's login: one
// read at a time, and once more after it when a sync came meanwhile. When GitHub asks to wait, none is read until then.
import { shallowRef, watch } from 'vue'

import { branchIdOf, readOwnBranches, type BranchStandingMemo } from '@/lib/branches'
import { GitHubError, type GitHub } from '@/lib/github'
import { monotonicNow, warmOf } from '@/lib/warm'
import type { BranchItem } from '@/types'

import { backgroundClient, items, manualSyncTick, me, repos, status, syncing } from './data'

export const ownBranches = shallowRef<BranchItem[]>([])

interface StoredBranches {
  branches: BranchItem[]
  opened: string[]
  openedAt?: [string, string][]
  checked?: [string, BranchStandingMemo][]
  openPrs?: [string, string][]
  retryStanding?: boolean
  login: string
  savedAt: number
  order?: number
}

function isNewerBranches(next: StoredBranches, current: unknown): boolean {
  const prev = current as StoredBranches | undefined
  if (!prev) return true
  if (prev.order !== undefined && next.order !== undefined && next.order !== prev.order) return next.order > prev.order
  return next.savedAt >= prev.savedAt
}

// How long to wait when GitHub asks to without saying for how long.
const PAUSE = 60_000

// The workspace's branches found with a pull request, by id, and the push time when observed so recreated branches recheck.
const opened = new Set<string>()
const openedAt = new Map<string, string>()
// Per-branch GraphQL standing memos so quiet minutes with 304 /activity skip redundant GraphQL calls.
const memo = new Map<string, BranchStandingMemo>()
// Snapshot of open PR IDs per repository at the last branch read, so a new PR hides its branch on the very next read.
let lastOpenPrs = new Map<string, string>()
let hasSavedPrs = false

let reading: Promise<void> | null = null
let hydrating: Promise<void> | null = null
let again = false
let forceNext = false
// Whether a live read has completed for the current client (so slow IDB hydration never overwrites live results).
let liveRead = false
// Whether a read was deferred while a sync was actively running.
let pendingAfterSync = false
// When GitHub said to come back, after a read it refused for its limits.
let pausedUntil = 0
let stopClearWatch: (() => void) | null = null

function snapshotOpenPrs(): Map<string, string> {
  const byRepo = new Map<string, string[]>()
  for (const item of items.value.values()) {
    if (item.kind !== 'pr' || item.state !== 'open') continue
    let list = byRepo.get(item.repoId)
    if (!list) byRepo.set(item.repoId, (list = []))
    list.push(item.id)
  }
  const out = new Map<string, string>()
  for (const [repoId, ids] of byRepo) out.set(repoId, ids.toSorted().join(','))
  return out
}

function diffOpenPrRepos(before: Map<string, string>, after: Map<string, string>): Set<string> {
  const changed = new Set<string>()
  for (const [repoId, sig] of after) if (before.get(repoId) !== sig) changed.add(repoId)
  for (const repoId of before.keys()) if (!after.has(repoId)) changed.add(repoId)
  return changed
}

function currentSnapshot(login: string): Omit<StoredBranches, 'savedAt' | 'retryStanding' | 'order'> {
  return {
    branches: ownBranches.value,
    opened: [...opened],
    openedAt: [...openedAt],
    checked: [...memo],
    openPrs: [...lastOpenPrs],
    login,
  }
}

function persistBranches(
  gh: GitHub | null,
  login: string,
  expectedGen?: number,
  retryStanding = false,
  snapshot: Omit<StoredBranches, 'savedAt' | 'retryStanding' | 'order'> = currentSnapshot(login),
  order = monotonicNow(),
) {
  const warm = gh && warmOf(gh)
  if (!warm) return
  const next: StoredBranches = {
    ...snapshot,
    ...(retryStanding && { retryStanding: true }),
    savedAt: Date.now(),
    order,
  }
  void warm.set('view', 'ownBranches', next, undefined, expectedGen, (cur) => isNewerBranches(next, cur))
}

function syncBusy() {
  // Don't hold own-branch updates behind 45-second closed-history backfill slices.
  if (status.value.phase === 'history') return false
  return (
    syncing.value ||
    status.value.reading ||
    status.value.phase === 'repos' ||
    status.value.phase === 'open' ||
    status.value.phase === 'changes'
  )
}

function readSoon(force = false) {
  forceNext ||= force
  if (syncBusy()) {
    pendingAfterSync = true
    return
  }
  pendingAfterSync = false
  again = true
  reading ??= readWhileAsked().finally(() => (reading = null))
}

async function readWhileAsked() {
  while (again) {
    again = false
    const gh = backgroundClient.value
    const login = me.value.login
    if (!gh || !login || Date.now() < pausedUntil) continue
    // Wait for warm IDB hydration before the first live read so `memo`, `opened`, `retryStanding`, and `lastOpenPrs` are populated.
    if (hydrating) await hydrating
    if (gh !== backgroundClient.value || me.value.login !== login || Date.now() < pausedUntil) continue
    const force = forceNext
    forceNext = false
    const warm = warmOf(gh)
    const gen = warm?.generation()
    const currentPrs = snapshotOpenPrs()
    const prChangedRepos = liveRead || hasSavedPrs ? diffOpenPrRepos(lastOpenPrs, currentPrs) : undefined
    // Bind retry persistence to the captured workspace client + snapshot so switching workspaces mid-read can never
    // overwrite the newly selected workspace, while this workspace still records its retry marker safely.
    const readOrder = monotonicNow()
    const priorSnapshot = currentSnapshot(login)
    let retryMarked = false
    const markRetry = () => {
      if (retryMarked) return
      retryMarked = true
      persistBranches(gh, login, gen, true, priorSnapshot, readOrder)
    }
    try {
      const found = await readOwnBranches(gh, login, [...repos.value.values()], Date.now(), opened, {
        known: memo,
        openedAt,
        prChangedRepos,
        force,
        onActivityChanged: markRetry,
        onStandingStart: markRetry,
      })
      // Another workspace opened or a cross-tab reset cleared this workspace meanwhile.
      if (gh !== backgroundClient.value || (warm && warm.generation() !== gen)) continue
      liveRead = true
      lastOpenPrs = currentPrs
      for (const id of found.opened) {
        opened.add(id)
        const at = found.openedTimes?.get(id)
        if (at) openedAt.set(id, at)
        memo.delete(id)
      }
      // A branch that was recreated after an older PR was merged/closed comes back with no PR: clear its exclusion.
      for (const branch of found.branches) {
        if (!found.opened.includes(branch.id)) {
          opened.delete(branch.id)
          openedAt.delete(branch.id)
        }
      }
      if (found.checked) {
        memo.clear()
        for (const [id, entry] of found.checked) if (!opened.has(id)) memo.set(id, entry)
      }
      ownBranches.value = found.branches.filter((branch) => !opened.has(branch.id))
      persistBranches(gh, login, gen, false, currentSnapshot(login), readOrder)
    } catch (error) {
      // Persist `retryStanding` bound to the captured workspace and force standing() on the next read so a collaborator
      // push whose /activity ETag already updated survives rate-limit pauses, workspace switches, and reloads.
      markRetry()
      if (gh === backgroundClient.value) {
        forceNext = true
        if (error instanceof GitHubError && error.kind === 'rate') pausedUntil = error.retryAt ?? Date.now() + PAUSE
      }
    }
  }
}

function resetBranchState() {
  ownBranches.value = []
  opened.clear()
  openedAt.clear()
  memo.clear()
  lastOpenPrs = new Map()
  hasSavedPrs = false
  hydrating = null
  pausedUntil = 0
  liveRead = false
  pendingAfterSync = false
  forceNext = false
}

let activeGh: typeof backgroundClient.value = null

watch(
  [backgroundClient, () => me.value.login, () => status.value.syncedAt],
  ([gh]) => {
    if (gh !== activeGh) {
      activeGh = gh
      stopClearWatch?.()
      stopClearWatch = null
      resetBranchState()
      const warm = gh && warmOf(gh)
      if (warm) {
        const gen = warm.generation()
        stopClearWatch = warm.onClear(resetBranchState)
        const pending = warm
          .get<StoredBranches>('view', 'ownBranches')
          .then((stored) => {
            if (!stored || gh !== backgroundClient.value || liveRead || warm.generation() !== gen) return
            if (me.value.login && stored.login !== me.value.login) return
            for (const id of stored.opened) opened.add(id)
            for (const [id, at] of stored.openedAt ?? []) openedAt.set(id, at)
            // Restore standing memos only alongside the open-PR snapshot they were captured with, so a PR opened
            // before reload still flags `prChangedRepos` immediately on the first post-reload check.
            if (stored.openPrs) {
              lastOpenPrs = new Map(stored.openPrs)
              hasSavedPrs = true
              for (const [id, entry] of stored.checked ?? []) if (!opened.has(id)) memo.set(id, entry)
            }
            if (stored.retryStanding) forceNext = true
            ownBranches.value = stored.branches.filter((branch) => !opened.has(branch.id))
          })
          .catch(() => {})
          .finally(() => {
            if (hydrating === pending) hydrating = null
          })
        hydrating = pending
      }
    }
    readSoon()
  },
  { immediate: true },
)
watch(manualSyncTick, () => readSoon(true))
watch(
  () => [syncing.value, status.value.reading, status.value.phase] as const,
  () => {
    if (pendingAfterSync && !syncBusy()) readSoon()
  },
)

/** Takes a branch's row away once its pull request is open, as its page finds it, before the next read would. */
export function branchOpened(repo: string, branch: string) {
  const id = branchIdOf(repo, branch)
  opened.add(id)
  const existing = ownBranches.value.find((each) => each.id === id)
  if (existing) openedAt.set(id, existing.updatedAt)
  else if (!openedAt.has(id)) openedAt.set(id, new Date().toISOString())
  memo.delete(id)
  if (ownBranches.value.some((each) => each.id === id))
    ownBranches.value = ownBranches.value.filter((each) => each.id !== id)
  if (me.value.login) persistBranches(backgroundClient.value, me.value.login, undefined, forceNext)
}
