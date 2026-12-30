import { describe, expect, it } from 'vitest'

import { NO_FILE, patchIdOf, readRange, readTexts, readVersions } from '@/lib/changes'
import type { GitHub } from '@/lib/github'

// GitHub's answer to a read of three blobs: one there, one missing, one it couldn't give.
function answering(found: Record<string, unknown>) {
  const asked: string[] = []
  const gh = {
    request: async (query: string) => {
      asked.push(query)
      return { data: { repository: { f0: found, f1: null } }, errors: [{ message: 'no', path: ['repository', 'f2'] }] }
    },
  } as unknown as GitHub
  return { gh, asked }
}
const batch = ['head:a.ts', 'head:gone.ts', 'head:big.bin']

describe('reading blobs', () => {
  it('gives each text with the file’s version, and why there’s none', async () => {
    const { gh } = answering({ oid: 'abc', text: 'x', isBinary: false, isTruncated: false, byteSize: 1 })
    expect(await readTexts(gh, 'o/r', batch)).toEqual([
      { content: { text: 'x' }, version: 'abc' },
      { content: { missing: true }, version: NO_FILE },
      { content: { failed: true }, version: undefined },
    ])
  })

  it('gives a binary file’s size, and a text too long’s, in place of its text', async () => {
    const binary = answering({ oid: 'png', text: null, isBinary: true, isTruncated: false, byteSize: 3282 })
    const long = answering({ oid: 'log', text: 'x', isBinary: false, isTruncated: true, byteSize: 600_000 })
    expect((await readTexts(binary.gh, 'o/r', batch))[0]).toEqual({ content: { binary: 3282 }, version: 'png' })
    expect((await readTexts(long.gh, 'o/r', batch))[0]).toEqual({ content: { tooBig: 600_000 }, version: 'log' })
  })

  it('reads files’ versions alone, leaving out those GitHub couldn’t give', async () => {
    const { gh, asked } = answering({ oid: 'abc' })
    expect(await readVersions(gh, 'o/r', batch)).toEqual(
      new Map([
        ['head:a.ts', 'abc'],
        ['head:gone.ts', NO_FILE],
      ]),
    )
    expect(asked[0]).not.toContain('text')
  })

  it('fails every blob when GitHub gives no repository, as when access is lost', async () => {
    const gh = {
      request: async () => ({ data: { repository: null }, errors: [{ message: 'gone', path: ['repository'] }] }),
    } as unknown as GitHub
    expect((await readTexts(gh, 'o/r', batch)).map((found) => found.version)).toEqual([undefined, undefined, undefined])
    expect(await readVersions(gh, 'o/r', batch)).toEqual(new Map())
  })
})

// A hunk of a diff, at lines `at`, adding a line after `around`.
const hunk = (at: string, around: string) => `@@ ${at} @@ def total\n ${around}\n+  tax\n end`

describe("telling a file's change by its patch", () => {
  it('tells the same change on other lines, as after a rebase, from another', () => {
    const before = patchIdOf(hunk('-10,2 +10,3', 'sum'))
    expect(before).toMatch(/^[0-9a-z]+$/)
    expect(patchIdOf(hunk('-14,2 +14,3', 'sum'))).toBe(before)
    expect(patchIdOf(hunk('-10,2 +10,3', 'total'))).not.toBe(before)
    expect(patchIdOf(`${hunk('-10,2 +10,3', 'sum')}\n-  rate`)).not.toBe(before)
  })

  it('tells the same lines in another block, under another heading', () => {
    expect(patchIdOf(hunk('-10,2 +10,3', 'sum').replace('def total', 'def subtotal'))).not.toBe(
      patchIdOf(hunk('-10,2 +10,3', 'sum')),
    )
  })

  it('tells a file removed from one emptied, and one renamed from elsewhere, though their diffs are the same', () => {
    const emptied = '@@ -1 +0,0 @@\n-hello'
    expect(patchIdOf(emptied, 'removed ')).not.toBe(patchIdOf(emptied, 'modified '))
    expect(patchIdOf(emptied, 'renamed a.rb')).not.toBe(patchIdOf(emptied, 'renamed b.rb'))
  })

  it('tells a last line that lost its line end', () => {
    expect(patchIdOf(`${hunk('-1,2 +1,3', 'sum')}\n\\ No newline at end of file`)).not.toBe(
      patchIdOf(hunk('-1,2 +1,3', 'sum')),
    )
  })

  it('has none without a diff', () => {
    expect(patchIdOf(undefined)).toBeNull()
    expect(patchIdOf('')).toBeNull()
  })

  it("reads each file's patch with what changed", async () => {
    const file = { filename: 'bill.rb', status: 'modified', additions: 1, deletions: 0, sha: 'b1' }
    const gh = {
      rest: async () => ({
        merge_base_commit: { sha: 'mb' },
        files: [
          { ...file, patch: hunk('-1,2 +1,3', 'sum') },
          { ...file, filename: 'logo.png' },
        ],
      }),
    } as unknown as GitHub
    const { files } = await readRange(gh, 'o/r', 'base', 'head')
    expect(files.map((each) => each.patchId)).toEqual([patchIdOf(hunk('-1,2 +1,3', 'sum'), 'modified '), null])
  })
})
