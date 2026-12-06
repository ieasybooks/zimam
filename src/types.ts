export const LOCALES = ['ar', 'en'] as const
export const THEMES = ['system', 'light', 'dark'] as const
export const DENSITIES = ['comfortable', 'compact'] as const
export const ROW_PARTS = ['labels', 'author', 'assignees', 'comments', 'review', 'checks', 'size'] as const
export const PRESETS = ['open', 'issues', 'prs', 'awaiting', 'mine', 'quiet', 'archive'] as const

/** What the sync reads for the list: issues and pull requests. */
export const ITEM_KINDS = ['issue', 'pr'] as const
/** What the list shows: those, and the reader's own branches that have no pull request yet. */
export const LISTED_KINDS = [...ITEM_KINDS, 'branch'] as const
export const ITEM_STATES = ['open', 'closed', 'merged'] as const
/** `required` waits on a review GitHub requires. `optional` needs none: the branch doesn't require one. */
export const REVIEWS = ['draft', 'required', 'optional', 'approved', 'changes'] as const
export const CHECKS = ['success', 'failure', 'pending'] as const
/** Whether an open pull request conflicts with its base branch. */
export const MERGES = ['conflicts', 'clean'] as const
/** How an item involves the person whose token reads it. */
export const INVOLVEMENTS = ['review', 'assigned', 'authored'] as const

export type Locale = (typeof LOCALES)[number]
export type Theme = (typeof THEMES)[number]
export type Density = (typeof DENSITIES)[number]
export type RowPart = (typeof ROW_PARTS)[number]
export type RowParts = Record<RowPart, boolean>
export type Preset = (typeof PRESETS)[number]

export type ItemKind = (typeof ITEM_KINDS)[number]
export type ListedKind = (typeof LISTED_KINDS)[number]
export type ItemState = (typeof ITEM_STATES)[number]
/** An issue is open, or closed as done, as not planned or as a duplicate. */
export type IssueState = 'open' | 'completed' | 'notPlanned' | 'duplicate'
/** A pull request is open, a draft, merged, or closed without merging. */
export type PullState = 'open' | 'draft' | 'merged' | 'closed'
export type Review = (typeof REVIEWS)[number]
/** Where a pull request stands on review: a verdict, someone still asked to review, or what its branch's rules ask. */
export type ReviewStanding = 'approved' | 'changes' | 'awaiting' | Review
export type Checks = (typeof CHECKS)[number]
export type Merge = (typeof MERGES)[number]
export type Involvement = (typeof INVOLVEMENTS)[number]

export const SOURCE_KINDS = ['org', 'user', 'repo'] as const
export type SourceKind = (typeof SOURCE_KINDS)[number]

export interface Source {
  kind: SourceKind
  /** A user or organization login, or `owner/name` for a single repository. */
  name: string
  /** The ids of the only repositories an account brings. Without it, it brings all of them, new ones too. */
  only?: string[]
}

export interface View {
  id: string
  /** A name the person typed. Views Zimam made have a `preset` instead, so they follow the language. */
  name?: string
  preset?: Preset
  /** The filters, as the URL's search string. */
  query: string
}

export interface Workspace {
  id: string
  name: string
  token: string
  sources: Source[]
  views: View[]
  /** Repositories kept at the top of the repositories page, by id, in the order they were put in. */
  pinned: string[]
}

// How posts and diffs read: bots' posts, in the issue panel too, then the pull request page's own.
export const BOT_POSTS = ['show', 'collapse', 'hide'] as const
export const LONG_LINES = ['wrap', 'scroll'] as const
export const DIFF_VIEWS = ['split', 'unified'] as const
export const FILE_MODES = ['all', 'one'] as const
export const FILE_ORDERS = ['areas', 'folders'] as const
export const CODE_THEMES = [
  'zimam',
  'github',
  'vscode',
  'one',
  'catppuccin',
  'solarized',
  'rose-pine',
  'gruvbox',
] as const
export type BotPosts = (typeof BOT_POSTS)[number]
export type LongLines = (typeof LONG_LINES)[number]
export type DiffView = (typeof DIFF_VIEWS)[number]
export type FileMode = (typeof FILE_MODES)[number]
export type CodeTheme = (typeof CODE_THEMES)[number]
export type FileOrder = (typeof FILE_ORDERS)[number]

// What a pull request's files are about.
/**
 * The areas, in the order a diff's files are read in, and so drawn and listed: what the change stores, then what does
 * it, then what shows it, then what checks and tells of it, and last what builds and ships it.
 */
