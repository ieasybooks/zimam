import { computed, reactive, watch } from 'vue'

import { defaultFilters, fromQuery, toQuery, type Filters } from '@/lib/filters'
import { isPlace, placeRepo, routeAt } from '@/lib/refs'
import { COUNTS } from '@/lib/repos'
import { ruleKey } from '@/lib/rules'
import { belongsTo } from '@/lib/sources'
import { randomId } from '@/lib/text'
import {
  BOT_POSTS,
  type BotPosts,
  CODE_THEMES,
  DIFF_VIEWS,
  FILE_MODES,
  FILE_ORDERS,
  LONG_LINES,
  DENSITIES,
  INVOLVEMENTS,
  LOCALES,
  PRESETS,
  ROW_PARTS,
  SOURCE_KINDS,
  THEMES,
  RULE_KINDS,
  RULE_VALUES,
  type Preset,
  type Rule,
  type Settings,
  type Source,
  type SourceKind,
  type View,
  type Workspace,
} from '@/types'

const STORAGE_KEY = 'zimam:settings'

export const WORKSPACE_PARAM = 'w'

// Settings saved before a version are brought up to date by `upgrade`.
const VERSION = 2

function defaults(): Settings {
  const arabic = globalThis.navigator?.languages?.some((language) => language.startsWith('ar')) ?? false
  return {
    version: VERSION,
    bots: 'collapse',
    longLines: 'scroll',
    diffView: 'split',
    files: 'all',
    fileOrder: 'areas',
    ignoreSpace: true,
    codeTheme: 'zimam',
    rules: [],
    locale: arabic ? 'ar' : 'en',
    theme: 'system',
    density: 'comfortable',
    show: Object.fromEntries(ROW_PARTS.map((part) => [part, true])) as Settings['show'],
    workspaces: [],
    activeWorkspaceId: null,
  }
}

const isWorkspace = (ws: Partial<Workspace>): ws is Workspace =>
  typeof ws?.id === 'string' && Array.isArray(ws.sources) && Array.isArray(ws.views)

const isView = (view: Partial<View> | null): view is View =>
  typeof view?.id === 'string' && typeof view.query === 'string'

const isSource = (source: Partial<Source> | null): source is Source =>
  SOURCE_KINDS.includes(source?.kind as SourceKind) && typeof source?.name === 'string'

const isIds = (ids: unknown): ids is string[] => Array.isArray(ids) && ids.every((id) => typeof id === 'string')

const isRule = (rule: Partial<Rule> | null): rule is Rule =>
  typeof rule?.id === 'string' &&
  typeof rule.pattern === 'string' &&
  (rule.repo === null || typeof rule.repo === 'string') &&
  RULE_KINDS.includes(rule.kind as Rule['kind']) &&
  (RULE_VALUES[rule.kind!] as readonly unknown[]).includes(rule.value)

// One rule for the same files and where, the last, which decides between them.
const lastOfEach = (rules: Rule[]) =>
  rules.filter((rule, index) => rules.findLastIndex((other) => ruleKey(other) === ruleKey(rule)) === index)

const pick = <T>(known: readonly T[], value: T | undefined, fallback: T) =>
  value !== undefined && known.includes(value) ? value : fallback

// Stored, imported and other tabs' settings all come in through here, so they get the same defaults and checks.
function parse(raw: unknown): Settings {
  const data = (raw ?? {}) as Partial<Settings>
  const base = defaults()
  const workspaces = (Array.isArray(data.workspaces) ? data.workspaces : []).filter(isWorkspace)
  for (const ws of workspaces) {
    ws.views = ws.views.filter(isView)
    ws.sources = ws.sources.filter(isSource)
    if (!isIds(ws.pinned)) ws.pinned = []
    for (const source of ws.sources) if (source.only !== undefined && !isIds(source.only)) delete source.only
    upgrade(ws, typeof data.version === 'number' ? data.version : 1)
  }
  return {
    version: VERSION,
    bots: pick(BOT_POSTS, data.bots, base.bots),
    longLines: pick(LONG_LINES, data.longLines, base.longLines),
    diffView: pick(DIFF_VIEWS, data.diffView, base.diffView),
    files: pick(FILE_MODES, data.files, base.files),
    fileOrder: pick(FILE_ORDERS, data.fileOrder, base.fileOrder),
    ignoreSpace: typeof data.ignoreSpace === 'boolean' ? data.ignoreSpace : base.ignoreSpace,
    codeTheme: pick(CODE_THEMES, data.codeTheme, base.codeTheme),
    rules: Array.isArray(data.rules) ? lastOfEach(data.rules.filter(isRule)) : base.rules,
    locale: pick(LOCALES, data.locale, base.locale),
    theme: pick(THEMES, data.theme, base.theme),
    density: pick(DENSITIES, data.density, base.density),
    show: Object.fromEntries(ROW_PARTS.map((part) => [part, data.show?.[part] ?? true])) as Settings['show'],
    workspaces,
    activeWorkspaceId: typeof data.activeWorkspaceId === 'string' ? data.activeWorkspaceId : null,
  }
}

