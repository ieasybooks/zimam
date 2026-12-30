export interface Spring {
  x: number
  v: number
}
export interface Rect {
  left: number
  top: number
  width: number
  height: number
  right: number
  bottom: number
}
export interface Beat {
  el: HTMLElement
  on: boolean
  u: number
}
export interface Part {
  name: string
  el?: HTMLElement
  step?: (time: number, dt: number) => void
  stop?: () => void
}
export interface Page {
  root: HTMLElement
  win: Window
  calm: boolean
  phone: boolean
  w: number
  h: number
  // How far the page is scrolled, to a fraction of a pixel.
  y: number
  time: number
  quality: number
  pointer: { x: number; y: number; seen: number }
  tracks: { el: HTMLElement; p: number }[]
  all: (q: string, el?: Element) => HTMLElement[]
  on: (t: EventTarget, e: string, f: (e: Event) => void, o?: AddEventListenerOptions) => void
  rect: (el: Element) => Rect
  near: (el: Element, screens?: number) => boolean
  progress: (el: Element) => number
  beatOf: (el: Element) => Beat | null
  trackOf: (el: Element) => { el: HTMLElement; p: number } | null
  emit: (name: string, detail?: unknown, el?: Element) => void
  add: (part: Part) => Part
  get: (name: string, el?: Element) => (Part & Record<string, unknown>) | undefined
  step: (dt?: number) => void
  start: () => void
  pause: () => void
  destroy: () => void
}
export const tools: {
  clamp: (x: number, a?: number, b?: number) => number
  mix: (a: number, b: number, t: number) => number
  range: (x: number, a: number, b: number) => number
  smooth: (t: number) => number
  outCubic: (t: number) => number
  spring: (x?: number) => Spring
  pull: (s: Spring, to: number, stiffness: number, damping: number, dt: number) => number
  program: (
    gl: WebGLRenderingContext | WebGL2RenderingContext,
    vs: string,
    fs: string,
  ) => { p: WebGLProgram; u: (n: string) => WebGLUniformLocation | null }
}
export function part(name: string, factory: (page: Page, el: HTMLElement) => Part | null): void
export function mount(
  root: HTMLElement,
  options?: { scroll?: { step: (dt: number) => number; stop: () => void }; first?: (page: Page) => Part },
): Page
