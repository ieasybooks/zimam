<script setup lang="ts">
// The areas part: how much of the diff each area is, largest first, with its lines, its files and how many of them are
// viewed. A row narrows the tree and the diff to its area; its chevron lists its files, each with why it's there.
import UIcon from '@nuxt/ui/components/Icon.vue'
import USkeleton from '@nuxt/ui/components/Skeleton.vue'
import UTooltip from '@nuxt/ui/components/Tooltip.vue'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

import { roving, unfolds } from '@/components/keys'
import LineCounts from '@/components/LineCounts.vue'
import AreaBar from '@/components/pull/AreaBar.vue'
import { reasonOf } from '@/components/pull/areas'
import { areaColor, areaName, tickLook } from '@/components/pull/looks'
import { activeFile, showFile } from '@/components/pull/navigation'
import { formatNumber } from '@/locale'
import { counted, leftOut, openedAreas, ranked, type Share } from '@/stores/areas'
import { areasState, canTick, filesState, onlyArea, showOnly, toggleViewed, viewedState } from '@/stores/pull'
import type { Area } from '@/types'

const { t } = useI18n()

const widest = computed(() => Math.max(1, ...ranked.value.map((share) => share.lines)))

function toggleOpen(area: Area) {
  if (openedAreas.has(area)) openedAreas.delete(area)
  else openedAreas.add(area)
}

const generated = computed(() => leftOut.value.filter((file) => file.generated).length)
const vendored = computed(() => leftOut.value.length - generated.value)

const folderOf = (path: string) => path.split('/').at(-2) ?? ''

const filesOf = (share: Share) => t('pull.filesCount', { n: formatNumber(share.files.length) }, share.files.length)
const linesOf = (share: Share) => t('areas.changedLines', { n: formatNumber(share.lines) }, share.lines)

// ↓ and ↑ from row to row; on a row, toward the reading end opens its files and back folds them.
const arrows = roving('[data-row]')
function onKey(event: KeyboardEvent) {
  const area = (event.target as HTMLElement).dataset.area as Area | undefined
  const open = unfolds(event)
  if (area && open !== null) {
    event.preventDefault()
    if (open !== openedAreas.has(area)) toggleOpen(area)
  } else arrows(event)
}
</script>

