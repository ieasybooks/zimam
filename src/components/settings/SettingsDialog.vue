<script setup lang="ts">
// Settings, in a popup of tabs: down its side, each opening its own settings beside them, or on a phone, across its
// top over them. It keeps one size, whichever tab is open.
import UButton from '@nuxt/ui/components/Button.vue'
import UIcon from '@nuxt/ui/components/Icon.vue'
import UModal from '@nuxt/ui/components/Modal.vue'
import { computed, nextTick, useTemplateRef, watch, type Component } from 'vue'
import { useI18n } from 'vue-i18n'

import CodeThemePicker from '@/components/CodeThemePicker.vue'
import { modified } from '@/components/keys'
import RuleList from '@/components/RuleList.vue'
import GeneralTab from '@/components/settings/GeneralTab.vue'
import ListsTab from '@/components/settings/ListsTab.vue'
import PullTab from '@/components/settings/PullTab.vue'
import WorkspaceTab from '@/components/settings/WorkspaceTab.vue'
import { rtl } from '@/locale'
import { activeWorkspace } from '@/stores/settings'
import { phone, settingsTab, ui, type SettingsTab } from '@/stores/ui'

const { t } = useI18n()

interface Tab {
  icon: string
  panel: Component
  /** A line under the tab's heading, where its settings need one. */
  note?: () => string
}

// The tabs in the order they're listed.
const TABS: Record<SettingsTab, Tab> = {
  general: { icon: 'i-octicon-gear-16', panel: GeneralTab },
  lists: { icon: 'i-octicon-rows-16', panel: ListsTab },
  pull: { icon: 'i-octicon-git-pull-request-16', panel: PullTab },
  code: { icon: 'i-octicon-paintbrush-16', panel: CodeThemePicker, note: () => t('settings.notes.code') },
  rules: { icon: 'i-octicon-filter-16', panel: RuleList, note: () => t('rules.settings.help') },
  workspace: {
    icon: 'i-octicon-briefcase-16',
    panel: WorkspaceTab,
    note: () => t('settings.notes.workspace', { name: activeWorkspace.value?.name }),
  },
}

const tabs = computed(() =>
  (Object.keys(TABS) as SettingsTab[]).filter((tab) => tab !== 'workspace' || activeWorkspace.value),
)
const note = computed(() => TABS[settingsTab.value].note?.() ?? '')

const list = useTemplateRef<HTMLElement>('list')
const scroller = useTemplateRef<HTMLElement>('scroller')
const focusTab = () => list.value?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus()

// Settings open with the keyboard on the open tab, where the arrow keys go from it, rather than on the first button.
function opened(event: Event) {
  event.preventDefault()
  focusTab()
}

// A tab that goes, as the workspace's when it's deleted, gives way to the first, and the keyboard goes with it. Left
// as it was, its tab would open again by itself the moment a workspace came back.
watch(
  [tabs, settingsTab],
  ([shown, tab]) => {
    if (shown.includes(tab)) return
    const focused = list.value?.contains(document.activeElement) ?? false
    settingsTab.value = 'general'
    if (focused) void nextTick(focusTab)
  },
  { immediate: true, flush: 'sync' },
)
// Each tab opens at its top.
watch(settingsTab, () => {
  if (scroller.value) scroller.value.scrollTop = 0
})

// The arrow keys go from tab to tab, along the side or across the top, and open the one gone to. Held with another key
// they're the browser's or the system's, as Back and Forward.
async function step(event: KeyboardEvent) {
  if (modified(event) || event.shiftKey) return
  const [back, forth] = phone.value
    ? rtl.value
      ? ['ArrowRight', 'ArrowLeft']
      : ['ArrowLeft', 'ArrowRight']
    : ['ArrowUp', 'ArrowDown']
  const at = tabs.value.indexOf(settingsTab.value)
  const last = tabs.value.length - 1
  const to =
    event.key === back
      ? at === 0
        ? last
        : at - 1
      : event.key === forth
        ? at === last
          ? 0
          : at + 1
        : event.key === 'Home'
          ? 0
          : event.key === 'End'
            ? last
            : null
  if (to === null) return
  event.preventDefault()
  settingsTab.value = tabs.value[to]!
  await nextTick()
  focusTab()
}
</script>

