import { describe, expect, it } from 'vitest'

import {
  areaReader,
  covers,
  foldersAround,
  frameworksOf,
  narrowness,
  needsFolders,
  ruleFor,
  type Folder,
} from '@/lib/areas'
import type { AreaRule } from '@/types'

const folder = (files: string[], manifests: Record<string, string> = {}, folders: string[] = []): Folder => ({
  files,
  folders,
  manifests,
})
const reader = (folders: Record<string, Folder> = {}, rules: AreaRule[] = [], attributes: string | null = null) =>
  areaReader({ folders: new Map(Object.entries(folders)), attributes, rules })
const pkg = (dependencies: Record<string, string>, extra: object = {}) => JSON.stringify({ dependencies, ...extra })

describe('a file’s area', () => {
  it('goes by its path where the path says, whatever the project', () => {
    const place = reader()
    expect(place('.github/workflows/ci.yml')).toEqual({ area: 'ci', why: { by: 'ci' } })
    expect(place('apps/web/package.json').area).toBe('deps')
    expect(place('src/app.test.ts')).toEqual({ area: 'tests', why: { by: 'testName', name: '*.test.ts' } })
    expect(place('test_api.py').why).toEqual({ by: 'testName', name: 'test_*.py' })
    expect(place('test/helpers.ts').why).toEqual({ by: 'testFolder', folder: 'test/' })
    expect(place('vitest.config.ts').why).toEqual({ by: 'testConfig' })
    expect(place('db/migrate/20261130_add_books.rb').area).toBe('database')
    expect(place('prisma/schema.prisma').area).toBe('database')
    expect(place('docs/guide.md').area).toBe('docs')
    expect(place('config/locales/ar.yml').area).toBe('translations')
    expect(place('Dockerfile').area).toBe('infra')
    expect(place('public/_headers').area).toBe('infra')
    expect(place('app/assets/images/logo.svg').area).toBe('assets')
    expect(place('data/books.csv').area).toBe('data')
    expect(place('tsconfig.json').area).toBe('config')
    expect(place('scripts/release.ts').area).toBe('config')
    expect(place('openapi.yaml')).toEqual({ area: 'backend', why: { by: 'apiSpec' } })
  })

  it('keeps an app’s own code under its source folder out of infra, as a clean architecture’s layer or a chart', () => {
    const place = reader()
    expect(place('infrastructure/lib/stack.ts').area).toBe('infra')
    expect(place('deploy/k8s/app.yaml').area).toBe('infra')
    expect(place('src/charts/values.yaml').area).toBe('infra')
    expect(place('mobile/lib/infrastructure/album.repository.dart').area).not.toBe('infra')
    expect(place('frontend/src/app/components/charts/series-chart.ts').area).not.toBe('infra')
    expect(place('app/lib/infrastructure/http_client.rb').area).not.toBe('infra')
  })

  it('keeps production code under src/main/ out of the tests, and code in docs/ out unless it’s named as a test', () => {
    const place = reader()
    expect(place('src/main/java/test/Runner.java').area).not.toBe('tests')
    expect(place('docs/testing/setup.md').area).toBe('docs')
    expect(place('docs/example.test.ts').area).toBe('tests')
  })

  it('counts a README, a license and a font’s license as docs, in a content folder too', () => {
    const place = reader()
    expect(place('apps/mobile/store/README.md')).toEqual({ area: 'docs', why: { by: 'docsName' } })
    expect(place('apps/mobile/store/listing.txt')).toEqual({ area: 'data', why: { by: 'content', folder: 'store/' } })
    expect(place('public/fonts/OFL-Kitab.txt').area).toBe('docs')
  })

  it('counts a shell script as tooling, in an app’s project too', () => {
    const place = reader({ 'safari/': folder([], {}, ['Musicless.xcodeproj', 'Shared']) })
    expect(place('safari/copy-extension.sh').area).toBe('config')
    expect(place('safari/Shared/SafariWebExtensionHandler.swift')).toEqual({
      area: 'mobile',
      why: { by: 'project', framework: 'xcode', root: 'safari/' },
    })
  })

  it('reads code by the framework of the project around it, as Rails', () => {
    const place = reader({
      '': folder(['Gemfile'], { Gemfile: 'source "https://rubygems.org"\ngem "rails", "~> 8.0"\n' }),
    })
    expect(place('app/controllers/books_controller.rb')).toEqual({
      area: 'backend',
      why: { by: 'framework', framework: 'rails', where: 'app/controllers/' },
    })
    expect(place('app/views/books/show.html.erb').area).toBe('frontend')
    expect(place('app/javascript/controllers/menu_controller.js')).toEqual({
      area: 'frontend',
      why: { by: 'browser', framework: 'rails' },
    })
    expect(place('config/routes.rb').why).toEqual({ by: 'framework', framework: 'rails', where: 'config/routes.rb' })
    expect(place('config/initializers/assets.rb').area).toBe('config')
    // Rails says nothing of JSON a view builds but that it's the backend's.
    expect(place('app/views/books/index.json.jbuilder').area).toBe('backend')
  })

  it('reads a monorepo package by package, as a workspace root says nothing of its packages’ frameworks', () => {
    const place = reader({
      '': folder(['package.json', 'turbo.json'], { 'package.json': pkg({ next: '15' }, { workspaces: ['apps/*'] }) }),
      'apps/web/': folder(['package.json', 'next.config.js'], { 'package.json': pkg({ next: '15', react: '19' }) }),
      'packages/trpc/': folder(['package.json'], {
        'package.json': pkg({ '@trpc/server': '11', '@trpc/react-query': '11', react: '19' }),
      }),
    })
    expect(place('apps/web/pages/api/auth/me.ts').why).toEqual({
      by: 'framework',
      framework: 'next',
      where: 'pages/api/',
    })
    expect(place('apps/web/components/Button.tsx').why).toEqual({ by: 'framework', framework: 'next', where: '*.tsx' })
    expect(place('apps/web/lib/dates.ts')).toEqual({ area: 'code', why: { by: 'unplaced' } })
    expect(place('packages/trpc/react/trpc.ts').area).toBe('frontend')
    expect(place('packages/trpc/server/routers/_app.ts').area).toBe('backend')
    expect(place('packages/features/auth.ts')).toEqual({ area: 'code', why: { by: 'unplaced' } })
    // Outside any project, a folder's name says.
    expect(place('services/mailer/send.ts').why).toEqual({ by: 'folder', folder: 'services/' })
  })

  it('leaves another language’s files beside a JavaScript project to the folders’ names', () => {
    const place = reader({
      '': folder(['package.json', 'vite.config.ts', 'index.html'], { 'package.json': pkg({ vue: '3' }) }),
    })
    expect(place('src/App.vue').why).toEqual({ by: 'project', framework: 'spa', root: '' })
    expect(place('api/handler.py')).toEqual({ area: 'backend', why: { by: 'folder', folder: 'api/' } })
  })

  it('lets a full-stack framework’s reading stand over the libraries its project also uses', () => {
    const place = reader({
      '': folder(['package.json', 'next.config.ts'], { 'package.json': pkg({ next: '15', express: '5' }) }),
    })
    expect(place('lib/dates.ts')).toEqual({ area: 'code', why: { by: 'unplaced' } })
  })

  it('reads a Node server’s folders before the browser app a bundler builds beside it', () => {
    // Vite, React and Express in one project, with Vite's page at its root.
    const place = reader({
      '': folder(['package.json', 'vite.config.ts', 'index.html'], {
        'package.json': pkg({ react: '19', express: '5', vite: '7' }),
      }),
    })
    expect(place('server/api/books.ts')).toEqual({
      area: 'backend',
      why: { by: 'framework', framework: 'node', where: 'server/api/' },
    })
    expect(place('server.js').why).toEqual({ by: 'framework', framework: 'node', where: 'server.js' })
    expect(place('src/main.ts')).toEqual({ area: 'frontend', why: { by: 'project', framework: 'spa', root: '' } })
    expect(place('index.html').area).toBe('frontend')
    // A bundler alone, as a library's, builds no browser app.
    const library = reader({ '': folder(['package.json', 'vite.config.ts'], { 'package.json': pkg({ zod: '4' }) }) })
    expect(library('src/index.ts')).toEqual({ area: 'code', why: { by: 'unplaced' } })
  })

  it('keeps the rest of a Node server on the backend, but what only a browser reads', () => {
    const place = reader({ '': folder(['package.json', 'index.html'], { 'package.json': pkg({ express: '5' }) }) })
    expect(place('routes/books.js')).toEqual({ area: 'backend', why: { by: 'project', framework: 'node', root: '' } })
    expect(place('index.html')).toEqual({ area: 'frontend', why: { by: 'project', framework: 'site', root: '' } })
    expect(place('views/books.css').area).toBe('frontend')
  })

  it('leaves a server language’s files to its framework, past a browser app beside it', () => {
    const place = reader({
      '': folder(['package.json', 'vite.config.ts', 'index.html', 'requirements.txt'], {
        'package.json': pkg({ react: '19' }),
        'requirements.txt': 'fastapi==0.115\n',
      }),
      'livestream/': folder(['go.mod', 'index.html'], { 'go.mod': 'require github.com/labstack/echo/v4 v4.13.0\n' }),
    })
    expect(place('api/books.py')).toEqual({
      area: 'backend',
      why: { by: 'framework', framework: 'python', where: '*.py' },
    })
    expect(place('src/App.tsx').area).toBe('frontend')
    expect(place('livestream/main.go')).toEqual({
      area: 'backend',
      why: { by: 'project', framework: 'server', root: 'livestream/' },
    })
    expect(place('livestream/index.html').area).toBe('frontend')
  })

  it('reads code at the root by its project, and only tools’ own scripts there as tooling', () => {
    const express = reader({ '': folder(['package.json'], { 'package.json': pkg({ express: '5' }) }) })
    expect(express('index.js')).toEqual({
      area: 'backend',
      why: { by: 'framework', framework: 'node', where: 'index.js' },
    })
    expect(express('build.js')).toEqual({ area: 'config', why: { by: 'config' } })
    expect(express('gulpfile.js').area).toBe('config')
    const flask = reader({ '': folder(['requirements.txt'], { 'requirements.txt': 'flask==3.1\n' }) })
    expect(flask('app.py')).toEqual({ area: 'backend', why: { by: 'framework', framework: 'python', where: '*.py' } })
    expect(flask('noxfile.py').area).toBe('config')
    expect(reader()('main.py')).toEqual({ area: 'code', why: { by: 'unplaced' } })
  })

  it('reads templates by their frameworks: Next’s MDX pages, and Phoenix’s EEx, a LiveView’s too', () => {
    const place = reader({
      '': folder(['package.json', 'next.config.mjs'], { 'package.json': pkg({ next: '15' }) }),
      'chat/': folder(['mix.exs'], { 'mix.exs': '{:phoenix, "~> 1.7"}' }),
    })
    expect(place('pages/about.mdx').why).toEqual({ by: 'framework', framework: 'next', where: '*.mdx' })
    expect(place('docs/intro.mdx').area).toBe('docs')
    expect(place('chat/lib/chat_web/templates/layout/app.html.eex').area).toBe('frontend')
    expect(place('chat/lib/chat_web/live/room_live.html.leex').why).toEqual({
      by: 'framework',
      framework: 'phoenix',
      where: 'room_live.html.leex',
    })
    expect(place('chat/lib/chat_web/live/room_live.ex').area).toBe('code')
  })

  it('leaves a project’s data files to what their paths say', () => {
    const place = reader({ '': folder(['nuxt.config.ts', 'package.json'], { 'package.json': pkg({ nuxt: '4' }) }) })
    expect(place('app/pages/index.vue').why).toEqual({ by: 'project', framework: 'nuxt', root: '' })
    expect(place('server/api/books.ts').area).toBe('backend')
    expect(place('app/books.json')).toEqual({ area: 'data', why: { by: 'data' } })
  })

  it('puts a server-language app’s scripts and styles on the frontend', () => {
    const place = reader({
      '': folder(['manage.py', 'requirements.txt'], { 'requirements.txt': 'Django==5.2\n' }),
    })
    expect(place('shop/views.py').area).toBe('backend')
    expect(place('shop/templates/shop/cart.html').area).toBe('frontend')
    expect(place('shop/static/cart.js')).toEqual({ area: 'frontend', why: { by: 'browser', framework: 'django' } })
  })

  it('counts spec/ as tests only where the repository uses RSpec', () => {
    expect(reader()('spec/openapi/books.rb').area).not.toBe('tests')
    expect(reader({ '': folder(['.rspec', 'Gemfile']) })('spec/models/book.rb')).toEqual({
      area: 'tests',
      why: { by: 'rspec' },
    })
  })

  it('takes the reader’s rules first, the narrowest one that matches deciding, then the last', () => {
    // A rule for a folder set after one for a folder in it doesn't take that folder's files.
    const place = reader({}, [
      { repo: 'acme/web', pattern: 'apps/web/ui/**', area: 'frontend' },
      { repo: 'acme/web', pattern: 'apps/web/**', area: 'code' },
      { repo: 'acme/web', pattern: 'apps/web/**', area: 'backend' },
      { repo: 'acme/web', pattern: '/README.md', area: 'config' },
    ])
    expect(place('apps/web/routes.ts')).toEqual({
      area: 'backend',
      why: { by: 'rule', rule: { repo: 'acme/web', pattern: 'apps/web/**', area: 'backend' } },
    })
    expect(place('apps/web/ui/button.test.ts').area).toBe('frontend')
    expect(place('README.md').area).toBe('config')
    expect(place('docs/README.md').area).toBe('docs')
  })

  it('reads the repository’s .gitattributes for docs and vendored code', () => {
    const place = reader(
      {},
      [],
      'gen/** linguist-vendored\nvendor/own/** -linguist-vendored\nnotes/** linguist-documentation\n',
    )
    expect(place('gen/client.ts')).toEqual({ area: null, why: { by: 'attribute', attribute: 'linguist-vendored' } })
    expect(place('vendor/lib/jquery.js')).toEqual({ area: null, why: { by: 'vendored' } })
    expect(place('vendor/own/helpers.ts').area).toBe('code')
    expect(place('notes/sample.ts').area).toBe('docs')
    // Unset, documentation keeps a path from saying docs.
    expect(reader({}, [], 'docs/** -linguist-documentation')('docs/src/Button.tsx').area).toBe('frontend')
  })
})

