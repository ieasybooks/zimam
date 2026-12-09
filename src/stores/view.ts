import { computed, reactive, ref, watch } from 'vue'

import { applyFilters, countEach, defaultFilters, fromQuery, toQuery, type Filters } from '@/lib/filters'
import {
  comparePath,
  compareQuery,
  compareUrl,
  formatRef,
  isComplete,
  ISSUE_PARAM,
  issuePath,
  namesRun,
  parseLink,
  pullPath,
  pullUrl,
  REPOS_PATH,
  routeAt,
  sameHead,
  sameRef,
  subjectKey,
  type At,
  type CompareAddress,
  type CompareRef,
  type IssueRef,
  type Place,
  type PullAddress,
  type PullPart,
  type Route,
  type Run,
} from '@/lib/refs'
import { randomId } from '@/lib/text'
import { i18n } from '@/locale'
import type { ListedKind, ListItem, View } from '@/types'

import { ownBranches } from './branches'
import { context, itemBranches, itemRef, items } from './data'
import { activeWorkspace, settings, WORKSPACE_PARAM } from './settings'

export const filters = reactive<Filters>(fromQuery(location.search))
export const query = computed(() => toQuery(filters))

/** The list of issues and pull requests, or the workspace's repositories. Each has its own address. */
export type Page = 'items' | 'repos'
/** A page of its own: a pull request's, or two branches compared on the same kind of page. */
type OwnPage = 'pull' | 'compare'
export const isOwnPage = (shown: Page | OwnPage): shown is OwnPage => shown === 'pull' || shown === 'compare'

const BASE = import.meta.env.BASE_URL.slice(0, -1)

// What the address shows, as the app loads and as Back or Forward reach an entry. The app loads only at its own.
const routeNow = (): Route => routeAt(location.pathname, location.search) ?? { page: 'items' }
const pageOf = (route: Route): Page | OwnPage => (route.page === 'issue' ? 'items' : route.page)
const atOf = (route: Route): At | null =>
  route.page === 'pull' || route.page === 'compare' ? { part: route.part, run: route.run } : null
const start = routeNow()

export const page = ref<Page | OwnPage>(pageOf(start))
// What an entry added by opening a page of its own remembers: the page load that added it, whose Back goes back over
// it, and the page it was opened from, which Back goes to otherwise, even once history's Back and Forward return to it.
const OWN = 'zimamOwn'
const ownOf = (state: unknown) =>
  ((state as Record<string, unknown> | null)?.[OWN] ?? {}) as { load?: string; from?: Page }
const fromOf = (state: unknown): Page => (ownOf(state).from === 'repos' ? 'repos' : 'items')
/** The page a pull request or a comparison was opened from. */
export const openedFrom = ref<Page>(fromOf(history.state))

/** The issue read beside the list. The list's address names it too, and GitHub's address for it opens it there. */
export const openIssue = ref<IssueRef | null>(start.page === 'issue' ? start.issue : null)

/** The pull request on its own page, and the part of it shown beside the diff. */
export const openPull = ref<IssueRef | null>(start.page === 'pull' ? start.ref : null)
/**
 * Two branches compared on a page of their own, as a pull request from one into the other would show them before
 * there's one: its parts are the pull request's, but for the conversation and the stack.
 */
export const openCompare = ref<CompareAddress | null>(start.page === 'compare' ? start.compare : null)
/** What the page of its own reads: the pull request, or the two branches compared once both are named. */
export const openSubject = computed<IssueRef | CompareRef | null>(
  () => openPull.value ?? (isComplete(openCompare.value) ? openCompare.value : null),
)
/** The open page of its own on GitHub: the pull request, or its compare page, whatever it names. */
export const openOnGitHub = computed(() => {
  if (openPull.value) return pullUrl(openPull.value)
  return openCompare.value ? compareUrl(openCompare.value) : null
})
/** Its key, which changes only when another one opens. */
export const openSubjectKey = computed(() => (openSubject.value ? subjectKey(openSubject.value) : null))
export const pullPart = ref<PullPart>(atOf(start)?.part ?? 'conversation')
/** The commits the diff shows, as the address names them. Null for all the changes. */
export const pullScope = ref<Run | null>(atOf(start)?.run ?? null)
// The page the commits shown are on, which keeps them where its address doesn't name them.
let scopeFor = openSubjectKey.value
watch(pullScope, () => (scopeFor = openSubjectKey.value), { flush: 'sync' })