export const AREAS = [
  'database',
  'backend',
  'code',
  'mobile',
  'frontend',
  'translations',
  'tests',
  'docs',
  'data',
  'assets',
  'deps',
  'config',
  'ci',
  'infra',
] as const
export type Area = (typeof AREAS)[number]

export const RULE_KINDS = ['area', 'generated', 'lines'] as const
export type RuleKind = (typeof RULE_KINDS)[number]

/**
 * A rule the reader set for some files, by a pattern as .gitattributes writes them, in one repository or, with none,
 * every one: the area they count as, whether they're generated, or how their long lines read.
 */
export type Rule = { id: string; pattern: string; repo: string | null } & (
  | { kind: 'area'; value: Area }
  | { kind: 'generated'; value: boolean }
  | { kind: 'lines'; value: LongLines }
)
export type RuleOf<Kind extends RuleKind> = Extract<Rule, { kind: Kind }>
/** What a rule does: its kind and its value. */
export type Does = { [Kind in RuleKind]: Pick<RuleOf<Kind>, 'kind' | 'value'> }[RuleKind]
/** A rule before it's kept, without its id. */
export type NewRule = { [Kind in RuleKind]: Omit<RuleOf<Kind>, 'id'> }[RuleKind]

/** What a rule of each kind can do. */
export const RULE_VALUES = {
  area: AREAS,
  generated: [true, false],
  lines: LONG_LINES,
} as const satisfies { [Kind in RuleKind]: readonly RuleOf<Kind>['value'][] }

export interface Settings {
  /** Which of the changes in settings.ts these settings have had. */
  version: number
  /** How posts by bots show: as any other, folded to a line, or not at all. */
  bots: BotPosts
  longLines: LongLines
  diffView: DiffView
  /** Every changed file in one scroll, or one at a time. A pull request can override it. */
  files: FileMode
  /** A diff's files by their areas, in the order they're read in, or by their folders. */
  fileOrder: FileOrder
  /** Hide changes in whitespace alone. */
  ignoreSpace: boolean
  /** The colors of code in diffs: Zimam's own, or another tool's, each light or dark as Zimam is. */
  codeTheme: CodeTheme
  /** The reader's own rules for files, over what the repositories and Zimam say of them. */
  rules: Rule[]
  locale: Locale
  theme: Theme
  density: Density
  show: RowParts
  workspaces: Workspace[]
  activeWorkspaceId: string | null
}

/** A repository without its counts, as the lists of what someone contributed to show it. */
export interface RepoBasics {
  id: string
  owner: string
  ownerAvatar: string
  name: string
  fullName: string
  description: string | null
  language: Language | null
  isPrivate: boolean
  isArchived: boolean
  /** The last push to any branch. */
  pushedAt: string | null
}

export interface Repo extends RepoBasics {
  openIssues: number
  openPrs: number
  issues: number
  prs: number
}

/** The person whose token reads a workspace, and the open pull requests that ask them, or a team of theirs, to review. */
export interface Me {
  login: string | null
  requested: Set<string>
}

/** Nobody yet: before the first answer names the person. */
export const noOne = (): Me => ({ login: null, requested: new Set() })

export interface Language {
  name: string
  color: string | null
}

export interface Person {
  login: string
  avatarUrl: string
}

export interface Label {
  name: string
  color: string
}

export interface Item {
  id: string
  kind: ItemKind
  repoId: string
  number: number
  title: string
  url: string
  state: ItemState
  notPlanned: boolean
  author: Person | null
  assignees: Person[]
  labels: Label[]
  comments: number
  createdAt: string
  updatedAt: string
  review: Review | null
  checks: Checks | null
  /** Unknown until GitHub has worked it out, and for issues. */
  merge: Merge | null
  /** Lines added and removed, for pull requests. */
  diff: { additions: number; deletions: number } | null
  /** Where a pull request sits in a stack of them. A copy kept from before Zimam read stacks has none either. */
  stack?: StackPlace
}

/**
 * A pull request's place in a stack: GitHub's stacked pull requests, each on the branch of the one below, the bottom
 * one on the stack's base. The stack has a number of its own, among the repository's issues and pull requests.
 */
export interface StackPlace {
  number: number
  /** From the bottom, 1 first. */
  position: number
  size: number
}

/** One of the reader's branches without a pull request, as the list shows it: titled by its name, with no number. */
export interface BranchItem extends Omit<Item, 'kind' | 'number'> {
  kind: 'branch'
  branch: string
  /** The commit it's at, whose checks are its. */
  head: string
  number: null
}

/** What the list shows. */
export type ListItem = Item | BranchItem