// The repositories page counts what the first views hold, and opens them from its counts.
const PRESET_FILTERS: Record<Preset, Partial<Filters>> = {
  open: {},
  issues: COUNTS.issues.filters,
  prs: { ...COUNTS.prs.filters, sort: 'ready' },
  awaiting: COUNTS.awaiting.filters,
  mine: { me: [...INVOLVEMENTS] },
  quiet: { updated: ['stale'], sort: 'quiet' },
  archive: { state: [], status: ['archived'] },
}

function presetQuery(preset: Preset): string {
  return toQuery({ ...defaultFilters(), ...PRESET_FILTERS[preset] })
}

// Version 2 split "awaiting review" into reviews GitHub requires and those it doesn't, sorted open pull requests by how
// ready they are, and added a view of what involves the person.
function upgrade(ws: Workspace, from: number) {
  if (from >= 2) return
  const plainPrs = toQuery({ ...defaultFilters(), kind: ['pr'] })
  for (const view of ws.views) {
    // Written again as today's filters would write it, so renamed values match their views.
    view.query = view.preset === 'prs' && view.query === plainPrs ? presetQuery('prs') : toQuery(fromQuery(view.query))
  }
  if (ws.views.some((view) => view.preset) && !ws.views.some((view) => view.preset === 'mine')) {
    const awaiting = ws.views.findIndex((view) => view.preset === 'awaiting')
    const at = awaiting === -1 ? ws.views.length : awaiting + 1
    ws.views.splice(at, 0, { id: randomId(), preset: 'mine', query: presetQuery('mine') })
  }
}

function read(text: string | null): Settings | null {
  try {
    return text ? parse(JSON.parse(text)) : null
  } catch {
    return null
  }
}

let stored: string | null = null
try {
  stored = localStorage.getItem(STORAGE_KEY)
} catch {
  // Private windows can refuse storage. Zimam still works until the tab closes.
}

const loaded = read(stored)
export const settings = reactive<Settings>(loaded ?? defaults())

/** How a post shows, by its author: a bot's as Settings say, anyone else's in full. */
export const postLook = (author: { bot: boolean } | null | undefined): BotPosts =>
  author?.bot ? settings.bots : 'show'
/** Whether a post shows at all: Settings may hide the bots'. */
export const postShown = (author: { bot: boolean } | null | undefined) => postLook(author) !== 'hide'

// What this tab last wrote or took from another tab. Writing that back would bounce between tabs that have
// different workspaces open.
let known = stored