function address(ws: string | undefined, search: string, issue: IssueRef | null = null): string {
  const params = new URLSearchParams(ws ? { [WORKSPACE_PARAM]: ws } : {})
  for (const [key, value] of new URLSearchParams(search)) params.append(key, value)
  if (issue) params.set(ISSUE_PARAM, formatRef(issue))
  return params.size ? `?${params}` : ''
}

// The list's address carries its filters and the open issue. The repositories' address only names the workspace.
function link(to: Page, ws: string | undefined, search: string, issue: IssueRef | null = null): string {
  return to === 'repos' ? `${BASE}${REPOS_PATH}${address(ws, '')}` : `${BASE}/${address(ws, search, issue)}`
}

// Beside a part that doesn't name them, the commits shown last until a reload.
const pullLink = (pull: PullAddress, ws: string | undefined) => `${pullPath(pull)}${address(ws, '')}`
const compareLink = (compare: CompareAddress, at: At, ws: string | undefined) =>
  `${comparePath(compare)}${address(ws, compareQuery(at))}`

// Keeps the entry's state, which says whether opening the issue added the entry: see closeIssue().
watch(
  [query, () => activeWorkspace.value?.id, page, openIssue, openPull, pullPart, pullScope, openCompare],
  ([search, ws, current, issue, pull, part, scope, compare]) => {
    let next: string
    if (current === 'pull' && pull) next = pullLink({ ref: pull, part, run: scope }, ws)
    else if (current === 'compare' && compare) next = compareLink(compare, { part, run: scope }, ws)
    else next = link(isOwnPage(current) ? 'items' : current, ws, search, issue)
    if (next !== location.pathname + location.search) history.replaceState(history.state, '', next + location.hash)
  },
  { immediate: true },
)

/** A page's address: the list's with its filters as they are. */
export const pageLink = (to: Page) => link(to, activeWorkspace.value?.id, query.value)

/** Opens a page as a new entry in the browser's history, so Back returns to the one before. */
export function go(to: Page) {
  if (page.value === to) return
  page.value = to
  openIssue.value = null
  openPull.value = null
  openCompare.value = null
  history.pushState(null, '', pageLink(to))
}

/**
 * Opens a page of its own for a pull request or a comparison. One opened from another's page takes over its entry, as
 * a pull request opened from its branches compared does, or the same branches compared with another.
 */
function openOwnPage(to: OwnPage, { part, run }: At, next: string) {
  const from = page.value
  const replace = isOwnPage(from)
  if (!replace) openedFrom.value = from
  openIssue.value = null
  pullPart.value = part
  pullScope.value = run
  page.value = to
  if (replace) history.replaceState(history.state, '', next)
  else history.pushState({ [OWN]: { load: PAGE_LOAD, from } }, '', next)
}

/** Opens a pull request on its own page: on a part, and the commits a link names. */
export function showPull(pull: IssueRef, part: PullPart, run: Run | null = null) {
  openCompare.value = null
  openPull.value = pull
  openOwnPage('pull', { part, run }, pullLink({ ref: pull, part, run }, activeWorkspace.value?.id))
}

/** Names the base a comparison's address left out, its repository's default branch, once that's known. */
export function fillBase(repo: string, base: string) {
  const named = openCompare.value
  if (named && !named.base && named.repo.toLowerCase() === repo.toLowerCase()) openCompare.value = { ...named, base }
}

/**
 * Opens what a pasted link names, GitHub's or Zimam's, instead of searching for its text: a pull request, an issue or
 * two branches compared, at the part and the commits it names.
 */
export function pasteLink(event: ClipboardEvent) {
  const place = parseLink(event.clipboardData?.getData('text') ?? '')
  if (!place) return
  event.preventDefault()
  showPlace(place)
}

/**
 * Zimam's page for a listed item, on a part: a pull request's, a branch compared with its repository's default branch,
 * or an issue beside the list. Null while its repository isn't loaded.
 */
export function itemPlace(item: ListItem, part: PullPart = 'files'): Place | null {
  const branches = itemBranches(item)
  if (branches) return { page: 'compare', compare: branches, part, run: null }
  const where = itemRef(item)
  if (!where) return null
  return item.kind === 'pr' ? { page: 'pull', ref: where, part, run: null } : { page: 'issue', issue: where }
}

/** A page's address in a link, in the workspace. An issue's is GitHub's, which opens it beside the list. */
export function placeLink(place: Place): string {
  const ws = activeWorkspace.value?.id
  if (place.page === 'pull') return pullLink(place, ws)
  if (place.page === 'compare') return compareLink(place.compare, place, ws)
  return `${issuePath(place.issue)}${address(ws, '')}`
}

