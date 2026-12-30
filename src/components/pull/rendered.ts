// Which files show rendered rather than as their source: a Markdown file drawn as GitHub draws it, an SVG as the image
// it is. Picked file by file, and kept as the commits shown change, till another pull request or comparison opens.
import { reactive, watch } from 'vue'

import { openSubjectKey } from '@/stores/view'

const rendered = reactive(new Set<string>())
watch(openSubjectKey, () => rendered.clear())

export const isRendered = (path: string) => rendered.has(path)

/** Shows a file rendered, or as its source. */
export function showRendered(path: string, on: boolean) {
  if (on) rendered.add(path)
  else rendered.delete(path)
}
