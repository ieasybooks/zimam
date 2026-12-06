<script setup lang="ts">
// Picks one of two branches compared, the base or the head, from the repository's branches, the latest pushed first.
// Typing narrows them; in a repository with more than one list holds, GitHub finds the rest by name.
import UAvatar from '@nuxt/ui/components/Avatar.vue'
import UButton from '@nuxt/ui/components/Button.vue'
import UIcon from '@nuxt/ui/components/Icon.vue'
import UInput from '@nuxt/ui/components/Input.vue'
import UPopover from '@nuxt/ui/components/Popover.vue'
import { computed, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'

import { roving } from '@/components/keys'
import type { Branch } from '@/lib/compare'
import { searchBranches } from '@/lib/compare'
import { normalize } from '@/lib/text'
import { relativeTime } from '@/locale'
import { now } from '@/stores/clock'
import { branches, offered, pickBranch } from '@/stores/compare'
import { gitHub } from '@/stores/data'
import { openCompare } from '@/stores/view'

const props = defineProps<{ which: 'base' | 'head' }>()
const { t } = useI18n()
const open = ref(false)
const search = ref('')

const picked = computed(() => openCompare.value?.[props.which] ?? null)
const known = computed(() => (branches.value && branches.value !== 'failed' ? branches.value : null))

// In a repository with more branches than the first list, GitHub finds the rest by the name typed, a moment after
// typing stops: what it found, or that it's looking or couldn't. Only the last search answers, though the same name was
// typed before it.
const PAUSE_MS = 250
type Found = { list: Branch[] | 'searching' | 'failed' }
const found = shallowRef<Found | null>(null)
watch([search, known], ([text, list]) => {
  found.value = null
  if (!list || list.complete || !text.trim()) return
  const mine: Found = { list: 'searching' }
  found.value = mine
  setTimeout(() => {
    if (found.value !== mine) return
    Promise.resolve()
      .then(() => searchBranches(gitHub(), list.repo, text.trim()))
      .then(
        (names) => found.value === mine && (found.value = { list: names }),
        () => found.value === mine && (found.value = { list: 'failed' }),
      )
  }, PAUSE_MS)
})
const looking = computed(() => (typeof found.value?.list === 'string' ? found.value.list : null))

const shown = computed(() => {
  const text = normalize(search.value.trim())
  const list = Array.isArray(found.value?.list) ? found.value.list : (known.value?.list ?? [])
  return offered(props.which, list).filter((branch) => !text || normalize(branch.name).includes(text))
})

function pick(name: string) {
  open.value = false
  if (name !== picked.value) pickBranch(props.which, name)
}
function first() {
  if (shown.value[0]) pick(shown.value[0].name)
}
const arrows = roving('button')
</script>

<template>
  <UPopover v-model:open="open" :content="{ align: 'start' }" @update:open="search = ''">
    <UButton
      color="neutral"
      variant="outline"
      size="sm"
      icon="i-octicon-git-branch-16"
      trailing-icon="i-octicon-triangle-down-16"
      :aria-label="
        picked ? t(`compare.${which}Named`, { name: picked }) : t(`compare.pick${which === 'base' ? 'Base' : 'Head'}`)
      "
      :ui="{ base: 'max-w-full min-w-0', leadingIcon: 'text-muted', trailingIcon: 'text-muted' }"
    >
      <span class="text-muted">{{ t(`compare.${which}`) }}</span>
      <bdi v-if="picked" class="min-w-0 truncate font-mono text-[12px] text-highlighted">{{ picked }}</bdi>
      <span v-else class="text-toned">{{ t('compare.choose') }}</span>
    </UButton>

    <template #content>
      <div class="w-80 max-w-[calc(100vw-2rem)]">
        <div class="border-b border-default p-1">
          <UInput
            v-model="search"
            icon="i-octicon-search-16"
            variant="none"
            :placeholder="t('compare.findBranch')"
            :aria-label="t('compare.findBranch')"
            autofocus
            class="w-full"
            @keydown.enter.prevent="first"
          />
        </div>
        <p v-if="branches === 'failed'" class="px-3 py-6 text-center text-sm text-muted">
          {{ t('compare.branchesFailed') }}
        </p>
        <p v-else-if="!known" class="px-3 py-6 text-center text-sm text-muted">{{ t('compare.loadingBranches') }}</p>
        <ul v-else class="max-h-80 overflow-y-auto p-1" :aria-label="t(`compare.${which}`)" @keydown="arrows">
          <li v-for="branch in shown" :key="branch.name">
            <button
              type="button"
              :aria-pressed="branch.name === picked"
              class="flex min-h-8 w-full items-center gap-2 rounded-md px-2 py-1 text-start text-sm focus-ring-inset transition-colors hover:bg-elevated focus-visible:bg-elevated pointer-coarse:min-h-11"
              @click="pick(branch.name)"
            >
              <UIcon
                name="i-octicon-check-16"
                class="size-4 shrink-0"
                :class="branch.name === picked ? 'text-primary' : 'invisible'"
              />
              <bdi class="min-w-0 flex-1 truncate font-mono text-[12px] text-highlighted">{{ branch.name }}</bdi>
              <span v-if="branch.name === known.defaultBranch" class="tag shrink-0">{{ t('compare.default') }}</span>
              <span v-else-if="branch.at" class="flex shrink-0 items-center gap-1.5 text-xs text-muted">
                <UAvatar
                  v-if="branch.author.avatarUrl"
                  :src="branch.author.avatarUrl"
                  :alt="branch.author.login ?? branch.author.name"
                  size="3xs"
                />
                {{ relativeTime(Date.parse(branch.at), now) }}
              </span>
            </button>
          </li>
          <li v-if="looking" class="px-2 py-2 text-xs text-muted">
            {{ looking === 'searching' ? t('compare.searching') : t('compare.searchFailed') }}
          </li>
          <li v-else-if="!shown.length" class="px-2 py-6 text-center text-sm text-muted">
            {{ t('compare.noBranch') }}
          </li>
        </ul>
      </div>
    </template>
  </UPopover>
</template>