<template>
  <div v-if="filesState === 'loading' || areasState === 'reading'" class="space-y-3 p-4">
    <span class="sr-only">{{ t('areas.reading') }}</span>
    <USkeleton class="h-4 w-2/3" />
    <USkeleton class="h-2" />
    <USkeleton v-for="n in 4" :key="n" class="h-10" />
  </div>
  <p v-else-if="!counted.files" class="px-4 py-10 text-center text-[13px] text-muted">{{ t('areas.none') }}</p>
  <div v-else class="text-[13px]">
    <div class="space-y-3 border-b border-default px-4 py-3">
      <p class="text-toned">
        <i18n-t keypath="areas.summary" scope="global">
          <template #lines>
            <span class="font-medium text-highlighted">{{
              t('areas.changedLines', { n: formatNumber(counted.lines) }, counted.lines)
            }}</span>
          </template>
          <template #files>
            <span class="font-medium text-highlighted">{{
              t('pull.filesCount', { n: formatNumber(counted.files) }, counted.files)
            }}</span>
          </template>
        </i18n-t>
      </p>
      <AreaBar />
    </div>

    <ul class="py-1" @keydown="onKey">
      <li v-for="share in ranked" :key="share.area">
        <div
          class="group relative flex items-start gap-1 py-2 ps-1 pe-4 transition-colors hover:bg-elevated/60"
          :class="onlyArea === share.area && 'picked'"
        >
          <UTooltip :text="t(openedAreas.has(share.area) ? 'areas.hideFiles' : 'areas.showFiles')">
            <button
              type="button"
              class="relative z-1 grid size-6 shrink-0 place-items-center rounded-sm text-muted focus-ring hover:text-highlighted"
              :aria-expanded="openedAreas.has(share.area)"
              :aria-label="
                t(openedAreas.has(share.area) ? 'areas.hideFilesLabel' : 'areas.showFilesLabel', {
                  area: areaName(share.area),
                })
              "
              @click="toggleOpen(share.area)"
            >
              <UIcon
                :name="openedAreas.has(share.area) ? 'i-octicon-chevron-down-16' : 'i-octicon-chevron-right-16'"
                class="size-3.5 rtl:-scale-x-100"
              />
            </button>
          </UTooltip>
          <button
            type="button"
            data-row
            :data-area="share.area"
            class="cover flex min-w-0 flex-1 flex-col gap-1.5 text-start"
            :aria-pressed="onlyArea === share.area"
            :aria-label="
              t('areas.rowLabel', { area: areaName(share.area), lines: linesOf(share), files: filesOf(share) })
            "
            @click="showOnly(share.area)"
          >
            <span class="flex h-6 w-full items-center gap-2">
              <span class="swatch" :style="{ '--swatch': areaColor(share.area) }" />
              <span class="min-w-0 flex-1 truncate font-medium text-highlighted">{{ areaName(share.area) }}</span>
              <span class="text-[12px] text-toned tabular-nums">{{
                t('areas.lines', { n: formatNumber(share.lines) }, share.lines)
              }}</span>
            </span>
            <span class="block h-1 w-full">
              <span
                class="block h-full origin-left rounded-full bg-(--ui-text-dimmed)/45 transition-transform duration-300 rtl:origin-right"
                :style="{ transform: `scaleX(${share.lines / widest})` }"
              />
            </span>
            <span class="flex flex-wrap items-center gap-x-3 text-[12px] text-muted">
              <LineCounts :additions="share.additions" :deletions="share.deletions" />
              <span>{{ filesOf(share) }}</span>
              <span class="inline-flex items-center gap-1" :class="share.viewed === share.files.length && 'text-toned'">
                <UIcon
                  v-if="share.viewed === share.files.length"
                  name="i-octicon-check-16"
                  class="size-3.5 text-primary"
                />
                {{ t('pull.viewedOf', { n: formatNumber(share.viewed), of: formatNumber(share.files.length) }) }}
              </span>
            </span>
          </button>
        </div>

        <ul v-if="openedAreas.has(share.area)" class="pb-2">
          <li
            v-for="file in share.files"
            :key="file.path"
            class="group relative flex items-start py-1 ps-6 pe-4 transition-colors hover:bg-elevated/60"
            :class="activeFile === file.path ? 'text-highlighted' : 'text-toned'"
          >
            <!-- The browser's own hint, as in the files tree: an area can list hundreds of files. -->
            <button
              type="button"
              class="relative z-1 grid size-6 shrink-0 place-items-center rounded-sm transition-colors disabled:invisible"
              :class="tickLook(viewedState(file) === 'viewed').color"
              :aria-label="t('pull.fileViewed', { name: file.path })"
              :aria-pressed="viewedState(file) === 'viewed'"
              :title="t('pull.viewed')"
              :disabled="!canTick([file])"
              @click="toggleViewed([file])"
            >
              <UIcon :name="tickLook(viewedState(file) === 'viewed').icon" class="size-4" />
            </button>
            <button
              type="button"
              class="cover flex min-w-0 flex-1 flex-col py-0.5 text-start"
              :title="file.path"
              @click="showFile(file.path)"
            >
              <!-- The folder it's in, before its name: two files of an area can share a name. -->
              <span class="truncate font-mono text-[12px] rtl:text-right" dir="ltr"
                ><span v-if="folderOf(file.path)" class="text-muted">{{ folderOf(file.path) }}/</span
                >{{ file.path.split('/').pop() }}</span
              >
              <span v-if="file.place" class="text-[12px] text-muted">{{ reasonOf(file.place) }}</span>
            </button>
            <span class="pt-1 font-mono text-[12px] text-muted tabular-nums">{{
              file.additions + file.deletions ? formatNumber(file.additions + file.deletions) : '–'
            }}</span>
          </li>
        </ul>
      </li>
    </ul>

    <div class="space-y-2 border-t border-default px-4 py-3 text-[12px] text-muted">
      <p v-if="areasState === 'paths'" class="flex gap-2">
        <UIcon name="i-octicon-alert-16" class="mt-0.5 size-3.5 shrink-0 text-warning" />{{ t('areas.pathsOnly') }}
      </p>
      <p v-if="generated" class="flex gap-2">
        <UIcon name="i-octicon-info-16" class="mt-0.5 size-3.5 shrink-0" />{{
          t('areas.generated', { n: formatNumber(generated) }, generated)
        }}
      </p>
      <p v-if="vendored" class="flex gap-2">
        <UIcon name="i-octicon-info-16" class="mt-0.5 size-3.5 shrink-0" />{{
          t('areas.vendored', { n: formatNumber(vendored) }, vendored)
        }}
      </p>
      <p class="flex gap-2">
        <UIcon name="i-octicon-light-bulb-16" class="mt-0.5 size-3.5 shrink-0" />{{ t('areas.hint') }}
      </p>
    </div>
  </div>
</template>