<template>
  <UModal
    v-model:open="ui.settingsOpen"
    :title="t('settings.title')"
    :fullscreen="phone"
    :ui="{ content: phone ? 'overflow-hidden' : 'h-[min(40rem,calc(100dvh-4rem))] max-w-[54rem] overflow-hidden' }"
    :content="{ onOpenAutoFocus: opened }"
  >
    <template #content>
      <div class="relative flex h-full min-h-0" :class="phone ? 'flex-col' : 'flex-row'">
        <div
          class="flex shrink-0 flex-col"
          :class="phone ? 'border-b border-default' : 'w-52 gap-3 border-e border-default bg-muted/60 p-3'"
        >
          <!-- The popup's name, which UModal's own hidden title gives screen readers. -->
          <p
            class="flex items-center font-semibold text-highlighted"
            :class="phone ? 'h-11 px-4 pe-14 pt-3' : 'h-8 px-2'"
            aria-hidden="true"
          >
            {{ t('settings.title') }}
          </p>
          <div
            ref="list"
            role="tablist"
            :aria-label="t('settings.title')"
            :aria-orientation="phone ? 'horizontal' : 'vertical'"
            class="flex"
            :class="phone ? '[scrollbar-width:none] gap-1 overflow-x-auto px-3' : 'flex-col gap-0.5'"
            @keydown="step"
          >
            <button
              v-for="tab in tabs"
              :id="`settings-tab-${tab}`"
              :key="tab"
              type="button"
              role="tab"
              :aria-selected="settingsTab === tab"
              aria-controls="settings-panel"
              :tabindex="settingsTab === tab ? 0 : -1"
              class="flex shrink-0 items-center gap-2 text-sm whitespace-nowrap focus-ring transition-colors"
              :class="[
                phone ? '-mb-px border-b-2 px-2 py-2.5' : 'h-8 rounded-md px-2 text-start pointer-coarse:h-11',
                phone
                  ? settingsTab === tab
                    ? 'border-primary font-medium text-highlighted'
                    : 'border-transparent text-toned hover:text-highlighted'
                  : settingsTab === tab
                    ? 'bg-elevated font-medium text-highlighted ring-1 ring-default ring-inset'
                    : 'text-toned hover:bg-elevated/60 hover:text-highlighted',
              ]"
              @click="settingsTab = tab"
            >
              <UIcon :name="TABS[tab].icon" class="size-4 shrink-0 text-muted" />
              {{ t(`settings.tabs.${tab}`) }}
            </button>
          </div>
        </div>

        <div
          id="settings-panel"
          role="tabpanel"
          :aria-labelledby="`settings-tab-${settingsTab}`"
          class="flex min-h-0 min-w-0 flex-1 flex-col"
        >
          <div v-if="!phone" class="px-6 pe-14 pt-4 pb-2">
            <h3 class="text-base font-semibold text-highlighted">{{ t(`settings.tabs.${settingsTab}`) }}</h3>
            <p v-if="note" class="mt-0.5 text-xs text-pretty text-muted">{{ note }}</p>
          </div>
          <div ref="scroller" class="min-h-0 flex-1 overflow-y-auto" :class="phone ? 'p-4' : 'px-6 pt-2 pb-6'">
            <template v-if="phone">
              <!-- The tab's name, which its tab across the top shows, for screen readers' list of headings. -->
              <h3 class="sr-only">{{ t(`settings.tabs.${settingsTab}`) }}</h3>
              <p v-if="note" class="mb-4 text-xs text-pretty text-muted">{{ note }}</p>
            </template>
            <component :is="TABS[settingsTab].panel" />
          </div>
        </div>
        <!-- Last in the Tab order, after the open tab's settings, and in the top corner either way. -->
        <UButton
          icon="i-octicon-x-16"
          color="neutral"
          variant="ghost"
          class="absolute end-3 top-3"
          :aria-label="t('settings.close')"
          @click="ui.settingsOpen = false"
        />
      </div>
    </template>
  </UModal>
</template>
