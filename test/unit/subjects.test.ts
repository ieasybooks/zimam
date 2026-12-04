import { describe, expect, it } from 'vitest'

import { subjectsOf } from '@/lib/subjects'

const subjectOf = (test: string, sources: string[]) => subjectsOf([test], sources).get(test) ?? null

describe('the file a test is named for', () => {
  it('is the file named as the test is, without what makes it a test', () => {
    expect(subjectOf('spec/models/user_spec.rb', ['app/models/user.rb', 'app/models/book.rb'])).toBe(
      'app/models/user.rb',
    )
    expect(subjectOf('src/Button.test.tsx', ['src/Button.tsx'])).toBe('src/Button.tsx')
    expect(subjectOf('tests/test_api.py', ['app/api.py'])).toBe('app/api.py')
    expect(subjectOf('src/test/java/UserTest.java', ['src/main/java/User.java'])).toBe('src/main/java/User.java')
    expect(subjectOf('src/__tests__/user-card.spec.ts', ['src/UserCard.vue'])).toBe('src/UserCard.vue')
    expect(subjectOf('tests/parse.rs', ['src/parse.rs'])).toBe('src/parse.rs')
  })

  it('takes a controller’s or a plural’s name, and a template’s without its format', () => {
    expect(subjectOf('spec/requests/books_spec.rb', ['app/controllers/books_controller.rb'])).toBe(
      'app/controllers/books_controller.rb',
    )
    expect(subjectOf('test/books_test.rb', ['app/models/book.rb'])).toBe('app/models/book.rb')
    expect(subjectOf('spec/views/books/show.html.erb_spec.rb', ['app/views/books/show.html.erb'])).toBe(
      'app/views/books/show.html.erb',
    )
  })

  it('takes the file with the test’s own name before one with a name like it', () => {
    const sources = ['app/Models/User.php', 'app/Http/Controllers/UserController.php']
    expect(subjectOf('tests/Feature/UserControllerTest.php', sources)).toBe('app/Http/Controllers/UserController.php')
    // Named for neither, a request spec with both its controller and its model in the diff names none.
    expect(
      subjectOf('spec/requests/books_spec.rb', ['app/models/book.rb', 'app/controllers/books_controller.rb']),
    ).toBeNull()
  })

  it('picks the nearest of several, and none when two are as near', () => {
    const sources = ['packages/a/src/index.ts', 'packages/b/src/index.ts']
    expect(subjectOf('packages/b/src/index.test.ts', sources)).toBe('packages/b/src/index.ts')
    expect(subjectOf('packages/b/test/index.test.ts', sources)).toBe('packages/b/src/index.ts')
    expect(subjectOf('test/index.test.ts', sources)).toBeNull()
  })

  it('is none for a file in a test folder not named as a test, or with no file named so', () => {
    expect(subjectOf('tests/__init__.py', ['app/__init__.py'])).toBeNull()
    expect(subjectOf('test/fixtures/basic/app.vue', ['src/core/app.ts'])).toBeNull()
    expect(subjectOf('test/fixtures/basic/.gitignore', ['.main-ref'])).toBeNull()
    expect(subjectOf('spec/models/user_spec.rb', ['app/models/book.rb'])).toBeNull()
    // A test named for a controller alone isn't named for a file with no name.
    expect(subjectOf('spec/controller_spec.rb', ['.gitignore'])).toBeNull()
  })
})
