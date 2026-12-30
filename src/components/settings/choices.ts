// The settings picked from a few choices, as Settings' rows offer them.
import { LOOKS, setLook, type Look } from '@/components/motion'
import { settings } from '@/stores/settings'
import type { Settings } from '@/types'

type Choosable = 'locale' | 'theme' | 'density' | 'bots' | 'longLines' | 'diffView' | 'files'

/** A choice's value, as it reads, and the language it reads in where that's its own. */
interface Choice {
  value: string
  label: string
  lang?: string
}

/** A setting's choices, which of them is picked, and how to pick one. */
export interface Choosing {
  choices: Choice[]
  picked: (value: string) => boolean
  pick: (value: string) => void
}

/** The choices of a setting, each read by `label`. */
export function choosing<K extends Choosable>(
  key: K,
  values: readonly Settings[K][],
  label: (value: Settings[K]) => string,
): Choosing {
  return {
    choices: values.map((value) => ({ value, label: label(value), lang: key === 'locale' ? value : undefined })),
    picked: (value) => settings[key] === value,
    pick: (value) =>
      (LOOKS as readonly string[]).includes(key)
        ? setLook(key as Look, value as never)
        : (settings[key] = value as Settings[K]),
  }
}
