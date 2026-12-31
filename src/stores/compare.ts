// The compare page's branches: the repository's, newest first, for its pickers, and its default branch, the base
// until another is picked.
import { computed, shallowRef, watch } from 'vue'

import { readBranches, type Branch } from '@/lib/compare'
import { isDefinitiveRefusal, type GitHub } from '@/lib/github'
import { isForkHead } from '@/lib/refs'
import { clientCache, warmOf } from '@/lib/warm'

import { client } from './data'
import { fillBase, openCompare, showCompare } from './view'

interface Branches {
  repo: string
  defaultBranch: string | null
  /** The latest first, and whether that's all of them. */
  list: Branch[]
  complete: boolean
}

/** The open repository's branches: here, on their way (null), or not to be had. */
export const branches = shallowRef<Branches | 'failed' | null>(null)

// Remembered per client (bounded LRU) so navigating back to a repository's compare page fills its default branch and
// pickers in 0ms while revalidating fresh branch state in the background.
const MAX_CACHED_BRANCHES = 30
const cachedFor = new WeakMap<GitHub, Map<string, Branches>>()
const hookedBranchRemoves = new WeakSet<GitHub>()

function hookBranchRemove(gh: GitHub) {
  if (hookedBranchRemoves.has(gh)) return
  hookedBranchRemoves.add(gh)
  warmOf(gh)?.onRemove((kind, name, fromPeer) => {
    if (kind !== 'view' || !name.startsWith('branches:')) return
    const key = name.slice(9)
    cachedFor.get(gh)?.delete(key)
    if (fromPeer && client.value === gh && openCompare.value?.repo.toLowerCase() === key) {
      reads++
      branchesLive = false
      provisional = null
      branches.value = 'failed'
    }
  })
}

function rememberBranches(gh: GitHub, key: string, value: Branches) {
  hookBranchRemove(gh)
  const map = clientCache(cachedFor, gh)
  if (map.has(key)) map.delete(key)
  map.set(key, value)
  while (map.size > MAX_CACHED_BRANCHES) {
    const oldest = map.keys().next().value
    if (oldest === undefined) break
    map.delete(oldest)
  }
}

// Each read of the branches, of which only the last counts.
let reads = 0
// Whether `branches` holds a live GitHub answer (true) or a warm cached one awaiting live confirmation (false).
let branchesLive = false
// Base provisionally filled from cached `defaultBranch` while waiting for live branches; replaced if live differs.
let provisional: { repo: string; head: string | null; base: string } | null = null

export async function loadBranches() {
  const repo = openCompare.value?.repo
  const gh = client.value
  const read = ++reads
  branchesLive = false
  if (!repo || !gh) {
    branches.value = null
    provisional = null
    return
  }
  hookBranchRemove(gh)
  const key = repo.toLowerCase()
  const warm = warmOf(gh)
  const gen = warm?.generation()
  const pool = cachedFor.get(gh)
  const memHit = pool?.get(key)
  if (memHit && pool) {
    pool.delete(key)
    pool.set(key, memHit)
  }
  let shown: Branches | null = memHit ?? null
  if (shown) {
    branches.value = shown
  } else if (warm) {
    branches.value = null
    const stored = await warm.get<Branches>('view', `branches:${key}`)
    if (read !== reads) return
    if (stored && warm.generation() === gen) {
      shown = stored
      branches.value = stored
    }
  } else {
    branches.value = null
  }
  try {
    const found = await readBranches(gh, repo)
    if (read !== reads) return
    branchesLive = true
    const next: Branches = { repo, defaultBranch: found.defaultBranch, list: found.branches, complete: found.complete }
    branches.value = next
    // If a cached `defaultBranch` provisionally filled the open comparison's base and GitHub now reports a different
    // default branch, switch to the live default branch (unless the reader already picked a branch explicitly).
    const address = openCompare.value
    if (
      provisional &&
      address &&
      address.repo.toLowerCase() === provisional.repo &&
      address.head === provisional.head &&
      address.base === provisional.base
    ) {
      const liveBase = found.defaultBranch
      provisional = null
      if (liveBase && liveBase !== address.base) openCompare.value = { ...address, base: liveBase }
    } else {
      provisional = null
    }
    if (!warm || warm.generation() === gen) {
      rememberBranches(gh, key, next)
      void warm?.set('view', `branches:${key}`, next, undefined, gen)
    }
  } catch (error) {
    const definitive = isDefinitiveRefusal(error)
    if (definitive) {
      cachedFor.get(gh)?.delete(key)
      void warm?.remove('view', `branches:${key}`)
      if (read === reads) branches.value = 'failed'
    } else if (read === reads && !shown) {
      // Keep warm branches visible on transient failures; only show the error state when nothing could be shown.
      branches.value = 'failed'
    }
  }
}
watch([() => openCompare.value?.repo.toLowerCase(), client], loadBranches, { immediate: true })

// A page that names no base compares with the default branch, as GitHub's does, whichever comes first: the page, or
// the repository's branches.
watch(
  [openCompare, branches],
  ([address, found]) => {
    if (
      provisional &&
      (!address ||
        address.repo.toLowerCase() !== provisional.repo ||
        (provisional.head !== null && address.head !== provisional.head))
    )
      provisional = null
    if (address && !address.base && found && found !== 'failed' && found.defaultBranch) {
      if (!branchesLive)
        provisional = { repo: found.repo.toLowerCase(), head: address.head ?? null, base: found.defaultBranch }
      fillBase(found.repo, found.defaultBranch)
    }
  },
  { immediate: true },
)

/** The branches one side can pick from: all but the other side's, which compared with itself would show nothing. */
export function offered(which: 'base' | 'head', list: Branch[]): Branch[] {
  const other = openCompare.value?.[which === 'base' ? 'head' : 'base']
  return list.filter((branch) => branch.name !== other)
}

/** Compares other branches: the base, or the head. */
export function pickBranch(which: 'base' | 'head', name: string) {
  if (which === 'base') provisional = null
  else if (provisional) provisional = { ...provisional, head: name }
  const address = openCompare.value
  if (address) showCompare({ ...address, [which]: name })
}

/** Whether the branches can swap places: both are named, and the head isn't a fork's, which can't be a base. */
export const canSwap = computed(() => {
  const address = openCompare.value
  return !!address?.base && !!address.head && !isForkHead(address.head)
})

/** Compares the other way round: the head becomes the base. */
export function swapBranches() {
  provisional = null
  const address = openCompare.value
  if (!canSwap.value || !address?.base || !address.head) return
  showCompare({ repo: address.repo, base: address.head, head: address.base })
}
