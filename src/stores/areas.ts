// How much of the diff each area is, and what's viewed of each.
import { computed, reactive, watch } from 'vue'

import { AREAS, type Area } from '@/types'

import { listedFiles, viewedState, type PullFile } from './pull'
import { openSubjectKey } from './view'

/** An area of the diff: its files, the lines they add and remove, and how many of them are viewed. */
export interface Share {
  area: Area
  files: PullFile[]
  additions: number
  deletions: number
  /** The lines changed: added and removed. */
  lines: number
  viewed: number
}

/** The diff's areas, in their order, each with its share. Files left out of the areas, as generated ones, aren't in any. */
export const shares = computed<Share[]>(() => {
  const by = new Map<Area, Share>()
  for (const file of listedFiles.value) {
    const area = file.place?.area
    if (!area) continue
    let share = by.get(area)
    if (!share) by.set(area, (share = { area, files: [], additions: 0, deletions: 0, lines: 0, viewed: 0 }))
    share.files.push(file)
    share.additions += file.additions
    share.deletions += file.deletions
    share.lines += file.additions + file.deletions
    if (viewedState(file) === 'viewed') share.viewed++
  }
  return AREAS.flatMap((area) => by.get(area) ?? [])
})

/** The areas largest first: by the lines they change, then by their files. */
export const ranked = computed(() =>
  shares.value.toSorted((a, b) => b.lines - a.lines || b.files.length - a.files.length),
)

/** The diff's files left out of the areas: generated, or vendored. */
export const leftOut = computed(() => listedFiles.value.filter((file) => file.place && !file.place.area))

/** The lines and files the areas hold. */
export const counted = computed(() => ({
  lines: shares.value.reduce((sum, share) => sum + share.lines, 0),
  files: shares.value.reduce((sum, share) => sum + share.files.length, 0),
}))

/** The areas whose files the areas part lists under them. */
export const openedAreas = reactive(new Set<Area>())

watch(openSubjectKey, () => openedAreas.clear())