/** Opens a page of Zimam's a link names. An issue opens beside the list, from any page. */
export function showPlace(place: Place) {
  if (place.page === 'pull') showPull(place.ref, place.part, place.run)
  else if (place.page === 'compare') showCompare(place.compare, place.part, place.run)
  else {
    go('items')
    showIssue(place.issue)
  }
}

/** Opens two branches compared on their own page, or the page that asks for them: on the files, or as a link names. */
export function showCompare(compare: CompareAddress, part: PullPart = 'files', run: Run | null = null) {
  openPull.value = null
  openCompare.value = compare
  openOwnPage('compare', { part, run }, compareLink(compare, { part, run }, activeWorkspace.value?.id))
}

/** The issue, pull request or branch closed last, for its row in the list to take the focus back. */
export const closedLast = ref<IssueRef | CompareAddress | null>(null)
watch([openIssue, openPull, openCompare], ([issue, pull, compare], [issueBefore, pullBefore, compareBefore]) => {
  const closed = (!issue && issueBefore) || (!pull && pullBefore) || (!compare && compareBefore)
  // A copy, so closing the same one again counts as news.
  if (closed) closedLast.value = { ...closed }
})

/** Whether a listed item is what was closed last. */
export const wasClosed = (item: ListItem, closed: IssueRef | CompareAddress) =>
  'number' in closed ? sameRef(itemRef(item), closed) : sameHead(itemBranches(item), closed)

/** The address of the page leaving the pull request or the comparison goes to. */
export const leaveLink = computed(() => pageLink(openedFrom.value))

/** Leaves the pull request or the comparison for the page it was opened from, or the list when its address opened it. */
export function leavePull() {
  if (ownOf(history.state).load === PAGE_LOAD) history.back()
  else go(openedFrom.value)
}

// What an entry added by opening an issue remembers: the page load that added it, and the filters it was opened over.
// An entry outlives a reload, but the one before it then belongs to the page that was, and going back loads the app.
const OPENED = 'zimamIssue'
const PAGE_LOAD = randomId()
// Set while going back over that entry, until the browser gets there.
let closing = false

/**
 * Opens an issue beside the list, as a new entry in the browser's history, so Back closes it. One opened in its place
 * takes over that entry, so Back doesn't step through every issue read.
 */
export function showIssue(issue: IssueRef) {
  if (closing || sameRef(openIssue.value, issue)) return
  const next = link('items', activeWorkspace.value?.id, query.value, issue)
  if (openIssue.value) history.replaceState(history.state, '', next)
  else history.pushState({ [OPENED]: { load: PAGE_LOAD, over: query.value } }, '', next)
  openIssue.value = issue
}

/**
 * Closes the issue. When this page load added the entry by opening it, and the filters are as they were, it goes back
 * over the entry, so Back doesn't open the issue again. Otherwise the entry stays, without the issue.
 */
export function closeIssue() {
  if (!openIssue.value || closing) return
  const opened = history.state?.[OPENED]
  if (opened?.load !== PAGE_LOAD || opened.over !== query.value) {
    openIssue.value = null
    history.replaceState(history.state, '', link('items', activeWorkspace.value?.id, query.value))
    return
  }
  closing = true
  history.back()
  // Should the browser not get there, the issue closes all the same.
  setTimeout(() => {
    if (!closing) return
    closing = false
    openIssue.value = null
  }, 1000)
}

addEventListener('popstate', () => {
  closing = false
  // The entry's own workspace first: its filters, and what it opens, are that workspace's, and land after the switch's.
  const named = new URLSearchParams(location.search).get(WORKSPACE_PARAM)
  if (named && named !== activeWorkspace.value?.id && settings.workspaces.some((ws) => ws.id === named))
    settings.activeWorkspaceId = named
  const route = routeNow()
  page.value = pageOf(route)
  // The same filters, as when an issue closes, would still be new lists: the list would look through every item again.
  const next = fromQuery(location.search)
  if (page.value === 'items' && toQuery(next) !== query.value) Object.assign(filters, next)
  openIssue.value = route.page === 'issue' ? route.issue : null
  openPull.value = route.page === 'pull' ? route.ref : null
  openCompare.value = route.page === 'compare' ? route.compare : null
  const at = atOf(route)
  if (at) {
    pullPart.value = at.part
    // Another part's address doesn't name the commits: they stay as they were on the same page, and go on another.
    if (namesRun(at.part)) pullScope.value = at.run
    else if (openSubjectKey.value !== scopeFor) pullScope.value = null
  }
  openedFrom.value = fromOf(history.state)
})