function storedNow() {
  try {
    return localStorage.getItem(STORAGE_KEY)
  } catch {
    return known
  }
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/** `mine`, with each field another tab changed from `before` that this tab didn't. */
function withTheirs<T extends object>(mine: T, before: T, theirs: T): T {
  const next = { ...mine }
  for (const key of Object.keys(theirs) as (keyof T)[]) if (same(mine[key], before[key])) next[key] = theirs[key]
  return next
}

/**
 * The workspaces, with what another tab changed from `before` that this tab didn't, field by field: a view saved there
 * stays with a repository pinned here. One either tab added stays, and one either tab removed stays removed.
 */
function workspacesWith(mine: Workspace[], before: Workspace[], theirs: Workspace[]): Workspace[] {
  const own = new Map(mine.map((ws) => [ws.id, ws]))
  const was = new Map(before.map((ws) => [ws.id, ws]))
  const listed = new Set(theirs.map((ws) => ws.id))
  return [
    ...theirs.flatMap((ws) => {
      const here = own.get(ws.id)
      const then = was.get(ws.id)
      if (!then) return [ws]
      return here ? [withTheirs(here, then, ws)] : []
    }),
    ...mine.filter((ws) => !was.has(ws.id) && !listed.has(ws.id)),
  ]
}

function save() {
  if (JSON.stringify(settings) === known) return
  // Another tab saved before this one heard of it: what it changed that this tab didn't stays, setting by setting, and
  // in each workspace field by field. The workspace this tab has open is its own.
  const now = storedNow()
  const theirs = now === known ? null : read(now)
  const before = read(known)
  if (theirs && before)
    Object.assign(settings, withTheirs(settings, before, theirs), {
      workspaces: workspacesWith(settings.workspaces, before.workspaces, theirs.workspaces),
      activeWorkspaceId: settings.activeWorkspaceId,
    })
  const json = JSON.stringify(settings)
  known = json
  try {
    localStorage.setItem(STORAGE_KEY, json)
  } catch {
    // As above: without storage, settings last until the tab closes.
  }
}

// Settings an older version saved are saved again as they are now, so their upgrade happens once. Settings that
// couldn't be read are left alone.
if (loaded) save()

// The address picks the workspace: the one it names, if this browser has it. For a page in a repository, the one open
// stays if it brings the repository, or else the first that does.
const requested = new URLSearchParams(globalThis.location?.search).get(WORKSPACE_PARAM)
const route = globalThis.location && routeAt(location.pathname, location.search)
const placedIn = route && isPlace(route) ? placeRepo(route) : null
const brings = (ws: Workspace) => !!placedIn && ws.sources.some((source) => belongsTo(placedIn, source))
const current = settings.workspaces.find((ws) => ws.id === settings.activeWorkspaceId)
const picked =
  settings.workspaces.find((ws) => ws.id === requested) ??
  (current && brings(current) ? current : settings.workspaces.find(brings))
if (picked) settings.activeWorkspaceId = picked.id

watch(settings, save, { deep: true })

// Another tab saved its settings: take them, but keep the workspace this tab has open. They're read as stored now: the
// event's may be older than what this tab wrote since.
globalThis.addEventListener?.('storage', (event) => {
  if (event.key !== STORAGE_KEY) return
  const next = read(storedNow())
  if (!next) return
  Object.assign(settings, { ...next, activeWorkspaceId: settings.activeWorkspaceId })
  known = JSON.stringify(settings)
})

export function exportSettings(): string {
  return JSON.stringify({ ...settings, workspaces: settings.workspaces.map((ws) => ({ ...ws, token: '' })) }, null, 2)
}

/** Takes settings from an exported file. Workspaces keep the tokens this browser already has for them. */
export function importSettings(text: string) {
  const next = parse(JSON.parse(text))
  if (!next.workspaces.length) throw new Error('No workspaces')
  const tokens = new Map(settings.workspaces.map((ws) => [ws.id, ws.token]))
  for (const ws of next.workspaces) ws.token ||= tokens.get(ws.id) ?? ''
  Object.assign(settings, next)
}

export const activeWorkspace = computed<Workspace | null>(
  () => settings.workspaces.find((ws) => ws.id === settings.activeWorkspaceId) ?? settings.workspaces[0] ?? null,
)

interface WorkspaceFields {
  name: string
  token: string
  sources: Source[]
}

// A workspace always has a name: an emptied one falls back to its first source.
const nameFor = (name: string, sources: Source[]) => name.trim() || sources[0]?.name || 'Zimam'

export function createWorkspace(fields: WorkspaceFields) {
  const views = PRESETS.map((preset) => ({
    id: randomId(),
    preset,
    query: presetQuery(preset),
  }))
  const ws: Workspace = { id: randomId(), ...fields, name: nameFor(fields.name, fields.sources), views, pinned: [] }
  settings.workspaces.push(ws)
  settings.activeWorkspaceId = ws.id
}

export function updateWorkspace(id: string, fields: Partial<WorkspaceFields>) {
  const ws = settings.workspaces.find((other) => other.id === id)
  if (!ws) return
  Object.assign(ws, fields)
  ws.name = nameFor(ws.name, ws.sources)
}

export function removeWorkspace(id: string) {
  settings.workspaces = settings.workspaces.filter((ws) => ws.id !== id)
  if (settings.activeWorkspaceId === id) settings.activeWorkspaceId = settings.workspaces[0]?.id ?? null
}
