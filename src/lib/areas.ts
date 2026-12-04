// What each changed file is about: the frontend, the backend, its tests, its docs, and so on. One area for each file.
//
// Nothing in a pull request says. Linguist, GitLab's reviewer roulette and the labeler setups of busy repositories agree
// on most files by their paths: a test folder holds tests, a lockfile is a dependency, a workflow is CI. Code is the
// hard part, as the same `app/` is the backend in Rails and the frontend in Next.js. So code goes by the framework of
// the nearest project around it, read from the names in that project's folder and its manifests. These rules were
// checked on 5,330 files of 387 merged pull requests in 34 repositories.
import type { Listing } from '@/lib/changes'
import type { Area, AreaRule } from '@/types'

import { attributeTest, patternTest } from './generated'

/** The frameworks a project's folder can show, the first that places a file deciding. */
const FRAMEWORKS = [
  'rails',
  'laravel',
  'phoenix',
  'django',
  'next',
  'nuxt',
  'sveltekit',
  'remix',
  'astro',
  'angular',
  'expo',
  'flutter',
  'android',
  'xcode',
  'remotion',
  'node',
  'spa',
  'site',
  'ui',
  'python',
  'server',
] as const
type Framework = (typeof FRAMEWORKS)[number]

/**
 * Why a file is in its area, for the reader to judge it by. `where` names what a rule matched: a folder, with its
 * slash, or the kind of file, as `*.tsx`.
 */
export type Reason =
  | { by: 'rule'; rule: AreaRule }
  | { by: 'attribute'; attribute: string }
  | { by: 'generated' }
  | { by: 'vendored' }
  | { by: 'ci' | 'deps' | 'testConfig' | 'rspec' | 'database' | 'docsName' | 'docs' | 'translations' }
  | { by: 'infra' | 'apiSpec' | 'assets' | 'data' | 'config' | 'extension' | 'unplaced' }
  | { by: 'testName'; name: string }
  | { by: 'testFolder' | 'content' | 'folder'; folder: string }
  /** A rule of the framework's placed it. Code a framework shares between both sides is in the `code` area. */
  | { by: 'framework'; framework: Framework; where: string }
  /** It's in the framework's project, which is all one area but for what its rules place elsewhere. */
  | { by: 'project'; framework: Framework; root: string }
  /** Script or style in a project whose server code is in another language. */
  | { by: 'browser'; framework: Framework }

/** The areas a framework's own rules place files in. */
export type Side = Extract<Area, 'frontend' | 'backend' | 'mobile' | 'code' | 'config'>

/** A file's area, or null for one left out of the areas, as vendored code: and why. */
export interface Placed {
  area: Area | null
  why: Reason
}

/** A folder as GitHub lists it, with the texts of its manifests. */
export interface Folder extends Listing {
  manifests: Record<string, string>
}
/** Folders by their paths with a slash after, as `apps/web/`, and the repository's root as ``. */
export type Folders = ReadonlyMap<string, Folder>

/**
 * The pattern of a rule for a file: the folder it's in, with what's under it, or a file at the root alone, which the
 * slash before it keeps to the root.
 */
