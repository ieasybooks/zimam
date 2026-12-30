<script setup lang="ts">
// One image or video of a changed file, with its size in pixels and in bytes. An image is read once it shows, a video
// only once asked for: it can be a hundred megabytes.
import UButton from '@nuxt/ui/components/Button.vue'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'

import { LARGEST_BLOB, shownAt, type Picture, type Shown } from '@/lib/media'
import { formatBytes, formatNumber, rtl } from '@/locale'

/**
 * `label` says which side it is, beside the other, and `name` what it is. `tone`: the side's color, none for a picture
 * both sides share.
 */
const props = defineProps<{ picture: Picture; label: string | null; tone: 'add' | 'del' | null; name: string }>()
const { t } = useI18n()

// `failed`: GitHub couldn't give it. `broken`: the browser couldn't show what it gave.
const state = ref<'asking' | 'reading' | 'ready' | 'failed' | 'broken'>('asking')
const shown = ref<Shown | null>(null)
const url = computed(() => shown.value?.url ?? null)
const bytes = ref<number | null>(null)
const pixels = ref<{ width: number; height: number } | null>(null)
// The width an image is drawn at: its own, or a width of Zimam's for one that has none, as an SVG icon that gives only
// its proportions. Its frame takes the image's width, so an image with none of its own would take none.
const SOME_WIDTH = 192
const width = ref<number | null>(null)
// An SVG is drawn at any size: it has no size in pixels to say.
const vector = ref(false)
// GitHub gives no blob's bytes past its largest.
const tooBig = computed(() => (props.picture.bytes ?? 0) > LARGEST_BLOB)
const size = computed(() => bytes.value ?? props.picture.bytes ?? null)

function forget() {
  shown.value?.release()
  shown.value = pixels.value = bytes.value = width.value = null
}
// What the browser can't show isn't kept in the page's memory either, but its size still shows.
function broken() {
  shown.value?.release()
  shown.value = null
  state.value = 'broken'
}
// Another picture in its place starts over: an image is read at once, a video asked for afresh.
let reading = 0
watch(
  () => props.picture.id,
  () => {
    reading++
    forget()
    state.value = 'asking'
    if (props.picture.kind === 'image' && !tooBig.value) void load()
  },
  { immediate: true },
)
onBeforeUnmount(() => {
  reading++
  forget()
})

async function load() {
  const own = ++reading
  state.value = 'reading'
  try {
    const blob = await props.picture.read()
    if (own !== reading) return
    const at = await shownAt(blob)
    if (own !== reading) return at.release()
    bytes.value = blob.size
    vector.value = blob.type === 'image/svg+xml'
    shown.value = at
    state.value = 'ready'
  } catch {
    if (own === reading) state.value = 'failed'
  }
}

function measure(event: Event) {
  const media = event.target as HTMLImageElement | HTMLVideoElement
  const [wide, high] =
    'videoWidth' in media ? [media.videoWidth, media.videoHeight] : [media.naturalWidth, media.naturalHeight]
  if (media instanceof HTMLImageElement) width.value = wide || SOME_WIDTH
  pixels.value = wide && high && !vector.value ? { width: wide, height: high } : null
}
</script>

<template>
  <!-- In the reader's direction, though the pair it's one of keeps old on the left. -->
  <figure
    class="flex max-w-full min-w-0 flex-col items-center gap-2"
    :class="picture.kind === 'video' && 'w-full'"
    :dir="rtl ? 'rtl' : 'ltr'"
  >
    <div :class="[picture.kind === 'image' ? 'image-frame' : 'video-frame', tone && `media-${tone}`]">
      <template v-if="state === 'ready' && url">
        <img
          v-if="picture.kind === 'image'"
          :src="url"
          :alt="name"
          :width="width ?? undefined"
          class="block max-h-128 max-w-full object-contain"
          @load="measure"
          @error="broken"
        />
        <video
          v-else
          :src="url"
          :aria-label="name"
          controls
          playsinline
          preload="metadata"
          class="block max-h-128 max-w-full"
          @loadedmetadata="measure"
          @error="broken"
        />
      </template>
      <p v-else-if="tooBig" class="px-4 py-6 text-center text-[13px] text-muted">
        {{ t(`pull.${picture.kind}.tooBig`) }}
        <a :href="picture.link" target="_blank" rel="noopener" class="font-medium text-toned underline">{{
          t('pull.onGitHub')
        }}</a>
      </p>
      <p v-else-if="state === 'failed' || state === 'broken'" class="px-4 py-6 text-center text-[13px] text-muted">
        {{ t(`pull.${picture.kind}.${state}`) }}
      </p>
      <div v-else-if="picture.kind === 'image'" class="h-40 w-56 max-w-full animate-pulse bg-elevated/60" />
      <div v-else class="flex h-40 w-full items-center justify-center px-4">
        <UButton
          color="neutral"
          variant="outline"
          size="sm"
          icon="i-octicon-play-16"
          :loading="state === 'reading'"
          :label="state === 'reading' ? t('pull.video.loading') : t('pull.video.load')"
          @click="load"
        />
      </div>
    </div>
    <figcaption
      v-if="label || pixels || size !== null"
      class="image-caption flex flex-wrap justify-center text-[12px] text-muted"
    >
      <span v-if="label" class="font-medium text-toned">{{ label }}</span>
      <span v-if="pixels" class="tabular-nums">{{
        t('pull.image.pixels', { width: formatNumber(pixels.width), height: formatNumber(pixels.height) })
      }}</span>
      <span v-if="size !== null" class="tabular-nums">{{ formatBytes(size) }}</span>
    </figcaption>
  </figure>
</template>
