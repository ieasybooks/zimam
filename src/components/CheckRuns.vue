<script setup lang="ts">
import USkeleton from '@nuxt/ui/components/Skeleton.vue'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'

import CheckRow from '@/components/CheckRow.vue'
import { runsSummary } from '@/components/checks'
import { opensHere } from '@/components/keys'
import type { CheckRuns } from '@/lib/checks'
import { isDefinitiveRefusal } from '@/lib/github'
import { warmOf } from '@/lib/warm'
import { formatNumber } from '@/locale'
import { checkRuns, client, manualSyncTick, peekCheckRuns, peekCheckRunsSync, repos, status } from '@/stores/data'
import { itemPlace, placeLink, showPlace } from '@/stores/view'
import type { ListItem } from '@/types'

const props = defineProps<{ item: ListItem }>()
const { t } = useI18n()

const answer = ref<CheckRuns | null>(null)
// Whether no answer could be read, and whether the answer shown is older than the last read, which failed.
const failed = ref(false)
const behind = ref(false)
// Read once the popover opens, so only the checks someone looks at cost anything, and again after each sync while it's
// open: a run can finish while the checks as a whole still run, which nothing in the item says. A sync that changed the
// item had them read already, as it went. What it shows stays until the new answer is in, and an answer to an earlier
// read is let go.
const FRESH = 30_000
let reads = 0
let readAt = 0
let stopRemoveWatch: (() => void) | null = null
watch(
  client,
  (gh) => {
    stopRemoveWatch?.()
    stopRemoveWatch =
      (gh &&
        warmOf(gh)?.onRemove((kind, name, fromPeer) => {
          if (!fromPeer || kind !== 'view') return
          const expected =
            props.item.kind === 'branch'
              ? (() => {
                  const fullName = repos.value.get(props.item.repoId)?.fullName
                  return fullName ? `commitChecks:${fullName.toLowerCase()}@${props.item.head}` : null
                })()
              : `checks:${props.item.id}`
          if (!expected || name !== expected) return
          reads++
          answer.value = null
          behind.value = false
          failed.value = true
          readAt = 0
        })) ??
      null
  },
  { immediate: true },
)
onBeforeUnmount(() => {
  stopRemoveWatch?.()
  stopRemoveWatch = null
})
watch(
  [
    () => props.item.id,
    () => (props.item.kind === 'branch' ? props.item.head : ''),
    () => props.item.updatedAt,
    () => props.item.checks,
    () => status.value.syncedAt,
    manualSyncTick,
  ],
  ([id, head, updatedAt, checks, , manual], before) => {
    const [idBefore, headBefore, updatedBefore, checksBefore, , manualBefore] = before ?? []
    const headChanged = headBefore !== undefined && head !== headBefore
    const forced = manualBefore !== undefined && manual !== manualBefore
    const synced = !forced && !headChanged && id === idBefore && updatedAt === updatedBefore && checks === checksBefore
    if (synced && Date.now() - readAt < FRESH) return
    readAt = Date.now()
    const read = ++reads
    let answered = false
    if (idBefore === undefined || id !== idBefore || headChanged) {
      behind.value = false
      const syncHit = peekCheckRunsSync(props.item)
      answer.value = syncHit ? syncHit.runs : null
      if (!syncHit) {
        void peekCheckRuns(props.item).then((stored) => {
          if (read === reads && !answered && stored) answer.value = stored.runs
        })
      }
    }
    failed.value = false
    checkRuns(props.item, forced).then(
      (runs) => {
        if (read !== reads) return
        answered = true
        answer.value = runs
        behind.value = false
      },
      (error) => {
        if (read !== reads) return
        answered = true
        if (isDefinitiveRefusal(error)) {
          answer.value = null
          behind.value = false
          failed.value = true
        } else if (answer.value) {
          behind.value = true
        } else {
          failed.value = true
        }
        // So the sync's end asks again.
        readAt = 0
      },
    )
  },
  { immediate: true },
)

const summary = computed(() => runsSummary(answer.value?.runs ?? []))

const more = computed(() => answer.value?.unread ?? 0)
const page = computed(() => itemPlace(props.item, 'checks'))
</script>

<template>
  <div class="w-80 max-w-[calc(100vw-2rem)]">
    <div class="border-b border-default p-3">
      <p class="text-sm font-medium text-highlighted">{{ t('checks.title') }}</p>
      <p v-if="answer && summary" class="mt-0.5 text-xs text-muted">{{ summary }}</p>
      <p v-if="answer && behind" class="mt-0.5 text-xs text-muted">{{ t('checks.behind') }}</p>
    </div>

    <div v-if="!answer && !failed" class="space-y-3 p-3" aria-busy="true">
      <span class="sr-only">{{ t('checks.loading') }}</span>
      <div v-for="index in 3" :key="index" class="flex items-center gap-2" aria-hidden="true">
        <USkeleton class="size-4 rounded-full" />
        <USkeleton class="h-3" :style="{ width: `${40 + index * 12}%` }" />
      </div>
    </div>

    <p v-else-if="failed" class="px-3 py-4 text-sm text-muted">{{ t('checks.failed') }}</p>

    <p v-else-if="!answer?.runs.length" class="px-3 py-4 text-sm text-muted">{{ t('checks.none') }}</p>

    <ul v-else class="enter max-h-80 overflow-y-auto p-1">
      <li v-for="(run, index) in answer.runs" :key="index">
        <CheckRow :run="run" class="rounded-md px-2 text-sm" />
      </li>
    </ul>

    <div class="flex items-center justify-between gap-3 border-t border-default px-3 py-2 text-xs">
      <span class="text-muted">{{ more > 0 ? t('checks.more', { n: formatNumber(more) }, more) : '' }}</span>
      <a
        v-if="page"
        :href="placeLink(page)"
        class="rounded-sm text-toned focus-ring transition-colors hover:text-highlighted hover:underline"
        @click="opensHere($event) && showPlace(page)"
      >
        {{ t('checks.open') }}
      </a>
    </div>
  </div>
</template>