export function ruleFor(path: string) {
  const at = path.lastIndexOf('/')
  // Signs a pattern reads, as Next's `[slug]`, and a `#` that would make it a comment, are kept as they are.
  const plain = (at < 0 ? path : path.slice(0, at)).replace(/[[\]*?{}\\]|^#/g, '\\$&')
  return at < 0 ? `/${plain}` : `${plain}/**`
}

/** A rule's pattern as the reader reads it: without the backslashes that keep its signs as they are. */
export const patternName = (pattern: string) => pattern.replace(/\\(.)/g, '$1')

/** Which paths a rule's pattern covers, as the reader matches them. */
export function covers(pattern: string): (path: string) => boolean {
  const test = patternTest(pattern)
  return (path) => !!test?.test(path)
}

/**
 * How narrow a rule's pattern is: by the folders it names before any sign that matches more, deeper narrower, and a
 * file alone narrower than its folder. A pattern that matches at any depth is the broadest. Of the rules that cover a
 * file, the narrowest decides, as counting a folder is about that folder.
 */
export function narrowness(pattern: string) {
  const glob = pattern.trim()
  if (!glob.slice(0, -1).includes('/')) return 0
  const parts = glob.replace(/^\//, '').split('/')
  const folder = parts.at(-1) === '' || parts.at(-1) === '**'
  if (folder) parts.pop()
  const wild = parts.findIndex((part) => /(^|[^\\])[*?[{]/.test(part))
  return wild < 0 ? 2 * parts.length + (folder ? 0 : 1) : 2 * wild
}

const rx = (...parts: string[]) => new RegExp(parts.join('|'))

// --- Paths that say what a file is, whatever the framework ------------------------------------------------------------

const VENDORED = rx(
  String.raw`(^|/)(node_modules|bower_components|vendor|Pods|Carthage)/`,
  String.raw`(^|/)(3rd|[Tt]hird)[-_]?[Pp]arty/`,
  String.raw`(^|/)\.yarn/(releases|plugins|sdks|versions|unplugged)/`,
)
const CI = rx(
  String.raw`(^|/)\.github/(workflows|actions)/`,
  String.raw`(^|/)\.gitlab-ci\.ya?ml$`,
  String.raw`(^|/)\.(gitlab/ci|circleci|buildkite|woodpecker)/`,
  String.raw`(^|/)\.(travis|drone)\.ya?ml$`,
  String.raw`(^|/)Jenkinsfile`,
  String.raw`azure-pipelines[^/]*\.ya?ml$`,
  String.raw`(^|/)(bitbucket-pipelines|appveyor|codemagic)\.ya?ml$`,
  String.raw`(^|/)fastlane/`,
  String.raw`(^|/)\.github/dependabot\.ya?ml$`,
  String.raw`(^|/)(renovate\.json5?|\.renovaterc[^/]*)$`,
)
const DEPS = rx(
  String.raw`(^|/)(package\.json|package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|pnpm-workspace\.yaml|bun\.lockb?|deno\.lock)$`,
  String.raw`(^|/)(Gemfile|Gemfile\.lock|gems\.rb|gems\.locked|[^/]+\.gemspec|composer\.json|composer\.lock)$`,
  String.raw`(^|/)([\w-]*requirements([-._]\w+)?\.(txt|in|pip)|Pipfile|Pipfile\.lock|poetry\.lock|pdm\.lock|uv\.lock|pyproject\.toml|setup\.py|setup\.cfg)$`,
  String.raw`(^|/)(go\.mod|go\.sum|go\.work|Cargo\.toml|Cargo\.lock|mix\.exs|mix\.lock|pubspec\.yaml|pubspec\.lock)$`,
  String.raw`(^|/)(Package\.swift|Package\.resolved|Podfile|Podfile\.lock|Cartfile(\.resolved)?|packages\.config|\.terraform\.lock\.hcl)$`,
  String.raw`(^|/)gradle/[^/]*\.versions\.toml$`,
  String.raw`(^|/)patches/[^/]+\.patch$`,
  String.raw`\.lock$`,
)

// Tests: a test folder, or a file named the way test runners look for. src/main/ is production code whatever it holds.
const TEST_FOLDERS = new RegExp(
  String.raw`(^|/)(tests?|__tests__|__mocks__|__snapshots__|__fixtures__|e2e|cypress|playwright|testdata|test[-_]?fixtures|integration_test|test_driver|androidTest|testFixtures|benches|benchmarks?|[^/]+Tests|[^/]+UITests|src/test)/`,
)
const TEST_NAMES = rx(
  String.raw`\.(test|spec|cy|bench|e2e)\.[cm]?[jt]sx?$`,
  String.raw`\.(test|spec)-d\.[cm]?ts$`,
  String.raw`_test\.(py|go|rb|exs|dart)$`,
  String.raw`_spec\.rb$`,
  String.raw`(Test|Tests|IT|TestCase)\.(java|kt|php|swift|cs|m)$`,
  String.raw`\.stories\.([cm]?[jt]sx?|mdx)$`,
  String.raw`\.feature$`,
)
const TEST_PYTHON = /(^|\/)test_[^/]+\.py$/
const TEST_CONFIGS =
  /(^|\/)((jest|vitest|playwright|cypress|karma|wdio)\.(config|setup|workspace)[^/]*|conftest\.py|\.rspec)$/
const SPEC = /(^|\/)specs?\//
const RSPEC_HELPERS = /(^|\/)spec\/(.*_helper\.rb|support\/|factories\/|fixtures\/)/

const DATABASE = rx(
  String.raw`(^|/)db/([^/]*_)?(migrate/|schema\.rb$|structure\.sql$)`,
  String.raw`(^|/)db/(seeds(\.rb|/)|migration/|changelog/)`,
  String.raw`(^|/)database/(migrations|seeders|factories)/`,
  String.raw`(^|/)migrations/[^/]+\.(py|sql)$`,
  String.raw`(^|/)(alembic/|alembic\.ini$|prisma/|drizzle/|supabase/migrations/)`,
  String.raw`(^|/)priv/[^/]+/(migrations/|seeds\.exs)`,
  String.raw`(^|/)Migrations/[^/]+\.cs$`,
  String.raw`\.(sql|prisma)$`,
)
const CODE =
  /\.(rb|py|js|mjs|cjs|ts|mts|cts|jsx|tsx|go|rs|java|kt|kts|swift|m|mm|c|cc|cpp|h|hpp|cs|php|ex|exs|erl|dart|scala|clj|lua|sh|bash|zsh|ps1|pl|r|jl|zig|nim|vue|svelte|astro|jbuilder|rabl|builder|storyboard|xib|prisma|graphql|gql|proto)$/
const MARKUP =
  /\.(css|scss|sass|less|styl|vue|svelte|astro|tsx|jsx|html?|erb|haml|slim|hbs|ejs|liquid|njk|jinja2?|twig|heex|eex|leex|cshtml|razor)$/
// Markdown with components: docs in docs' folders, content in content's, and elsewhere pages, which projects place.
const MDX = /\.mdx$/
// Templates a server renders can be any language's: these can only be the frontend's.
const SURELY_FRONTEND = /\.(css|scss|sass|less|styl|vue|svelte|astro|tsx|jsx|html?)$/
const SCRIPTS = /\.(sh|bash|zsh|fish|ps1|bat|cmd)$/

// A README, a changelog, a license, a font's license (SIL's OFL), an agent's instructions: docs, unless they're code.
const DOC_NAMES =
  /(^|\/)(README|CHANGELOG|CHANGES|HISTORY|CONTRIBUTING|CODE_OF_CONDUCT|SECURITY|SUPPORT|LICEN[CS]E|COPYING|OFL|AUTHORS|NOTICE|CITATION|AGENTS|CLAUDE|GEMINI|UPGRADING|MIGRATING)([._-][^/]*)?$/
const DOCS = rx(
  String.raw`^([Dd]ocs?|[Mm]an|[Ee]xamples?|[Ss]amples?|[Dd]emos?)/`,
  String.raw`(^|/)([Dd]ocumentation|doc|\.vitepress|\.cursor/rules)/`,
  String.raw`(^|/)\.github/(ISSUE_TEMPLATE|DISCUSSION_TEMPLATE|PULL_REQUEST_TEMPLATE)`,
  String.raw`(^|/)(pull_request_template\.md|\.changeset/[^/]+\.md|\.github/copilot-instructions\.md)$`,
  String.raw`(^|/)(mkdocs\.ya?ml|docusaurus\.config\.[jt]s|\.readthedocs\.ya?ml)$`,
  String.raw`\.(md|markdown|rst|adoc|asciidoc|org)$`,
)
// Code in these folders is there to show how something's used, and counts as docs too.
const SHOWN_CODE = /^([Dd]ocs?|[Ee]xamples?|[Ss]amples?|[Dd]emos?)\//
const TRANSLATIONS = rx(
  String.raw`(^|/)(_?locales?|i18n|l10n|lang|translations|messages)/.*\.(json|ya?ml|po|pot|mo|arb|xliff|xlf|strings|stringsdict|xcstrings|properties|ftl|resx|toml)$`,
  String.raw`\.(po|pot|mo|arb|xliff|xlf|strings|stringsdict|xcstrings)$`,
  String.raw`(^|/)res/values(-[a-z]{2}(-r[A-Z]{2})?|-b\+[^/]+)?/(strings|plurals|arrays)\.xml$`,
  String.raw`(^|/)[a-z]{2}(-[A-Z]{2})?\.lproj/`,
)
const INFRA = rx(
  String.raw`(^|/)([^/]*\.)?[Dd]ockerfile(\.[^/]*)?$`,
  String.raw`(^|/)(\.dockerignore|(docker-)?compose[^/]*\.ya?ml)$`,
  String.raw`\.(tf|tfvars|hcl|tofu|service)$`,
  String.raw`(^|/)(Chart\.yaml|kustomization\.ya?ml|Procfile[^/]*|fly\.toml|wrangler\.(toml|jsonc?)|vercel\.json|netlify\.toml|render\.ya?ml|app\.ya?ml|serverless\.ya?ml|Pulumi[^/]*\.ya?ml|cdk\.json|Caddyfile|Vagrantfile|nixpacks\.toml|railway\.json)$`,
  String.raw`(^|/)config/deploy[^/]*\.ya?ml$`,
  String.raw`(^|/)nginx[^/]*\.conf$`,
  // What a host serves as it is: its headers, redirects and the files that tie apps and domains to the site.
  String.raw`(^|/)(_headers|_redirects|apple-app-site-association|assetlinks\.json|CNAME|\.htaccess)$`,
)
const DEPLOYING = String.raw`(k8s|kubernetes|helm|charts|kustomize|deploy|deployment|infra|infrastructure|terraform|ansible|playbooks|nginx|\.kamal)/`
const INFRA_FOLDERS = new RegExp(String.raw`(^|/)${DEPLOYING}`)
// An app's own code below its source folder can have such a folder too: a clean architecture's `infrastructure/`
// layer, as in a Flutter app's `lib/`, or a frontend's `charts/`.
const APP_LAYERS = new RegExp(String.raw`(^|/)(src|lib|app)/(.*/)?${DEPLOYING}`)
const API_SPECS = /(^|\/)(swagger|openapi)([^/]*\.(ya?ml|json)$|\/)/
const ASSETS = rx(
  String.raw`\.(png|jpe?g|gif|webp|avif|svg|ico|icns|bmp|tiff?|heic|psd|ai|sketch|fig|woff2?|ttf|otf|eot)$`,
  String.raw`\.(mp3|wav|ogg|oga|m4a|aac|flac|opus|mp4|webm|mov|m4v|glb|gltf|lottie|riv|pdf)$`,
  String.raw`(^|/)res/(drawable|mipmap|raw|font)[^/]*/`,
  String.raw`\.xcassets/`,
)
// Content a site or an app shows, as posts or a store's listing: what's in these folders isn't code or docs.
const CONTENT = /(^|\/)(content|_posts|_data|store|metadata)\//
const DATA_FILES = /\.(csv|tsv|ndjson|jsonl|geojson|parquet|sqlite3?|db|xlsx?)$/
const DATA_FOLDERS = /(^|\/)(content|data|_data|_posts|datasets?|seeds?|store|metadata)\//
const FORMATS = /\.(json|ya?ml|xml|csv|tsv|txt|toml)$/

// Tooling: folders of scripts at a repository's or a package's root, and the build and task scripts tools name at the
// root. Other code at the root is its project's, as an Express app's index.js or a Flask app's app.py.
const TOOLING = rx(
  String.raw`^((apps|packages|services)/[^/]+/)?(bin|scripts?|tooling|tools)/`,
  String.raw`^([Gg]ulpfile|[Gg]runtfile|[Dd]angerfile|build|release|publish|fabfile|noxfile|manage)\.([cm]?[jt]s|py|rb)$`,
)
const CONFIG = rx(
  String.raw`(^|/)\.[^/]+$`,
  String.raw`(^|/)\.(vscode|idea|devcontainer|husky|github|zed|claude|mise)/`,
  String.raw`\.config\.[cm]?[jt]s$`,
  String.raw`(^|/)([^/]*\.config|(ts|js)config[^/]*|biome|turbo|nx|lerna|components|eas|app|babel)\.jsonc?$`,
  String.raw`(^|/)(Makefile|GNUmakefile|[^/]+\.mk|Justfile|justfile|Rakefile|Taskfile\.ya?ml|Brewfile|mise\.toml|lefthook\.ya?ml|CODEOWNERS|tox\.ini|pytest\.ini|mypy\.ini|ruff\.toml|rustfmt\.toml|clippy\.toml|deny\.toml|rust-toolchain(\.toml)?|\.?golangci\.ya?ml)$`,
  String.raw`(^|/)((build|settings)\.gradle(\.kts)?|gradle\.properties|gradlew(\.bat)?|pom\.xml|CMakeLists\.txt|Info\.plist|AndroidManifest\.xml|proguard-rules\.pro)$`,
  String.raw`(^|/)(gradle/wrapper|mise-tasks)/`,
  String.raw`\.(csproj|fsproj|sln|props|targets|cmake|xcconfig|entitlements|xcscheme)$`,
  String.raw`\.(xcodeproj|xcworkspace)/`,
  TOOLING.source,
  String.raw`(^|/)config/.+\.(ya?ml|json|toml|ini|xml|properties|conf|env)$`,
  String.raw`(^|/)config/(environments|initializers)/`,
  String.raw`(^|/)config/(application|boot|environment|puma|cable|storage|database|credentials)[^/]*$`,
  String.raw`\.(ini|cfg|conf|toml|properties|env)$`,
)
// What a framework's own reading can lose to the config's names: its config files, and tooling.
const FRAMEWORK_CONFIG = new RegExp(String.raw`\.config\.[cm]?[jt]s$|${TOOLING.source}`)

// --- Frameworks, by the names in a project's folder and its manifests --------------------------------------------------

/** The manifests whose texts say a project's framework. */
const MANIFESTS = [
  'package.json',
  'Gemfile',
  'composer.json',
  'pyproject.toml',
  'requirements.txt',
  'mix.exs',
  'pubspec.yaml',
  'build.gradle',
  'build.gradle.kts',
  'Cargo.toml',
  'go.mod',
]
// Names that make a folder a project's: its manifests, and files frameworks keep at their roots.
const PROJECT_FILES = new Set([
  ...MANIFESTS,
  'index.html',
  'manifest.json',
  'manage.py',
  'artisan',
  'AndroidManifest.xml',
])

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
// Frameworks a config file names, which a monorepo's root keeps even though its packages use them.
const CONFIGURED: [Framework, RegExp][] = [
  ['next', /^next\.config\./],
  ['nuxt', /^nuxt\.config\./],
  ['sveltekit', /^svelte\.config\./],
  ['astro', /^astro\.config\./],
  ['angular', /^angular\.json$/],
  ['remix', /^react-router\.config\./],
]
// What a monorepo's root depends on its packages use: alone, it doesn't make the root theirs.
const PACKAGE_FRAMEWORKS: Framework[] = ['next', 'nuxt', 'sveltekit', 'remix', 'astro', 'angular', 'expo', 'remotion']

/** The frameworks a folder's project uses, from the names in it and its manifests. None for a folder of no project. */
export function frameworksOf(folder: Folder): Set<Framework> {
  const found = new Set<Framework>()
  const names = new Set(folder.files)
  const has = (test: RegExp) => folder.files.some((name) => test.test(name))
  const text = Object.values(folder.manifests).join('\n')
  const dep = (...packages: string[]) => packages.some((name) => new RegExp(`["']${escape(name)}["']\\s*:`).test(text))
  const gem = (name: string) => new RegExp(`gem\\s+["']${escape(name)}["']`).test(text)
  const add = (framework: Framework, when: boolean) => when && found.add(framework)
  add('rails', gem('rails') || gem('railties'))
  add('laravel', names.has('artisan') || text.includes('laravel/framework'))
  add('django', names.has('manage.py') || /^\s*["']?django\b/im.test(text))
  add(
    'python',
    /^\s*["']?(fastapi|flask|aiohttp|starlette|litestar|python-telegram-bot|aiogram|discord\.py|celery)\b/im.test(text),
  )
  add('phoenix', text.includes(':phoenix'))
  add('next', has(/^next\.config\.[cm]?[jt]s$/) || dep('next'))
  // A Nuxt app has its config. A package that only depends on Nuxt is a module for it, as Nuxt's own are.
  add('nuxt', has(/^nuxt\.config\.[cm]?[jt]s$/))
  add('sveltekit', dep('@sveltejs/kit'))
  add('remix', has(/^react-router\.config\.[jt]s$/) || dep('@react-router/dev') || text.includes('@remix-run/'))
  add('astro', has(/^astro\.config\.[cm]?[jt]s$/) || dep('astro'))
  add('angular', names.has('angular.json') || dep('@angular/core'))
  add('expo', dep('expo', 'react-native'))
  add('flutter', text.includes('sdk: flutter'))
  add('remotion', dep('remotion'))
  add('ui', dep('vue', 'react', 'react-dom', 'svelte', 'solid-js', 'preact', 'lit'))
  add('node', dep('express', '@nestjs/core', 'fastify', 'koa', 'hono', '@trpc/server', '@hapi/hapi', 'h3'))
  add(
    'server',
    /^\s*(axum|actix-web|rocket|warp|poem|tonic|tide)\s*=/m.test(text) ||
      /github\.com\/(gin-gonic|labstack\/echo|gofiber|go-chi)/.test(text),
  )
  add(
    'site',
    (names.has('index.html') &&
      !['Gemfile', 'pubspec.yaml', 'mix.exs', 'composer.json'].some((name) => names.has(name))) ||
      (names.has('manifest.json') && has(/\.html$/)),
  )
  add('android', /com\.android\.(application|library)/.test(text) || names.has('AndroidManifest.xml'))
  add(
    'xcode',
    folder.folders.some((name) => name.endsWith('.xcodeproj')),
  )
  // A bundler builds a single-page app; an index.html alone is a static site's.
  add('spa', has(/^(vite|webpack|rsbuild|rspack)\.config\./))
  // A monorepo's root lists what its packages use, or its packages: only its own config files say it's theirs.
  if (/"workspaces"\s*:/.test(text) || names.has('pnpm-workspace.yaml')) {
    const configured = new Set(CONFIGURED.filter(([, test]) => has(test)).map(([framework]) => framework))
    for (const framework of [...PACKAGE_FRAMEWORKS, 'ui', 'node'] as Framework[])
      if (!configured.has(framework)) found.delete(framework)
  }
  return found
}

/** Whether a folder can be a project's: it holds a manifest, a framework's root file, or an Xcode project. */
const mayBeProject = (folder: Folder) =>
  folder.files.some((name) => PROJECT_FILES.has(name)) || folder.folders.some((name) => name.endsWith('.xcodeproj'))

// --- Where each framework puts what -----------------------------------------------------------------------------------

/**
 * A framework's rule: what it matches at the start of a path in its project, the area, and how its reason names what
 * it matched, when not as it matched: `{name}` is the file's name, `{ext}` its extension, and `{under}` the folder
 * under the match the file is in. A rule without a test takes the rest of the project, but data files, which a
 * project's code doesn't decide.
 */
type Rule = [test: RegExp | null, area: Side, where?: string]

const RULES: Record<Framework, Rule[]> = {
  rails: [
    [/^app\/views\/.*\.json\.jbuilder$/, 'backend', '*.json.jbuilder'],
    [/^(app\/(javascript|assets|views|helpers|components|frontend)|public)\//, 'frontend'],
    [/^config\/importmap\.rb$/, 'frontend'],
    [/^config\/routes(\.rb$|\/)/, 'backend'],
    [/^(app|lib)\//, 'backend', '{under}'],
    [/^config\/.*\.rb$/, 'config', 'config/'],
  ],
  laravel: [
    [/^(resources|public)\//, 'frontend'],
    [/^(app|routes|bootstrap)\//, 'backend'],
    [/^config\/.*\.php$/, 'config', 'config/'],
  ],
  phoenix: [
    [/^(.*\/)?(assets|priv\/static)\//, 'frontend'],
    // Templates are the frontend's, a LiveView's too, whose modules serve both sides.
    [/^(.*\/)?lib\/[^/]+_web\/.*(_html\.ex|\.(heex|eex|leex))$/, 'frontend', '{name}'],
    [/^(.*\/)?lib\/[^/]+_web\/live\//, 'code'],
    [/^(.*\/)?lib\/[^/]+_web\/components\//, 'frontend'],
    [/^.*\.(heex|eex|leex)$/, 'frontend', '*{ext}'],
    [/^config\/.*\.exs$/, 'config', 'config/'],
    [/^.*\.exs?$/, 'backend', '*{ext}'],
  ],
  django: [
    [/^(.*\/)?(templates|static)\//, 'frontend'],
    [/^.*\.py$/, 'backend', '*.py'],
  ],
  next: [
    [/^(.*\/)?route\.[jt]sx?$/, 'backend', '{name}'],
    [/^(src\/)?pages\/api\//, 'backend'],
    [/^(src\/)?(middleware|proxy|instrumentation)\.[jt]s$/, 'backend', '{name}'],
    [/^.*\.server\.[jt]sx?$/, 'backend', '*.server{ext}'],
    [/^(.*\/)?(server|api)\//, 'backend'],
    [/^.*\.(tsx|jsx|css|scss|mdx)$/, 'frontend', '*{ext}'],
    [/^(src\/)?(app|pages|components|hooks|styles|public)\//, 'frontend'],
  ],
  nuxt: [
    [/^server\//, 'backend'],
    [/^shared\//, 'code'],
    [null, 'frontend'],
  ],
  sveltekit: [
    [/^.*(\+(page|layout)\.server|\+server|hooks\.server)\.[jt]s$/, 'backend', '{name}'],
    [/^.*\.server\.[jt]s$/, 'backend', '*.server{ext}'],
    [/^(.*\/)?server\//, 'backend'],
    [/^.*\+(page|layout)\.[jt]s$/, 'code', '{name}'],
    [null, 'frontend'],
  ],
  remix: [
    [/^.*\.server\.[jt]sx?$/, 'backend', '*.server{ext}'],
    [/^(.*\/)?\.?server\//, 'backend'],
    [/^.*\.client\.[jt]sx?$/, 'frontend', '*.client{ext}'],
    [/^app\/routes\//, 'code'],
    [/^.*\.(tsx|jsx|css)$/, 'frontend', '*{ext}'],
    [null, 'code'],
  ],
  astro: [
    [/^src\/pages\/.*\.[jt]s$/, 'backend', 'src/pages/*{ext}'],
    [/^src\/actions\//, 'backend'],
    [/^src\/middleware/, 'backend', '{name}'],
    [null, 'frontend'],
  ],
  angular: [
    [/^(.*\/)?(server|main\.server|app\.config\.server|app\.routes\.server)\.ts$/, 'backend', '{name}'],
    [null, 'frontend'],
  ],
  expo: [
    [/^.*\+api\.[jt]s$/, 'backend', '*+api{ext}'],
    [/^(.*\/)?server\//, 'backend'],
    [null, 'mobile'],
  ],
  flutter: [[null, 'mobile']],
  // Android keeps its screens' layouts and values in XML, which would otherwise read as data.
  android: [
    [/^(.*\/)?res\//, 'mobile'],
    [null, 'mobile'],
  ],
  xcode: [[null, 'mobile']],
  remotion: [[null, 'frontend']],
  site: [[null, 'frontend']],
  node: [
    [/^(.*\/)?(server|api|backend)\//, 'backend'],
    [/^(server|index|app)\.[cm]?[jt]s$/, 'backend', '{name}'],
    [/^(.*\/)?(shared|common)\//, 'code'],
    [/^(.*\/)?(client|web|frontend|app|ui|components|pages|views|react)\//, 'frontend'],
    [null, 'backend'],
  ],
  spa: [[null, 'frontend']],
  ui: [[/^.*\.(tsx|jsx|vue|svelte|css|scss|sass|less|html)$/, 'frontend', '*{ext}']],
  python: [
    [/^(.*\/)?(templates|static)\//, 'frontend'],
    [/^.*\.py$/, 'backend', '*.py'],
  ],
  server: [[null, 'backend']],
}

// Full-stack frameworks with a server in another language: what's left of their projects is no one else's to read.
const SERVER_LANGUAGE: Framework[] = ['rails', 'laravel', 'phoenix', 'django', 'python']
const FULL_STACK: Framework[] = [...SERVER_LANGUAGE.slice(0, -1), 'next']
// The frameworks that place files in a server's language: others leave them to these, or to the projects around.
const SERVER_FILES: Framework[] = [...SERVER_LANGUAGE, 'server', 'android', 'flutter']

// Folders whose names say which side their code is on, within its project.
const SIDES: [RegExp, Area][] = [
  [/(^|\/)(frontend|client|webapp|ui|react)\//, 'frontend'],
  [/(^|\/)(backend|server|api|services|workers|functions|lambdas?)\//, 'backend'],
  [/(^|\/)(mobile|ios|android)\//, 'mobile'],
  [/(^|\/)(shared|common)\//, 'code'],
]

/** How a rule's reason names what it matched in a path inside its project. */
function whereOf(where: string | undefined, matched: string, inside: string) {
  if (!where) return matched
  const name = inside.slice(inside.lastIndexOf('/') + 1)
  const ext = name.indexOf('.', 1) < 0 ? '' : (/\.[^.]+$/.exec(name)?.[0] ?? '')
  const next = inside.indexOf('/', matched.length)
  return where
    .replace('{name}', name)
    .replace('{ext}', ext)
    .replace('{under}', next < 0 ? matched : inside.slice(0, next + 1))
}

/** The folders around a path, nearest first, as `a/b/`, `a/`, then the root ``. */
function* foldersAbove(path: string) {
  for (let end = path.lastIndexOf('/'); end >= 0; end = path.lastIndexOf('/', end - 1)) yield path.slice(0, end + 1)
  yield ''
}

/** The projects around a path, nearest first: each folder that has frameworks, and its frameworks. */
function projectsOf(path: string, projects: Map<string, Set<Framework>>) {
  return [...foldersAbove(path)].flatMap((root) => {
    const frameworks = projects.get(root)
    return frameworks ? [{ root, frameworks }] : []
  })
}

/**
 * Which side of an app a file of code is on, by the projects around it, nearest first: one that can't place it leaves
 * it to the next. Then by its folders' names, and its kind. Code nothing places is just code.
 */
function placeCode(path: string, projects: Map<string, Set<Framework>>): Placed {
  const data = FORMATS.test(path)
  const serverCode = /\.(rb|py|go|rs|java|kt|php|ex|exs|cs|scala)$/.test(path)
  const around = projectsOf(path, projects)
  for (const { root, frameworks } of around) {
    const has = (framework: Framework) => frameworks.has(framework)
    const server = SERVER_LANGUAGE.find(has)
    if (server && /\.([cm]?[jt]sx?|vue|svelte|css|scss|sass|less)$/.test(path))
      return { area: 'frontend', why: { by: 'browser', framework: server } }
    // A bundler builds a browser app here when it has a UI to build, or a page to build it from.
    const bundled = has('spa') && (has('ui') || has('site'))
    const inside = path.slice(root.length)
    for (const framework of FRAMEWORKS.filter(has)) {
      // A framework speaks for its own languages' files: a JavaScript one doesn't for a Python file beside it.
      if (serverCode && !SERVER_FILES.includes(framework)) continue
      if (framework === 'spa' && !bundled) continue
      for (const [test, area, where] of RULES[framework]) {
        if (!test) {
          // A Node server's folders say its sides. What they leave is the backend, but for what only a browser reads,
          // and the rest of a browser app built beside it: the frameworks after it place those.
          if (data || (framework === 'node' && (bundled || SURELY_FRONTEND.test(path)))) continue
          return { area, why: { by: 'project', framework, root } }
        }
        const matched = test.exec(inside)?.[0]
        if (matched === undefined) continue
        return { area, why: { by: 'framework', framework, where: whereOf(where, matched, inside) } }
      }
      if (FULL_STACK.includes(framework)) break
    }
  }
  const inside = path.slice(around[0]?.root.length ?? 0)
  for (const [test, area] of SIDES) {
    const folder = test.exec(inside)?.[2]
    if (folder) return { area, why: { by: 'folder', folder: `${folder}/` } }
  }
  if (SURELY_FRONTEND.test(path)) return { area: 'frontend', why: { by: 'extension' } }
  return { area: 'code', why: { by: 'unplaced' } }
}

/** Why a file is a test: how it's named, the folder it's in, or it sets a test runner up. */
function testReason(path: string): Reason {
  if (TEST_CONFIGS.test(path)) return { by: 'testConfig' }
  if (TEST_PYTHON.test(path)) return { by: 'testName', name: 'test_*.py' }
  const name = TEST_NAMES.exec(path)?.[0]
  if (name) return { by: 'testName', name: `*${name}` }
  const folder = TEST_FOLDERS.exec(path)?.[2] ?? 'test'
  return { by: 'testFolder', folder: `${folder}/` }
}

const as = (area: Area, why: Reason): Placed => ({ area, why })

/**
 * What a path alone says of its file's area, once the reader's rules and .gitattributes have nothing to say: its area,
 * or that the projects around it decide, as for code, or may, as for a data file. `rspec`: whether spec/ holds tests.
 * `docs`: whether a path may say docs, which .gitattributes can deny.
 */
function byPath(path: string, rspec: boolean, docs: boolean): Placed | 'code' | 'format' {
  const code = CODE.test(path)
  if (CI.test(path)) return as('ci', { by: 'ci' })
  if (DEPS.test(path)) return as('deps', { by: 'deps' })
  const docsFolder = /^[Dd]ocs?\//.test(path)
  const testFile = TEST_NAMES.test(path) || TEST_PYTHON.test(path) || TEST_CONFIGS.test(path)
  if ((testFile || TEST_FOLDERS.test(path)) && !/(^|\/)src\/main\//.test(path) && (testFile || !docsFolder))
    return as('tests', testReason(path))
  if (SPEC.test(path) && (rspec || RSPEC_HELPERS.test(path))) return as('tests', { by: 'rspec' })
  if (DATABASE.test(path)) return as('database', { by: 'database' })
  if (docs && DOC_NAMES.test(path) && !code) return as('docs', { by: 'docsName' })
  const content = CONTENT.exec(path)?.[2]
  if (content && !code && !MARKUP.test(path) && !ASSETS.test(path))
    return as('data', { by: 'content', folder: `${content}/` })
  if (docs && DOCS.test(path) && (!code || SHOWN_CODE.test(path))) return as('docs', { by: 'docs' })
  if (TRANSLATIONS.test(path)) return as('translations', { by: 'translations' })
  if (INFRA.test(path) || (INFRA_FOLDERS.test(path) && !(code && APP_LAYERS.test(path))))
    return as('infra', { by: 'infra' })
  if (API_SPECS.test(path)) return as('backend', { by: 'apiSpec' })
  if (ASSETS.test(path)) return as('assets', { by: 'assets' })
  if (DATA_FILES.test(path)) return as('data', { by: 'data' })
  if (SCRIPTS.test(path)) return as('config', { by: 'config' })
  if (code || MARKUP.test(path) || MDX.test(path)) return 'code'
  if (CONFIG.test(path)) return as('config', { by: 'config' })
  if (DATA_FOLDERS.test(path)) return as('data', { by: 'data' })
  if (!path.includes('/') && /\.(json|ya?ml|toml)$/.test(path)) return as('config', { by: 'config' })
  if (FORMATS.test(path)) return 'format'
  return as('code', { by: 'unplaced' })
}

/**
 * Whether the projects around a path may decide its area, so the folders it's in are worth reading: not where its path
 * says, nor for vendored code. Spec files may be RSpec's, which the folders say, and docs may be code, as
 * .gitattributes can say.
 */
export const needsFolders = (path: string) => !VENDORED.test(path) && typeof byPath(path, false, false) === 'string'

/** What reads each file's area in a repository: what the files around them say, and the rules the reader set. */
interface Ground {
  folders: Folders
  /** The repository's .gitattributes, for Linguist's `linguist-documentation` and `linguist-vendored`. */
  attributes: string | null
  rules: AreaRule[]
}

/**
 * A repository's reader of its files' areas. The first that matches decides: the reader's rules, the repository's
 * .gitattributes, what the path says, then for code the projects around it.
 */
export function areaReader({ folders, attributes, rules }: Ground) {
  // The narrowest first, then the last set, which decides between equals.
  const own = rules
    .flatMap((rule, index) => {
      const test = patternTest(rule.pattern)
      return test ? [{ test, rule, index }] : []
    })
    .toSorted((a, b) => narrowness(b.rule.pattern) - narrowness(a.rule.pattern) || b.index - a.index)
  const documentation = attributeTest(attributes, 'linguist-documentation')
  const vendored = attributeTest(attributes, 'linguist-vendored')
  const projects = new Map<string, Set<Framework>>()
  for (const [path, folder] of folders) {
    const frameworks = mayBeProject(folder) ? frameworksOf(folder) : null
    if (frameworks?.size) projects.set(path, frameworks)
  }
  // RSpec keeps its tests in spec/, a folder other projects keep specs of other kinds in.
  const rspec = [...folders.values()].some(
    (folder) => folder.files.includes('.rspec') || /rspec/.test(folder.manifests.Gemfile ?? ''),
  )

  const place = (path: string): Placed => {
    const rule = own.find(({ test }) => test.test(path))?.rule
    if (rule) return { area: rule.area, why: { by: 'rule', rule } }
    const said = vendored(path)
    if (said) return { area: null, why: { by: 'attribute', attribute: 'linguist-vendored' } }
    const documented = documentation(path)
    if (documented) return { area: 'docs', why: { by: 'attribute', attribute: 'linguist-documentation' } }
    if (said === null && VENDORED.test(path)) return { area: null, why: { by: 'vendored' } }
    const decided = byPath(path, rspec, documented !== false)
    if (typeof decided === 'object') return decided
    const placed = placeCode(path, projects)
    if (decided === 'format') return placed.why.by === 'unplaced' ? as('data', { by: 'data' }) : placed
    const read = placed.why.by === 'framework' || placed.why.by === 'project' || placed.why.by === 'browser'
    // A framework's own reading comes before config's names, which Rails' config/*.rb would otherwise take.
    if (CONFIG.test(path) && (!read || (placed.area !== 'config' && FRAMEWORK_CONFIG.test(path))))
      return as('config', { by: 'config' })
    return placed
  }

  const placed = new Map<string, Placed>()
  return (path: string): Placed => {
    let found = placed.get(path)
    if (!found) placed.set(path, (found = place(path)))
    return found
  }
}

/** The folders whose listings tell a path's area: each folder it's in, up to four deep. */
export const foldersAround = (path: string) =>
  [...foldersAbove(path)].filter((folder) => folder.split('/').length <= 5 && !VENDORED.test(folder))

/** The manifests in a folder whose texts tell its frameworks: none in a folder that isn't there. */
export const manifestsIn = (listing: Listing | null | undefined) =>
  listing?.files.filter((name) => MANIFESTS.includes(name)) ?? []