/** The address of the list with these filters, on top of the defaults. */
export function itemsLink(picked: Partial<Filters>): string {
  return link('items', activeWorkspace.value?.id, toQuery({ ...defaultFilters(), ...picked }))
}

/** Opens the list with these filters, on top of the defaults. */
export function showItems(picked: Partial<Filters>) {
  Object.assign(filters, defaultFilters(), picked)
  go('items')
}

// Another workspace starts the list's filters and open issue anew, at once, so going back or forward to an entry of it
// can put the entry's own after.
watch(
  () => activeWorkspace.value?.id,
  (_, previous) => {
    if (!previous) return
    resetFilters()
    openIssue.value = null
  },
  { flush: 'sync' },
)

export function resetFilters() {
  Object.assign(filters, defaultFilters())
}

/** What the list looks through: the issues and pull requests, and the reader's branches without one. */
function* listed(): Iterable<ListItem> {
  yield* items.value.values()
  yield* ownBranches.value
}

export const result = computed(() => applyFilters(listed(), filters, context.value))

export const viewCounts = computed(() => {
  const views = activeWorkspace.value?.views ?? []
  const counts = countEach(
    listed(),
    views.map((view) => fromQuery(view.query)),
    context.value,
  )
  return new Map(views.map((view, index) => [view.id, counts[index]]))
})

export const activeView = computed(
  () => activeWorkspace.value?.views.find((view) => view.query === query.value) ?? null,
)

export const isDefault = computed(() => query.value === toQuery(defaultFilters()))

export function viewName(view: View): string {
  return view.name ?? i18n.global.t(`presets.${view.preset}`)
}

const lastViewId = ref<string | null>(null)
export const lastView = computed(
  () => activeWorkspace.value?.views.find((view) => view.id === lastViewId.value) ?? null,
)

export const viewDialog = reactive({ open: false, viewId: null as string | null, name: '' })

export function openView(view: View) {
  Object.assign(filters, fromQuery(view.query))
  lastViewId.value = view.id
  go('items')
}

export function askToSave() {
  Object.assign(viewDialog, { open: true, viewId: null, name: '' })
}

export function askToRename(view: View) {
  Object.assign(viewDialog, { open: true, viewId: view.id, name: viewName(view) })
}

export function submitViewDialog() {
  const ws = activeWorkspace.value
  const name = viewDialog.name.trim()
  if (!ws || !name) return
  const view = ws.views.find((other) => other.id === viewDialog.viewId)
  if (view) {
    view.name = name
  } else {
    const created: View = { id: randomId(), name, query: query.value }
    ws.views.push(created)
    lastViewId.value = created.id
  }
  viewDialog.open = false
}

export function updateView(view: View) {
  view.query = query.value
}

export function deleteView(view: View) {
  const ws = activeWorkspace.value
  if (ws) ws.views = ws.views.filter((other) => other.id !== view.id)
}

export function viewLink(view: View): string {
  return `${location.origin}${link('items', activeWorkspace.value?.id, view.query)}`
}

/**
 * The items of a kind the list shows, in its order, as `place` says where each is, and the one before and after the
 * open one, which `isOpen` knows, among them.
 */
function around<T>(kind: ListedKind, place: (item: ListItem) => T | null, isOpen: (each: T) => boolean) {
  return computed(() => {
    const shown = result.value.items.flatMap((item) => (item.kind === kind ? (place(item) ?? []) : []))
    const at = shown.findIndex(isOpen)
    return {
      previous: at > 0 ? shown[at - 1] : null,
      next: at >= 0 ? (shown[at + 1] ?? null) : null,
      at,
      of: shown.length,
    }
  })
}

/** The issues or the pull requests the list shows, in its order, and the one before and after `open` among them. */
export const neighborsIn = (kind: 'issue' | 'pr', open: () => IssueRef | null) =>
  around(kind, itemRef, (each) => sameRef(each, open()))

// Moving between the list's pull requests from one's page, and between its branches from a branch's.
const pullNeighbors = neighborsIn('pr', () => openPull.value)
const branchNeighbors = around('branch', itemBranches, (each) => sameHead(each, openCompare.value))
/** The open page's neighbors in the list: its pull requests, or its branches for two branches compared. */
export const neighbors = computed(() => (openCompare.value ? branchNeighbors.value : pullNeighbors.value))
export function moveTo(to: IssueRef | CompareAddress | null) {
  if (!to) return
  if ('number' in to) showPull(to, pullPart.value)
  else showCompare(to)
}
