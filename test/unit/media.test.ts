import { describe, expect, it, vi } from 'vitest'

import type { GitHub } from '@/lib/github'
import { imageType, mediaOf, readBlob, readFileAt, shownAt } from '@/lib/media'

describe('a changed image', () => {
  it('is told by its name, whatever its case, an SVG too', () => {
    expect(imageType('docs/Logo.PNG')).toBe('image/png')
    expect(imageType('photo.jpeg')).toBe('image/jpeg')
    expect(imageType('icon.svg')).toBe('image/svg+xml')
    for (const path of ['README.md', 'Makefile', 'png', 'a.png/b', 'clip.mp4']) expect(imageType(path)).toBeNull()
  })

  it('is read from GitHub by its blob, typed so the browser draws it', async () => {
    const raw = vi.fn(async () => new Blob(['<svg/>']))
    const blob = await readBlob({ raw } as unknown as GitHub, 'acme/web', 'abc', 'image/svg+xml')
    expect(raw).toHaveBeenCalledWith('/repos/acme/web/git/blobs/abc')
    expect([blob.type, blob.size]).toEqual(['image/svg+xml', 6])
  })

  it('reads a file at a commit from GitHub, its path’s parts escaped, and nothing outside the repository', async () => {
    const commit = 'a'.repeat(40)
    const raw = vi.fn(async () => new Blob(['png']))
    const gh = { raw } as unknown as GitHub
    const blob = await readFileAt(gh, 'acme/web', commit, 'docs/my shot#1.png', 'image/png')
    expect(raw).toHaveBeenCalledWith(`/repos/acme/web/contents/docs/my%20shot%231.png?ref=${commit}`)
    expect(blob.type).toBe('image/png')
    for (const [at, path] of [
      [commit, '../../../user'],
      [commit, 'docs/./a.png'],
      [commit, '/a.png'],
      ['main', 'a.png'],
      [`${commit}/../x`, 'a.png'],
    ])
      await expect(readFileAt(gh, 'acme/web', at, path, 'image/png')).rejects.toThrow()
    expect(raw).toHaveBeenCalledTimes(1)
  })

  it('shows from the page’s memory, but an SVG from a data address, whose document is of no site', async () => {
    URL.createObjectURL = () => 'blob:png'
    const png = await shownAt(new Blob(['png'], { type: 'image/png' }))
    const svg = await shownAt(new Blob(['<svg/>'], { type: 'image/svg+xml' }))
    expect([png.url, svg.url]).toEqual(['blob:png', `data:image/svg+xml;base64,${btoa('<svg/>')}`])
  })
})

describe('a changed video', () => {
  it('is told by its name, a QuickTime movie played as the MP4 it is', () => {
    expect(['clip.mp4', 'a.M4V', 'screen.mov', 'b.webm', 'c.ogv'].map((path) => mediaOf(path)?.type)).toEqual([
      'video/mp4',
      'video/mp4',
      'video/mp4',
      'video/webm',
      'video/ogg',
    ])
    expect([mediaOf('clip.mp4')?.kind, mediaOf('logo.png')?.kind]).toEqual(['video', 'image'])
    for (const path of ['clip.mp3', 'README.md', 'mov']) expect(mediaOf(path)).toBeNull()
  })
})
