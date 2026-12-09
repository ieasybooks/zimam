# Zimam

Every issue and pull request across your GitHub organizations, in one fast, filterable list.

**[zimam.codes](https://zimam.codes)** · Arabic and English

[![CI](https://github.com/ieasybooks/zimam/actions/workflows/ci.yml/badge.svg)](https://github.com/ieasybooks/zimam/actions/workflows/ci.yml)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshot-dark.webp">
  <img alt="Zimam showing the open issues and pull requests of the nuxt organization" src="docs/screenshot-light.webp">
</picture>

## Features

- **One list across sources.** A workspace mixes organizations, user accounts and single repositories. An account brings all its repositories, new ones included, or only those you pick. Keep as many workspaces as you like.
- **Find your contributions.** A workspace's sources can include the repositories you contributed to anywhere on GitHub: committed to, opened pull requests or issues in, or reviewed. Search them by name or description, filter by kind of contribution, account and archived state, sort by what you opened last or most, and add the ones you want. Settings has a shortcut to them.
- **Faceted filters with live counts.** Type, state, active or archived repository, account, repository, label, author, assignee, what involves you, review, checks, conflicts and last activity. Each value shows how many items picking it would give.
- **Typed filters.** The search box takes qualifiers like `author:name`, `label:bug,docs`, `repo:name`, `stack:12`, `is:draft` and `no:assignee`, and a minus before one leaves its matches out: `-author:renovate`.
- **Pull requests at a glance.** Each open pull request shows its checks, whether a review is required, approved or asked to change, whether it conflicts with its base branch, and its size. Its checks icon opens the list of checks with links to their logs, and to the Checks part of its page. Sorting by "Ready to merge" puts approved, passing pull requests first.
- **Read issues in Zimam.** Click an issue to read its description and comments, with their images and videos, beside the list, or over it on a smaller screen, in Zimam's type and colors. Its ↑ and ↓ buttons go to the previous or next issue in the list, and the address names the open one. Reading is read-only: replying stays on GitHub.
- **Review pull requests in Zimam.** A pull request opens on its own page, at GitHub's address on Zimam's host. Zimam diffs each changed file itself, with highlighted code and review threads under their lines, and keeps the files, conversation, commits and checks in a column beside the diff. Code is colored in the language GitHub gives its file, by the file's name, its extension or the program a script's first line runs. Pick a commit, or a run of them with Shift, to see only what they changed. Tick files as viewed in all the changes or commit by commit: ticks on the commits add up to all the changes, a folder whose files are all viewed folds, and they're remembered in the browser with what's new since your last visit. The files column's menu folds or unfolds every folder in the tree, or every file's diff, at once. Generated files are left out, by your own rules, the repository's `.gitattributes` and GitHub's list. Lines the pull request moved, within a file or to another, have colors of their own and a bar beside them, so a move shows where it starts and ends. A label over the first line says where they went or came from and whether they changed on the way. The label leads to the other end. Click a file's path or a commit's ID to copy it. Reviewing is read-only: comments and approvals stay on GitHub.
- **Open GitHub's links in Zimam.** Swap `github.com` for `app.zimam.codes`, or for `zimam.codes`, in a link to a pull request, an issue or two branches compared, and it opens in Zimam, GitHub's newer `/changes` address for a pull request's files too. Any other GitHub link goes on to GitHub: from `zimam.codes`, one of a repository or below it, which its 404 page sends on to the app. Paste such a link, GitHub's or Zimam's, into either search box to open it.
- **Review a branch before its pull request.** Compare two branches at GitHub's compare address, `/owner/repo/compare/main...branch`, on the same page a pull request opens on, without its conversation: its files, commits and checks beside the diff. Open it from a repository's Compare button, which lists the branches pushed last, or paste a compare link, GitHub's or Zimam's, into either search box. A fork's branch works as `owner:branch`. Open pull request takes you to GitHub's form for it; once it's open, the page says so and opens it in Zimam, where the files you ticked are still ticked.
- **What a pull request is about.** The Areas part says how much of a pull request, or of the commits shown, is the frontend, the backend, mobile, code of neither side, the database, translations, tests, docs, data and content, assets, dependencies, CI, infrastructure, and config and tooling: largest first, with each area's lines added and removed, its files, and how many of them you viewed. A row, or a part of the bar over it or over the files, narrows the tree and the diff to that area, and `Esc` shows them all again. Each file carries its area beside its name, with why it's there, as "In a Next.js app, `pages/api/` is the backend". The tag opens a card that says how Zimam reads the file: its area, whether it's generated, and whether its long lines wrap or scroll. Any of them changes with a rule for the file, its folder or its type, in that repository or every one, so Markdown can wrap while code scrolls. Your rules are listed in Settings, where you can change them or add more. Generated and vendored files aren't counted.
- **Stacked pull requests.** A pull request in one of GitHub's stacks says where it sits, like "2 of 4", and which open pull requests below it it waits on: merging it merges them too. Its place lists the whole stack, bottom first, merged layers too. On its page, the Stack part lists the stack's base, then the layers up to the top, read down the page as the commits are, each with its checks, reviews, conflicts and how many of its files you viewed, and says what merging this one would merge with it and what stands in the way, as a layer closed below it. `{` and `}` step to the previous and next layer, on the part you're on, and the base a layer goes into links to the layer below. Moving to another layer keeps the Stack part as it was, scrolled where you left it, while that layer loads. Next commit, `]`, goes on from a layer's last commit to the next layer's first, and Previous commit, `[`, back from a layer's first to the last of the layer below. Merging and restacking stay on GitHub.
- **Your branches in the list.** Branches you pushed to in the last month that have commits of their own and no pull request yet show beside issues and pull requests, with their last commit's checks and a Branches filter of their own. One opens compared with its repository's default branch, and Shift J and Shift K step to the next and previous. Once its pull request is opened, the pull request takes its place. Zimam finds them in the activity of each repository pushed to in that month: a request for every 100 of your changes there, which GitHub answers for free while nothing changed, then a query for every 25 branches found. When GitHub asks Zimam to wait, it waits.
- **People.** Every name and picture links to the person's GitHub page, with a card about them on hover or focus.
- **Keyboard.** `?` lists the shortcuts. `/` searches, `1`–`9` open saved views, and `j` and `k` move through rows, issues and a diff's changes. A pull request has keys for its parts, its commits, its files and its folders, and in a stack for the layers below and above. Shortcuts follow where the keys are, so they work with an Arabic layout too.
- **What involves you.** Pull requests that ask you or your team for a review, and what you opened or are assigned to.
- **Repositories page.** Every repository in the workspace with its open issues and pull requests, those awaiting a required review, failing checks or conflicting, its last activity, and bars of what was opened each week over six months. Each count opens the list it counts. Pin the repositories you watch to keep them on top, in the order you drag them into, whatever the sort.
- **Views are URLs.** Save filter sets in the sidebar; every screen is a link you can share or bookmark.
- **Near-live.** Changes appear within a minute while the tab is open, and the rows that changed are marked.
- **Fast.** Opens from a local cache in under a second and scrolls thousands of rows with virtual rendering.
- **Installable.** Install it as an app on a computer or phone. It opens without a network and shows what was saved.
- **Arabic and English.** Right-to-left layout, Arabic plural forms, and search that folds Arabic spelling variants (hamza, tā' marbūṭa, diacritics).
- Light and dark themes, comfortable or compact rows.

## How it works

Zimam is a static single-page app with no backend: the browser calls GitHub's GraphQL API directly, with the token you give it.

- **First load.** Open issues and pull requests load first, per repository, four at a time. The closed history then loads in the background, in 45-second slices with a check for changes before each one, and resumes where it stopped. Each page holds as many items as still cost one point: 74 issues, or 49 open pull requests with their checks.
- **Updates.** Every minute, a search for issues and one for pull requests per eight sources find everything updated since the last check (`updated:>=`, with a 10-minute overlap for the search index's lag). They're apart because a fine-grained token's search finds nothing without `is:issue` or `is:pr`. Rows that changed are marked for a few seconds. An account with only some repositories picked is still searched as a whole, and changes elsewhere in it are dropped; the repositories it leaves out are never read.
- **Quiet minutes are free.** When the last search found nothing, Zimam first asks GitHub's REST API for each source's most recently updated issue, with the ETag of its last answer. An unchanged answer costs nothing, and when every source is unchanged the search is skipped. It still runs at least every 5 minutes. Organizations use one address for all their repositories when the token may read it, and each active repository otherwise.
- **What search can't see.** A finished CI run doesn't change a pull request's `updatedAt`, and neither does its base branch moving on, so the checks, reviews and conflicts of open pull requests in active repositories are read again on their own, 50 at a time: every minute while checks run, every 5 minutes while they fail, every 15 otherwise. Review requests can go to a team, so a search for `review-requested:@me` finds them every 5 minutes. Deleted and transferred items are caught by refetching the open items every 6 hours, and only what GitHub reports as gone is removed.
- **Rate limits.** GitHub's hourly allowance is shared by every tool on your account. Zimam leaves 2% of it for the others, loads history only while more than 15% remains, and pauses until the reset time GitHub reports. When GitHub asks for a pause without a time, each pause in a row doubles, from 30 seconds up to 15 minutes. A request with no answer after 30 seconds is given up on.
- **Finding your contributions.** GitHub lists the repositories you recently committed to, opened pull requests or issues in, or reviewed, in one query. Your pull requests and issues, the latest 1,000 of each, 100 a page, add the older ones and the counts. A fine-grained token can't read GitHub's contribution calendar, so Zimam doesn't use it. What you add becomes a repository of its own in the workspace.
- **Reading an issue.** One query reads the issue and its first 100 comments as GitHub renders them, for one point, and each further 100 comments cost another. GitHub signs the image and video links in that HTML for five minutes, so an answer is reused for a minute at most, and read again when the list sees the issue change. A video whose link ran out reads its post again for a fresh one, for one point, and goes on from where it was.
- **Reading a pull request.** One query reads the pull request with its conversation and review threads, for about 2 points. Its changed files come from one REST comparison of its base and head, which lists up to 300 files; a larger pull request lists them 100 at a time. The files' texts come from GraphQL, 100 files for 1 point, each cut at 512 KB. A commit's own changes are one more comparison, read the first time they're shown, and a person's card reads their profile once a session, for 1 point.
- **Moved lines.** Once every file's text is read, Zimam looks for moves across all the pull request's files, or the commits' when some are picked, with git's `--color-moved` walk over its own diffs. It keeps a move only when it's sure: 2 lines or more, with at least 20 letters and digits in lines that appear exactly once among all the old texts and once among all the new ones. A move edited in up to 3 lines in a row is still one move, and its edits are marked against the lines it came from. Lines compare as the diff compares them: with changes in spacing hidden, a line moved to another level of indentation is the same line, except where indentation means something, as in YAML or Python. Generated files are left out.
- **Areas.** Most files say their area by their path, as Linguist and labeler setups read them: a test folder, a lockfile, a workflow, a migration, a locale file, a Dockerfile, an image. Code is the hard part, as the same `app/` is the backend in Rails and the frontend in Next.js, so it goes by the framework of the nearest project around it: the names in each folder the changed files are in, up to four deep, a point for every 100 folders, and the manifests in them, such as `package.json`, `Gemfile` or `pyproject.toml`, a point for every 100. A monorepo's root speaks only by its own config files, and a project that can't place a file leaves it to the one around it. Your rules come first, then the repository's `linguist-documentation` and `linguist-vendored` marks.
- **Stacks.** A pull request's place in its stack comes with it in every list and search, and with its checks, for no more points: a layer put on top changes no update time. A layer's page reads its stack's layers with it, and reads itself again when the list hears news of any of them, as checks that failed. Refresh (`r`) reads the other layers' files again too, for your ticks on GitHub. Once the Stack part is on screen, each other open layer lists its files with your ticks on GitHub, a point for every 100, and their `.gitattributes` come in one more query. Files you ticked in Zimam add their versions at both ends, 50 files to a point, as ticks hold versions.
- **Offline.** A service worker keeps the app's own files, never GitHub's responses, so the app opens without a network and shows the cached list. Syncing resumes as soon as the connection is back. A new version waits until you reload.
- **Storage.** Each workspace's items are cached in IndexedDB, settings and views in `localStorage`. With several tabs open, one tab syncs (Web Locks) and the others pick up its cache (BroadcastChannel).
- **Filtering** is one pass over the cached items, so results and counts update as you click. Filters live in the URL's query string.

## Security

- Your token stays in your browser's storage and is sent only to `api.github.com`.
- A Content Security Policy enforces it: the page can connect only to GitHub's API and Cloudflare Web Analytics, and load images and videos only from GitHub's hosts for them (`*.githubusercontent.com`), which also proxy the outside images people link to.
- Issue text is cleaned again with DOMPurify before it is shown, though GitHub cleans it too: only text, links, images, videos GitHub holds, code, tables and lists stay. A link to a pull request, an issue or two branches compared opens in Zimam. Any other link opens in a new tab that can't reach Zimam's page.
- Settings exports leave tokens out.

## Tokens

Read access is enough. Each workspace keeps its own token.

| Token                                                                                                                                                                                                           | Reaches                                   | Permissions                                                              |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- | ------------------------------------------------------------------------ |
| [Fine-grained](https://github.com/settings/personal-access-tokens/new?name=Zimam&description=Read-only+access+for+Zimam&expires_in=90&contents=read&issues=read&pull_requests=read&metadata=read&statuses=read) | One organization or account, as its owner | Contents, issues, pull requests, metadata and commit statuses: read-only |
| [Classic](https://github.com/settings/tokens/new?scopes=repo,read:org&description=Zimam)                                                                                                                        | Every organization you belong to          | `repo` and `read:org` (without `repo`, public repositories only)         |

## Stack

Vue 3, Nuxt UI, vue-i18n, TanStack Virtual, DOMPurify, jsdiff, Shiki with GitHub Linguist's list of languages, Vite, Bun, Vitest, oxlint and oxfmt. Hosted as static assets on Cloudflare Workers.

## Development

```sh
mise install     # pinned Bun and Node
bun install
mise dev         # http://127.0.0.1:5190
mise check       # format, lint and types
mise test        # unit tests
```

The home page is a static site of its own in `home/`, in English at `/` and in Arabic at `/ar/`. `bun run home:dev`
serves it on http://127.0.0.1:5210, and `bun run home:build` builds it into `dist-home/`.

In development, the setup screen can use your `gh` CLI's token, so there is nothing to paste.

`main` deploys to Cloudflare Workers from GitHub Actions once its checks pass: the app to app.zimam.codes and the
home page to zimam.codes.

## The name

Zimam (زمام) means "reins". In 162 AH (778–79 CE), the Abbasid caliph al-Mahdī created the Dīwān al-Zimām, the office that oversaw all the others.
