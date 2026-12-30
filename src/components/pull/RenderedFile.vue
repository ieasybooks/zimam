<script setup lang="ts">
// A changed Markdown file shown rendered, as GitHub draws it, with the blocks its changes add and remove marked.
import { onBeforeUnmount, ref, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'

import { followHere, placeText, textOptions } from '@/components/issueText'
import { keepSideways } from '@/components/sideways'
import SkeletonLines from '@/components/SkeletonLines.vue'
import { clean } from '@/lib/clean'
import { imageType, shownAt, type Shown } from '@/lib/media'
import { drawChanges, repositoryImage, type Version } from '@/lib/rendered'
import { bytesAt, drawnOf, type PullFile } from '@/stores/pull'

/** `link` is the file's page on GitHub. */
const props = defineProps<{ file: PullFile; link: string }>()
const { t } = useI18n()

const root = useTemplateRef<HTMLElement>('root')
const state = ref<'reading' | 'failed' | 'ready'>('reading')

// The images it shows from the repository, at the commits its versions were read at, are read from GitHub, which a
// private repository's need, and let go of once the drawing gives way to another or goes. A file there that isn't an
// image by its name, or that GitHub can't give, shows its words.
let shown: Shown[] = []
function release() {
  for (const each of shown) each.release()
  shown = []
}
function readImages(fragment: DocumentFragment, versions: Version[], isStale: () => boolean) {
  const commits = new Set(versions.map((version) => version.commit))
  for (const image of fragment.querySelectorAll('img')) {
    const file = repositoryImage(image.getAttribute('src') ?? '', versions[0].repo, commits)
    if (!file) continue
    // Till its bytes come, it loads nothing.
    image.removeAttribute('src')
    const type = imageType(file.path)
    if (!type) {
      image.replaceWith(image.alt)
      continue
    }
    bytesAt(file.commit, file.path, type)
      .then(shownAt)
      .then(
        (at) => {
          if (isStale()) return at.release()
          shown.push(at)
          image.src = at.url
        },
        () => !isStale() && image.replaceWith(image.alt),
      )
  }
}

watch(
  [() => props.file.oldAt, () => props.file.newAt, root],
  async ([oldAt, newAt, element], _, onCleanup) => {
    if (!element) return
    let stale = false
    onCleanup(() => (stale = true))
    state.value = 'reading'
    try {
      // An added or removed file shows its one version, all of it new or gone, as its name says.
      const [old, next] = await Promise.all([oldAt && newAt ? drawnOf(oldAt) : null, drawnOf(newAt ?? oldAt!)])
      if (stale) return
      const fragment = drawChanges(old, next, (html) => clean(html, textOptions(props.link)))
      release()
      readImages(fragment, old ? [old, next] : [next], () => stale)
      placeText(element, fragment)
      state.value = 'ready'
    } catch {
      if (stale) return
      // Nothing of the drawing before stays: its stops for the change keys would still count.
      release()
      element.replaceChildren()
      state.value = 'failed'
    }
  },
  { immediate: true, flush: 'post' },
)
onBeforeUnmount(release)
</script>

<template>
  <div>
    <SkeletonLines v-if="state === 'reading'" :lines="5" class="p-4" />
    <p v-else-if="state === 'failed'" class="px-4 py-6 text-center text-[13px] text-muted">
      {{ t('pull.rendered.failed') }}
    </p>
    <div
      v-show="state === 'ready'"
      ref="root"
      class="issue-text rendered-text max-w-208 px-4 py-5 sm:px-6"
      @click="followHere"
      @wheel="keepSideways"
    />
  </div>
</template>
