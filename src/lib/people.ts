// Who someone is on GitHub, for the card that shows when a pointer rests on their name or picture.
import type { GitHub } from './github'
import { clientCache, warmOf } from './warm'

/** Someone who wrote, reviewed or did something: a person, a bot, or a team asked to review. */
export interface Who {
  /** Null for a deleted account, a commit's author with no account, and a team. */
  login: string | null
  /** What to call them without a login: a commit author's name, a team's. */
  name?: string | null
  avatarUrl?: string
  bot?: boolean
  /** A team, as `owner/slug`. */
  team?: string
}

/** A GitHub account as its card shows it. */
export interface Profile {
  name: string | null
  bio: string | null
  company: string | null
  location: string | null
  pronouns: string | null
  followers: number
  joined: string
  status: string | null
  /** An organization, which has no followers or status to show. */
  org: boolean
}

const PROFILE = `
  query($login: String!) {
    repositoryOwner(login: $login) {
      kind: __typename
      ... on User { name bio company location pronouns createdAt followers { totalCount } status { message } }
      ... on Organization { name description location createdAt }
    }
  }`

interface RawOwner {
  kind: 'User' | 'Organization'
  name: string | null
  bio?: string | null
  description?: string | null
  company?: string | null
  location: string | null
  pronouns?: string | null
  createdAt: string
  followers?: { totalCount: number }
  status?: { message: string | null } | null
}

const blank = (text: string | null | undefined) => text?.trim() || null

// Read once for each account, by each client, and kept warm across reloads for 30 minutes (revalidated in the
// background once older). A read that fails is tried again the next time.
const PROFILE_FRESH = 30 * 60_000
interface StoredProfile {
  profile: Profile | null
  savedAt: number
}
const MAX_PROFILES = 200
const inFlightFor = new WeakMap<GitHub, Map<string, Promise<Profile | null>>>()
const refreshingFor = new WeakMap<GitHub, Map<string, Promise<Profile | null>>>()
const resolvedFor = new WeakMap<GitHub, Map<string, StoredProfile>>()
const listenersFor = new WeakMap<GitHub, Map<string, Set<(profile: Profile | null) => void>>>()

function rememberResolved(gh: GitHub, key: string, entry: StoredProfile) {
  const map = clientCache(resolvedFor, gh)
  if (map.has(key)) map.delete(key)
  map.set(key, entry)
  while (map.size > MAX_PROFILES) {
    const oldest = map.keys().next().value
    if (oldest === undefined) break
    map.delete(oldest)
  }
}

/** Synchronous L1 lookup for a profile already read in this session: undefined on miss. */
export function peekProfile(gh: GitHub, login: string): Profile | null | undefined {
  const key = login.toLowerCase()
  const hit = resolvedFor.get(gh)?.get(key)
  if (hit) return hit.profile
  const warm = warmOf(gh)?.peek('view', `profile:${key}`) as StoredProfile | undefined
  return warm ? warm.profile : undefined
}

/** Someone's profile, for one point the first time. Null for no such account. */
export function readProfile(
  gh: GitHub,
  login: string,
  onUpdate?: (profile: Profile | null) => void,
): Promise<Profile | null> {
  const inFlight = clientCache(inFlightFor, gh)
  const refreshing = clientCache(refreshingFor, gh)
  const listeners = clientCache(listenersFor, gh)
  const key = login.toLowerCase()
  const warm = warmOf(gh)

  const addListener = () => {
    if (!onUpdate) return
    let set = listeners.get(key)
    if (!set) listeners.set(key, (set = new Set()))
    set.add(onUpdate)
  }

  const startRefresh = () => {
    let pending = refreshing.get(key)
    if (!pending) {
      const gen = warm?.generation()
      pending = fetchProfile(gh, login)
        .then((profile) => {
          if (!warm || warm.generation() === gen) {
            const entry: StoredProfile = { profile, savedAt: Date.now() }
            rememberResolved(gh, key, entry)
            void warm?.set('view', `profile:${key}`, entry, undefined, gen)
            const subs = listeners.get(key)
            if (subs) {
              listeners.delete(key)
              for (const notify of subs) notify(profile)
            }
          }
          return profile
        })
        .finally(() => {
          if (refreshing.get(key) === pending) refreshing.delete(key)
          listeners.delete(key)
        })
      refreshing.set(key, pending)
    }
    addListener()
    return pending
  }

  const cached = resolvedFor.get(gh)?.get(key)
  if (cached) {
    if (Date.now() - cached.savedAt >= PROFILE_FRESH) void startRefresh().catch(() => {})
    else if (refreshing.has(key)) addListener()
    return Promise.resolve(cached.profile)
  }

  let pending = inFlight.get(key)
  if (!pending) {
    const gen = warm?.generation()
    pending = (async () => {
      if (warm) {
        const stored = await warm.get<StoredProfile>('view', `profile:${key}`)
        if (stored && warm.generation() === gen) {
          rememberResolved(gh, key, stored)
          // Revalidate quietly in the background once past the fresh window.
          if (Date.now() - stored.savedAt >= PROFILE_FRESH) void startRefresh().catch(() => {})
          else listeners.delete(key)
          return stored.profile
        }
      }
      return startRefresh()
    })().finally(() => {
      if (inFlight.get(key) === pending) inFlight.delete(key)
    })
    inFlight.set(key, pending)
  }
  addListener()
  return pending
}

async function fetchProfile(gh: GitHub, login: string): Promise<Profile | null> {
  const { repositoryOwner: raw } = await gh.query<{ repositoryOwner: RawOwner | null }>(PROFILE, { login })
  if (!raw) return null
  const org = raw.kind === 'Organization'
  return {
    name: blank(raw.name),
    bio: blank(org ? raw.description : raw.bio),
    company: org ? null : blank(raw.company),
    location: blank(raw.location),
    pronouns: org ? null : blank(raw.pronouns),
    followers: raw.followers?.totalCount ?? 0,
    joined: raw.createdAt,
    status: org ? null : blank(raw.status?.message),
    org,
  }
}

/** Where someone's page is on GitHub. Bots have theirs under apps, teams under their organization. */
export function profileUrl(who: Who): string | null {
  if (who.team) {
    const [owner, slug] = who.team.split('/')
    return `https://github.com/orgs/${owner}/teams/${slug}`
  }
  if (!who.login) return null
  const login = who.login.replace(/\[bot\]$/, '')
  return who.bot ? `https://github.com/apps/${login}` : `https://github.com/${login}`
}
