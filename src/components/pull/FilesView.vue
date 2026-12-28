<script setup lang="ts">
// The changed files: a toolbar, and every file in one scroll or one at a time.
import UButton from '@nuxt/ui/components/Button.vue'
import UFieldGroup from '@nuxt/ui/components/FieldGroup.vue'
import USkeleton from '@nuxt/ui/components/Skeleton.vue'
import UTooltip from '@nuxt/ui/components/Tooltip.vue'
import { computed, nextTick, onBeforeUnmount, ref, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'

import { useWholeText } from '@/components/cut'
import { kbds, useKeys, useMain } from '@/components/keys'
import { shown } from '@/components/pressed'
import AreaChip from '@/components/pull/AreaChip.vue'
import DiffSection from '@/components/pull/DiffSection.vue'
import FileDiff from '@/components/pull/FileDiff.vue'
import {
  activeFile,
  asked,
  currentFile,
  inView,
  notePlace,
  onBring,
  reveal,
  fileElement,
  showFile,
  tickInPlace,
} from '@/components/pull/navigation'
import { showPart } from '@/components/pull/parts'
import ScopeCard from '@/components/pull/ScopeCard.vue'
import { scroller as diffScroller } from '@/components/pull/scroller'
import SinceVisit from '@/components/pull/SinceVisit.vue'
import { changeTo } from '@/components/pull/steps'
import ViewedButton from '@/components/pull/ViewedButton.vue'
import { scrollUpDown } from '@/components/sideways'
import { formatHash, formatNumber } from '@/locale'
import {
  awaitingAreas,
  canTick,
  fileMode,
  filesCapped,
  filesState,
  freshFile,
  pull,
  subject,
  scope,
  fileOrder,
  headed,
  sections,
  setFileMode,
  shownFiles,
  setViewed,
  type Section,
  totals,
  viewedState,
} from '@/stores/pull'
import { settings } from '@/stores/settings'
import { commitSteps, stepCommits } from '@/stores/stack'
import { openKeys, phone } from '@/stores/ui'

const { t } = useI18n()
const stepText = computed(() => {
  const { previous, next } = commitSteps.value
  return {
    previous:
      previous && 'layer' in previous
        ? t('pull.scope.previousLayer', { n: formatHash(previous.layer.ref.number) })
        : t('pull.scope.previous'),
    next:
      next && 'layer' in next
        ? t('pull.scope.nextLayer', { n: formatHash(next.layer.ref.number) })
        : t('pull.scope.next'),
  }
})

// GitHub's count of a pull request's files says how many there are, unless it's no more than the list: a push since
// made more. Two branches compared have no count.
const cappedNote = computed(() => {
  if (!pull.value) return t('compare.capped')
  const count = pull.value.changedFiles
  return count > totals.value.files + totals.value.left
    ? t('pull.capped', { n: formatNumber(count) })
    : t('pull.cappedMaybe')
})
const scroller = useTemplateRef<HTMLElement>('scroller')
// Lent as soon as it's there, before each file's own mount looks for it.
watch(scroller, (box) => (diffScroller.value = box), { flush: 'sync' })
onBeforeUnmount(() => {
  diffScroller.value = null
  onBring(null)
})

const one = computed(() => fileMode.value === 'one')
const index = computed(() =>
  Math.max(
    0,
    shownFiles.value.findIndex((file) => file.path === currentFile.value),
  ),
)
const current = computed(() => shownFiles.value[index.value] ?? null)

// FileDiff's marks: each file's section, and in it its sticky header, where each change starts and its new lines.
/** Where the diff's lines start showing: under the sticky header of the file at the top. */
function readingTop(box: HTMLElement) {
  const header = box.querySelector('[data-path] > header')
  return box.getBoundingClientRect().top + (header?.getBoundingClientRect().height ?? 0)
}

let frame = 0
function onScroll() {
  cancelAnimationFrame(frame)
  frame = requestAnimationFrame(() => {
    const box = scroller.value
    if (!box) return
    const top = readingTop(box)
    let found: string | null = null
    for (const section of box.querySelectorAll<HTMLElement>('[data-path]')) {
      if (section.getBoundingClientRect().top <= top) found = section.dataset.path ?? null
      else break
    }
    inView.value = found ?? shownFiles.value[0]?.path ?? null
  })
}

// --- In one scroll, a long pull request's files mount a few at a time: the first at once, the rest a batch at a time
// as the page has a moment. Showing all the changes, or a commit, then answers at once rather than after every file.
const FIRST = 12
const BATCH = 16
const mounted = ref(FIRST)
const mountedFiles = computed(() => shownFiles.value.slice(0, mounted.value))
let growing: ReturnType<typeof setTimeout> | undefined
watch(
  [mounted, shownFiles],
  () => {
    clearTimeout(growing)
    if (mounted.value < shownFiles.value.length) growing = setTimeout(() => (mounted.value += BATCH))
  },
  { immediate: true },
)
watch(
  () => scope.value?.key,
  () => (mounted.value = FIRST),
)
onBeforeUnmount(() => clearTimeout(growing))

const sectionStarts = computed(
  () =>
    new Map(
      sections.value?.flatMap(({ section, files }) =>
        section && headed(section) ? [[files[0].path, { section, files }] as const] : [],
      ),
    ),
)

// Areas folded shut by the reader: their files stay out of the scroll until it opens again.
const foldedAreas = ref(new Set<Section>())
const areaOfFile = computed(
  () =>
    new Map(
      sections.value?.flatMap(({ section, files }) => (section ? files.map((f) => [f.path, section] as const) : [])),
    ),
)
const inFoldedArea = (path: string) => foldedAreas.value.has(areaOfFile.value.get(path)!)
function foldArea(section: Section, folded: boolean) {
  if (folded) foldedAreas.value.add(section)
  else foldedAreas.value.delete(section)
}

// The files shown come in another order, or some come or go: the diff keeps the file being read where it was, and the
// files after it mount a batch at a time again. Asked before the diff is drawn anew, while the file is still where the
// reader left it. Other commits start at the top.
watch(
  [() => shownFiles.value.map((file) => file.path).join('\n'), () => scope.value?.key],
  ([, run], [, before]) => {
    if (run !== before) return
    const back = notePlace()
    const at = shownFiles.value.findIndex((file) => file.path === activeFile.value)
    mounted.value = Math.max(FIRST, at + 1 + BATCH)
    void back()
  },
  { flush: 'pre' },
)

/** Mounts the files up to this one and a batch after, so it can come to the top, for what's asked of it. */
async function mountTo(path: string) {
  const area = areaOfFile.value.get(path)
  if (area && foldedAreas.value.delete(area)) await nextTick()
  const at = shownFiles.value.findIndex((file) => file.path === path)
  if (at < mounted.value) return
  mounted.value = at + 1 + BATCH
  await nextTick()
}
watch(asked, (place) => place && void mountTo(place.path))

// A file asked for comes to the top of the scroll, or shows alone.
onBring(async (path) => {
  if (!one.value) await mountTo(path)
  const target = one.value ? scroller.value?.firstElementChild : fileElement(path)
  if (target) reveal(target, 'start')
})

function step(by: -1 | 1) {
  const list = shownFiles.value
  const at = list.findIndex((file) => file.path === activeFile.value)
  const next = list[Math.min(list.length - 1, Math.max(0, at + by))]
  if (next) void showFile(next.path)
}

function viewedAndNext() {
  const file = current.value
  if (!file || !canTick([file])) return
  if (viewedState(file) !== 'viewed') setViewed([file], true)
  step(1)
}

// --- The commits shown ---
const scopeLabel = computed(() => {
  const commits = scope.value?.commits
  if (!commits) return { sha: '', text: t('pull.scope.all') }
  if (commits.length === 1) return { sha: commits[0].short, text: commits[0].headline }
  return { sha: '', text: t('pull.scope.commits', { n: formatNumber(commits.length) }, commits.length) }
})
watch(
  () => scope.value?.key,
  () => scroller.value?.scrollTo({ top: 0 }),
)
const diffKey = (path: string) => `${scope.value?.key ?? ''}:${path}`

// The change the keys last went to.
let lastChange: Element | null = null
function changeStep(by: -1 | 1) {
  const box = scroller.value
  if (!box) return
  const top = readingTop(box)
  const bottom = box.getBoundingClientRect().bottom
  const inSight = (mark: Element) => {
    if (!mark.checkVisibility({ contentVisibilityAuto: true })) return false
    const place = mark.getBoundingClientRect()
    return place.bottom > top && place.top < bottom
  }
  const files = [...box.querySelectorAll<HTMLElement>('[data-path]')]
  const here = Math.max(
    0,
    files.findLastIndex((file) => file.getBoundingClientRect().top <= top),
  )
  const marks = files.flatMap((file, at) => [...file.querySelectorAll('[data-change]')].map((mark) => ({ mark, at })))
  const changes = marks.map(({ mark, at }) => ({
    file: at,
    y: at === here ? mark.getBoundingClientRect().top - top : null,
  }))
  const last = marks.findIndex(({ mark }) => mark === lastChange)
  const next = changeTo(by, changes, here, last >= 0 && inSight(marks[last].mark) ? last : null)
  if (next === null) return
  lastChange = marks[next].mark
  reveal(lastChange, 'center')
}

/** Goes to the first new line of the first file changed since the last visit, or to the file while it isn't drawn. */
function firstNew() {
  const first = shownFiles.value.find(freshFile)
  if (!first) return
  const mark = one.value ? null : fileElement(first.path)?.querySelector('[data-fresh]')
  if (mark) reveal(mark, 'center')
  else void showFile(first.path)
}

useKeys({
  changes: [() => changeStep(1), () => changeStep(-1)],
  files: [() => step(1), () => step(-1)],
  viewed: () => {
    const file = shownFiles.value.find((each) => each.path === activeFile.value)
    if (file && one.value) viewedAndNext()
    else if (file) void tickInPlace([file])
  },
})
useMain(scroller)
watch(shownFiles, () => onScroll())

onBeforeUnmount(() => cancelAnimationFrame(frame))

const scopeTip = useWholeText(useTemplateRef<HTMLElement>('scopeText'))
</script>

<template>
  <div class="flex min-h-0 flex-col">
    <!-- Over the files, a wheel moving up or down here scrolls them, as anywhere over the diff. -->
    <div
      class="flex h-11 shrink-0 items-center gap-2 border-b border-default px-3 sm:px-4"
      @wheel="scrollUpDown($event, scroller)"
    >
      <div class="flex min-w-0 items-center" role="group" :aria-label="t('pull.scope.label')">
        <UTooltip v-bind="scopeTip({ text: t('pull.scope.pick') }, scopeLabel.text)">
          <UButton
            color="neutral"
            :variant="scope ? 'soft' : 'ghost'"
            size="sm"
            icon="i-octicon-git-commit-16"
            class="max-w-72 min-w-0"
            :aria-label="`${t('pull.scope.pick')}: ${scopeLabel.sha} ${scopeLabel.text}`"
            @click="showPart('commits')"
          >
            <span class="flex min-w-0 items-baseline gap-1.5">
              <code v-if="scopeLabel.sha" class="font-mono text-[12px] text-toned">{{ scopeLabel.sha }}</code>
              <bdi ref="scopeText" class="truncate" :class="scopeLabel.sha && 'max-md:hidden'" dir="auto">{{
                scopeLabel.text
              }}</bdi>
            </span>
          </UButton>
        </UTooltip>
        <UTooltip :text="stepText.previous" :kbds="kbds('commits')">
          <UButton
            color="neutral"
            variant="ghost"
            size="sm"
            icon="i-octicon-chevron-left-16"
            :aria-label="stepText.previous"
            :disabled="commitSteps.previous === null"
            :ui="{ leadingIcon: 'rtl:-scale-x-100' }"
            @click="stepCommits(-1)"
          />
        </UTooltip>
        <UTooltip :text="stepText.next" :kbds="kbds('commits', 1)">
          <UButton
            color="neutral"
            variant="ghost"
            size="sm"
            icon="i-octicon-chevron-right-16"
            :aria-label="stepText.next"
            :disabled="commitSteps.next === null"
            :ui="{ leadingIcon: 'rtl:-scale-x-100' }"
            @click="stepCommits(1)"
          />
        </UTooltip>
      </div>
      <AreaChip />
      <UFieldGroup size="sm" role="group" :aria-label="t('pull.fileMode')">
        <UButton
          v-bind="shown(!one)"
          size="sm"
          :aria-pressed="!one"
          :label="t('pull.modes.all')"
          @click="setFileMode('all')"
        />
        <UButton
          v-bind="shown(one)"
          size="sm"
          :aria-pressed="one"
          :label="t('pull.modes.one')"
          @click="setFileMode('one')"
        />
      </UFieldGroup>
      <UFieldGroup v-if="!phone" size="sm" role="group" :aria-label="t('pull.diffView')">
        <UTooltip :text="t('pull.views.split')">
          <UButton
            v-bind="shown(settings.diffView === 'split')"
            size="sm"
            :aria-pressed="settings.diffView === 'split'"
            icon="i-octicon-columns-16"
            :aria-label="t('pull.views.split')"
            @click="settings.diffView = 'split'"
          />
        </UTooltip>
        <UTooltip :text="t('pull.views.unified')">
          <UButton
            v-bind="shown(settings.diffView === 'unified')"
            size="sm"
            :aria-pressed="settings.diffView === 'unified'"
            icon="i-octicon-rows-16"
            :aria-label="t('pull.views.unified')"
            @click="settings.diffView = 'unified'"
          />
        </UTooltip>
      </UFieldGroup>
      <UFieldGroup v-if="!phone" size="sm" role="group" :aria-label="t('pull.fileOrder')">
        <UTooltip :text="t('pull.orders.areas')">
          <UButton
            v-bind="shown(fileOrder === 'areas')"
            size="sm"
            :aria-pressed="fileOrder === 'areas'"
            icon="i-octicon-stack-16"
            :aria-label="t('pull.orders.areas')"
            @click="fileOrder = 'areas'"
          />
        </UTooltip>
        <UTooltip :text="t('pull.orders.folders')">
          <UButton
            v-bind="shown(fileOrder === 'folders')"
            size="sm"
            :aria-pressed="fileOrder === 'folders'"
            icon="i-octicon-file-directory-16"
            :aria-label="t('pull.orders.folders')"
            @click="fileOrder = 'folders'"
          />
        </UTooltip>
      </UFieldGroup>
      <UTooltip :text="t('pull.whitespaceHelp')">
        <UButton
          v-bind="shown(settings.ignoreSpace)"
          size="sm"
          :aria-pressed="settings.ignoreSpace"
          :label="t('pull.whitespace')"
          class="max-md:hidden"
          @click="settings.ignoreSpace = !settings.ignoreSpace"
        />
      </UTooltip>
      <span class="flex-1" />
      <ViewedButton v-if="shownFiles.length" :files="shownFiles" :aria-label="t('pull.diffViewed')" />
      <UTooltip :text="t('keys.title')" :kbds="kbds('help')">
        <UButton
          color="neutral"
          variant="ghost"
          size="sm"
          icon="i-octicon-command-palette-16"
          :aria-label="t('keys.title')"
          class="max-sm:hidden"
          @click="openKeys"
        />
      </UTooltip>
    </div>

    <div
      ref="scroller"
      class="relative min-h-0 flex-1 overflow-y-auto focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary/60"
      tabindex="0"
      :aria-label="t('pull.changesLabel')"
      @scroll.passive="onScroll"
    >
      <ScopeCard v-if="scope" />
      <SinceVisit v-else @first="firstNew" />
      <p
        v-if="!scope && filesCapped && subject"
        class="border-b border-default px-4 py-2 text-[12px] text-muted sm:px-6"
      >
        {{ cappedNote }}
      </p>
      <div v-if="filesState === 'failed'" class="px-6 py-16 text-center text-toned">{{ t('pull.changesFailed') }}</div>
      <div v-else-if="filesState === 'loading' || awaitingAreas" class="space-y-3 px-6 py-8" aria-busy="true">
        <USkeleton v-for="n in 4" :key="n" class="h-10" />
      </div>
      <p v-else-if="!shownFiles.length" class="px-6 py-16 text-center text-[13px] text-muted">
        {{ scope ? t('pull.scope.empty') : t('pull.end') }}
      </p>

      <template v-else-if="!one">
        <template v-for="file in mountedFiles" :key="diffKey(file.path)">
          <DiffSection
            v-if="sectionStarts.has(file.path)"
            v-bind="sectionStarts.get(file.path)!"
            :folded="foldedAreas.has(sectionStarts.get(file.path)!.section)"
            @update:folded="foldArea(sectionStarts.get(file.path)!.section, $event)"
          />
          <FileDiff v-if="!inFoldedArea(file.path)" :file="file" />
        </template>
        <p v-if="mountedFiles.length === shownFiles.length" class="px-6 py-10 text-center text-[13px] text-muted">
          {{ filesCapped ? t('pull.cappedEnd') : t('pull.end') }}
        </p>
      </template>

      <template v-else-if="current">
        <div class="flex h-11 items-center gap-2 border-b border-default px-3 sm:px-4">
          <UTooltip :text="t('pull.previousFile')" :kbds="kbds('files', 1)">
            <UButton
              color="neutral"
              variant="ghost"
              size="sm"
              icon="i-octicon-chevron-left-16"
              :aria-label="t('pull.previousFile')"
              :disabled="index === 0"
              :ui="{ leadingIcon: 'rtl:-scale-x-100' }"
              @click="step(-1)"
            />
          </UTooltip>
          <span class="font-mono text-[12px] text-muted tabular-nums"
            >{{ formatNumber(index + 1) }} / {{ formatNumber(shownFiles.length) }}</span
          >
          <UTooltip :text="t('pull.nextFile')" :kbds="kbds('files')">
            <UButton
              color="neutral"
              variant="ghost"
              size="sm"
              icon="i-octicon-chevron-right-16"
              :aria-label="t('pull.nextFile')"
              :disabled="index >= shownFiles.length - 1"
              :ui="{ leadingIcon: 'rtl:-scale-x-100' }"
              @click="step(1)"
            />
          </UTooltip>
          <span class="flex-1" />
          <UButton
            color="neutral"
            variant="solid"
            size="sm"
            :label="t('pull.viewedNext')"
            trailing-icon="i-octicon-arrow-right-16"
            :disabled="!canTick([current])"
            :ui="{ trailingIcon: 'rtl:-scale-x-100' }"
            @click="viewedAndNext"
          />
        </div>
        <FileDiff :key="diffKey(current.path)" :file="current" single />
        <div class="flex justify-center px-6 py-10">
          <UButton
            v-if="index < shownFiles.length - 1"
            color="neutral"
            variant="outline"
            :label="t('pull.nextFileNamed', { name: shownFiles[index + 1].path.split('/').pop() })"
            trailing-icon="i-octicon-arrow-right-16"
            :ui="{ trailingIcon: 'rtl:-scale-x-100' }"
            @click="step(1)"
          />
          <p v-else class="text-[13px] text-muted">{{ t('pull.end') }}</p>
        </div>
      </template>
    </div>
  </div>
</template>
