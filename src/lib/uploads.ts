// The files people upload to GitHub, as its HTML links to them. They load only from its hosts for them, which also
// proxy the outside images people link to: the Content Security Policy in public/_headers allows these alone, besides
// the files Zimam reads from GitHub itself and shows from the page's memory, as a changed image.

// GitHub signs the links to uploads on this host anew in every answer. Each lasts five minutes.
const SIGNED_HOST = 'private-user-images.githubusercontent.com'
export const SIGNED_FOR = 5 * 60_000

/** Whether an image or a video is on GitHub's hosts for uploads. */
export function fromGitHub(src: string | null): boolean {
  try {
    const url = new URL(src ?? '')
    return url.protocol === 'https:' && url.hostname.endsWith('.githubusercontent.com') && !url.port && !url.username
  } catch {
    return false
  }
}

/** The address without its signature, should it be one of GitHub's signed links. */
export function unsigned(address: string): string {
  try {
    const url = new URL(address)
    if (url.hostname !== SIGNED_HOST) return address
    url.searchParams.delete('jwt')
    return url.href
  } catch {
    return address
  }
}

/** Whether the address is one of GitHub's signed links, which a fresh answer renews. */
export const signed = (address: string) => unsigned(address) !== address
