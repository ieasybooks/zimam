// Where each step of the tour looks in its screenshot of the app, 1440 by 900, in each language: the part of the app
// the camera frames (f), what the ring goes around (r), and how close the camera may come (max). Measured from the app
// by the script that took the screenshots.
export type Rect = [x: number, y: number, w: number, h: number]

export interface Shot {
  f: Rect
  r: Rect
  max: number
}

export const TOUR: Record<'en' | 'ar', Shot[]> = {
  en: [
    { f: [432, 490, 504, 250], r: [435, 503, 500, 223], max: 1.5 },
    { f: [48, 190, 384, 420], r: [60, 216, 359, 26], max: 1.5 },
    { f: [48, 250, 384, 460], r: [58, 259, 366, 338], max: 1.5 },
    { f: [48, 230, 384, 360], r: [58, 240, 366, 336], max: 1.5 },
    { f: [48, 170, 384, 420], r: [58, 184, 366, 178], max: 1.5 },
    { f: [440, 170, 640, 420], r: [452, 186, 466, 24], max: 1.5 },
  ],
  ar: [
    { f: [0, 490, 504, 250], r: [3, 503, 500, 223], max: 1.5 },
    { f: [1008, 190, 384, 420], r: [1021, 216, 359, 26], max: 1.5 },
    { f: [1008, 250, 384, 460], r: [1016, 259, 366, 338], max: 1.5 },
    { f: [1008, 230, 384, 360], r: [1016, 240, 366, 336], max: 1.5 },
    { f: [1008, 170, 384, 420], r: [1016, 184, 366, 178], max: 1.5 },
    { f: [420, 170, 580, 260], r: [579, 188, 407, 24], max: 1.5 },
  ],
}