// The frameworks a folder of these names and manifests shows.
const tags = (files: string[], manifests: Record<string, string> = {}, folders: string[] = []) => [
  ...frameworksOf(folder(files, manifests, folders)),
]

describe('a project’s frameworks', () => {
  it('come from the names in its folder and its manifests', () => {
    expect(tags(['package.json'], { 'package.json': pkg({ expo: '54', 'react-native': '0.81' }) })).toContain('expo')
    expect(tags(['manifest.json', 'popup.html'])).toEqual(['site'])
    // A module for Nuxt depends on it, but only a Nuxt app has its config.
    expect(tags(['package.json'], { 'package.json': pkg({ nuxt: '4' }) })).toEqual([])
    expect(tags(['package.json', 'nuxt.config.ts'], { 'package.json': pkg({ nuxt: '4' }) })).toEqual(['nuxt'])
    expect(tags(['requirements.txt'], { 'requirements.txt': 'fastapi>=0.115\n' })).toEqual(['python'])
    expect(tags(['go.mod'], { 'go.mod': 'require github.com/gin-gonic/gin v1.10.0\n' })).toEqual(['server'])
    expect(tags([], {}, ['App.xcodeproj'])).toEqual(['xcode'])
    // A workspace root keeps what its own config files say.
    expect(
      tags(['package.json', 'next.config.ts'], {
        'package.json': pkg({ next: '15', react: '19' }, { workspaces: [] }),
      }),
    ).toEqual(['next'])
  })
})

