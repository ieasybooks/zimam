import { describe, expect, it } from 'vitest'

import { fromGitHub, signed, unsigned } from '@/lib/uploads'

import headers from '../../public/_headers?raw'

const SIGNED = 'https://private-user-images.githubusercontent.com/1/2-clip.mp4?jwt=abc'

describe('an upload on GitHub', () => {
  it('loads only from GitHub’s hosts for uploads, over https on its own port', () => {
    expect(fromGitHub(SIGNED)).toBe(true)
    expect(fromGitHub('https://camo.githubusercontent.com/abc')).toBe(true)
    for (const elsewhere of [
      'http://private-user-images.githubusercontent.com/1/2.mp4',
      'https://private-user-images.githubusercontent.com:8443/1/2.mp4',
      'https://me@private-user-images.githubusercontent.com/1/2.mp4',
      'https://githubusercontent.com.evil.example/1/2.mp4',
      'not an address',
      null,
    ])
      expect(fromGitHub(elsewhere)).toBe(false)
  })

  it('is what the Content Security Policy lets images and videos load, and nothing else is', () => {
    const policy = /Content-Security-Policy: (.*)/.exec(headers)![1]
    const sources = (kind: string) => new RegExp(`(?:^|; )${kind} ([^;]*)`).exec(policy)![1].split(' ')
    // A source as the policy reads one: a host, any host under a domain for `*.`, the scheme's own port.
    const allows = (kind: string, address: string) => {
      const url = URL.parse(address)
      return (
        url?.protocol === 'https:' &&
        !url.port &&
        sources(kind).some((source) => {
          const host = source.replace(/^https:\/\//, '')
          return host.startsWith('*.') ? url.hostname.endsWith(host.slice(1)) : url.hostname === host
        })
      )
    }
    for (const address of [
      SIGNED,
      'https://camo.githubusercontent.com/abc',
      'https://user-images.githubusercontent.com/1/2.mp4',
      'https://github.com/user-attachments/assets/2',
      'https://avatars.githubusercontent.com/u/1',
      'https://api.github.com/x.mp4',
      'https://private-user-images.githubusercontent.com:8443/1/2.mp4',
      'http://private-user-images.githubusercontent.com/1/2.mp4',
    ])
      for (const kind of ['img-src', 'media-src'])
        expect([address, kind, allows(kind, address)]).toEqual([address, kind, fromGitHub(address)])
  })

  it('is signed on GitHub’s host for private uploads, and the same file whatever its signature', () => {
    expect(signed(SIGNED)).toBe(true)
    expect(unsigned(SIGNED)).toBe(unsigned(SIGNED.replace('abc', 'xyz')))
    expect(signed('https://user-images.githubusercontent.com/1/2.mp4')).toBe(false)
    expect(signed('https://private-user-images.githubusercontent.com/1/2.mp4')).toBe(false)
  })
})