// A rule of the reader's for acme/web.
const rule = (pattern: string, area: AreaRule['area']) => ({ repo: 'acme/web', pattern, area })

describe('a rule for a file', () => {
  it('decides over broader ones, written by hand too', () => {
    // As narrow: the last decides, with or without a leading slash.
    expect(reader({}, [rule('/src/**', 'frontend'), rule('src/**', 'backend')])('src/x.ts').area).toBe('backend')
    // A pattern's folders count up to a sign that matches more, and one that matches at any depth is the broadest.
    expect(reader({}, [rule('src/lib/**', 'tests'), rule('src/**/*.ts', 'code')])('src/lib/a.ts').area).toBe('tests')
    expect(reader({}, [rule('src/**', 'tests'), rule('**/*.ts', 'code')])('src/a.ts').area).toBe('tests')
    expect(reader({}, [rule('/README.md', 'config'), rule('**', 'code')])('README.md').area).toBe('config')
    expect(reader({}, [rule('docs/**', 'docs'), rule('src/', 'code')])('docs/src/x.ts').area).toBe('docs')
    expect(narrowness('app/blog/\\[slug\\]/**')).toBe(narrowness('app/blog/slug/**'))
  })

  it('covers the folder it’s in and what’s under it, or a file at the root alone', () => {
    expect(ruleFor('apps/web/pages/api/me.ts')).toBe('apps/web/pages/api/**')
    expect(ruleFor('README.md')).toBe('/README.md')
    expect(covers('apps/web/pages/api/**')('apps/web/pages/api/auth/me.ts')).toBe(true)
    expect(covers('apps/web/pages/api/**')('apps/web/pages/apis/me.ts')).toBe(false)
    expect(covers('/README.md')('README.md')).toBe(true)
    expect(covers('/README.md')('docs/README.md')).toBe(false)
  })

  it('keeps the signs in a folder’s name, as a route’s `[slug]`, as they are', () => {
    for (const path of ['app/blog/[slug]/page.tsx', 'src/routes/[...all]/+page.svelte', '#notes/a.md', 'a/b*c/d.ts'])
      expect(covers(ruleFor(path))(path)).toBe(true)
    expect(covers(ruleFor('app/blog/[slug]/page.tsx'))('app/blog/s/page.tsx')).toBe(false)
  })
})

describe('the folders around the changed files', () => {
  it('are read only for files the projects around them may place', () => {
    expect(needsFolders('app/models/book.rb')).toBe(true)
    expect(needsFolders('app/books.json')).toBe(true)
    expect(needsFolders('config/books.json')).toBe(false)
    expect(needsFolders('README.md')).toBe(false)
    expect(needsFolders('pages/about.mdx')).toBe(true)
    expect(needsFolders('lib/chat_web/templates/page/index.html.eex')).toBe(true)
    // Code in docs/ or examples/ may not be docs, as a repository's .gitattributes can say.
    expect(needsFolders('examples/shop/app/models/user.rb')).toBe(true)
    expect(needsFolders('src/app.test.ts')).toBe(false)
    expect(needsFolders('public/logo.svg')).toBe(false)
    expect(needsFolders('node_modules/x/index.js')).toBe(false)
  })

  it('are each folder a path is in, up to four deep, but vendored ones', () => {
    expect(foldersAround('a/b/c/d/e/f.ts')).toEqual(['a/b/c/d/', 'a/b/c/', 'a/b/', 'a/', ''])
    expect(foldersAround('node_modules/x/y.js')).toEqual([''])
    expect(foldersAround('README.md')).toEqual([''])
  })
})
