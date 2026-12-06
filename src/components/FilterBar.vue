<script setup lang="ts">
import UButton from '@nuxt/ui/components/Button.vue'
import UDropdownMenu from '@nuxt/ui/components/DropdownMenu.vue'
import type { DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import UInput from '@nuxt/ui/components/Input.vue'
import UKbd from '@nuxt/ui/components/Kbd.vue'
import UPopover from '@nuxt/ui/components/Popover.vue'
import UTooltip from '@nuxt/ui/components/Tooltip.vue'
import { computed, useTemplateRef } from 'vue'
import { useI18n } from 'vue-i18n'

import ChoiceGroup from '@/components/ChoiceGroup.vue'
import FacetMenu, { type Option } from '@/components/FacetMenu.vue'
import { useKeys } from '@/components/keys'
import { pressed } from '@/components/pressed'
import { keepSideways } from '@/components/sideways'
import { CHOICES, NONE, singlePick, SORTS, stackName, toggleValue, type Facet } from '@/lib/filters'
import { formatNumber } from '@/locale'
import { displayRepo, historyPercent, owners, people, status } from '@/stores/data'
import {
  activeView,
  askToSave,
  filters,
  isDefault,
  lastView,
  pasteCompare,
  resetFilters,
  result,
  updateView,
  viewName,
} from '@/stores/view'

const { t } = useI18n()
const search = useTemplateRef<{ inputRef: HTMLInputElement | null }>('search')

const focusSearch = () => search.value?.inputRef?.focus()
useKeys({ search: focusSearch, find: focusSearch })

const counts = computed(() => result.value.counts)
const selected = (facet: Facet) => filters[facet] as string[]

function options(facet: Facet, describe: (value: string) => Omit<Option, 'value' | 'count'>): Option[] {
  const values = CHOICES[facet] ?? [...new Set([...counts.value[facet].keys(), ...selected(facet)])]
  return values.map((value) => ({ value, count: counts.value[facet].get(value) ?? 0, ...describe(value) }))
}

const named = (facet: Facet) => (value: string) => ({ label: t(`filters.${facet}.${value}`) })

const menus = computed(() => {
  const all: [Facet, Option[]][] = [
    ['owner', options('owner', (value) => ({ label: value, avatar: owners.value.get(value) }))],
    ['repo', options('repo', (value) => ({ label: displayRepo(value) }))],
    [
      'label',
      options('label', (value) => ({
        label: value === NONE ? t('filters.label.none') : value,
        color: people.value.colors.get(value),
      })),
    ],
    ['author', options('author', (value) => ({ label: value, avatar: people.value.avatars.get(value) }))],
    [
      'assignee',
      options('assignee', (value) => ({
        label: value === NONE ? t('filters.assignee.none') : value,
        avatar: people.value.avatars.get(value),
      })),
    ],
    ['me', options('me', named('me'))],
    ['review', options('review', named('review'))],
    ['checks', options('checks', named('checks'))],
    ['merge', options('merge', named('merge'))],
    ['updated', options('updated', named('updated'))],
  ]
  // Accounts only matter when the workspace covers more than one, or one is already picked.
  return all.filter(([facet]) => facet !== 'owner' || owners.value.size > 1 || filters.owner.length > 0)
})

// A stack has no menu: a row's stack picks it, and its button here unpicks it.
const stacks = computed(() =>
  filters.stack.map((value) => {
    const { repo, number } = stackName(value)
    return { value, label: `${displayRepo(repo)}#${number}` }
  }),
)

const TOGGLES = ['kind', 'state', 'status'] as const
const toggle = (facet: Facet, value: string) => toggleValue(filters, facet, value)

const toggles = computed(() =>
  TOGGLES.map((facet) => ({
    facet,
    choices: CHOICES[facet]!.map((value) => ({
      value,
      label: t(`filters.${facet}.${value}`),
      count: counts.value[facet].get(value) ?? 0,
    })),
  })),
)

const sortItems = computed<DropdownMenuItem[]>(() =>
  SORTS.map((sort) => ({
    label: t(`filters.sorts.${sort}`),
    type: 'checkbox',
    checked: filters.sort === sort,
    onSelect: () => (filters.sort = sort),
  })),
)

// Each example's description is the locale string under its key.
const SYNTAX = [
  ['author', 'author:name'],
  ['assignee', 'assignee:name'],
  ['label', 'label:bug,docs'],
  ['repo', 'repo:name'],
  ['stack', 'stack:12'],
  ['is', 'is:draft'],
  ['no', 'no:assignee'],
  ['me', 'author:@me'],
  ['minus', '-author:renovate'],
  ['quotes', 'label:"good first issue"'],
] as const

function addToSearch(example: string) {
  const q = filters.q.trim()
  filters.q = q ? `${q} ${example}` : example
  search.value?.inputRef?.focus()
}

const total = computed(() => result.value.items.length)
const title = computed(() => (activeView.value ? viewName(activeView.value) : t('results.custom')))

// The closed history still loading matters only to a list that shows closed items.
const historyShown = computed(() => {
  const wantsClosed = filters.state.length === 0 || filters.state.some((state) => state !== 'open')
  return status.value.historyDone || !wantsClosed || !status.value.syncedAt ? null : historyPercent.value
})
</script>

<template>
  <!-- An issue open beside the list leaves it narrower than the screen: the first row then makes room by its own width.
       Below 47rem the search is shorter, the sort shows only its icon and "Update view" steps aside; below 36rem the
       search takes a row of its own. -->
  <div class="@container border-b border-default">
    <div
      class="flex flex-wrap items-center gap-x-2 gap-y-3 px-4 pt-4 sm:px-6 lg:@min-[36rem]:h-16 lg:@min-[36rem]:flex-nowrap lg:@min-[36rem]:pt-0"
    >
      <h1
        class="flex min-w-0 flex-1 items-baseline gap-2 text-2xl font-medium text-highlighted lg:text-[28px] lg:leading-9"
      >
        <span class="truncate">{{ title }}</span>
        <span class="shrink-0 font-normal text-muted tabular-nums" aria-hidden="true">{{ formatNumber(total) }}</span>
        <span class="sr-only">{{ t('results.count', { n: formatNumber(total) }, total) }}</span>
      </h1>

      <UInput
        ref="search"
        v-model="filters.q"
        icon="i-octicon-search-16"
        :placeholder="t('filters.search')"
        @paste="pasteCompare"
        class="order-last w-full lg:@min-[36rem]:order-none lg:@min-[36rem]:w-56 lg:@min-[47rem]:w-72"
        :ui="{ trailing: 'pe-1.5' }"
      >
        <template #trailing>
          <!-- The popover gives focus back to its button as it closes. Picking an example leaves it in the search instead. -->
          <UPopover :content="{ align: 'end', onCloseAutoFocus: (event: Event) => event.preventDefault() }">
            <UTooltip :text="t('filters.syntax.button')">
              <UButton
                icon="i-octicon-question-16"
                color="neutral"
                variant="link"
                size="sm"
                :aria-label="t('filters.syntax.button')"
                :ui="{ leadingIcon: 'text-dimmed' }"
              />
            </UTooltip>
            <template #content="{ close }">
              <div class="w-80 max-w-[calc(100vw-2rem)] p-1">
                <p class="px-2 pt-2 pb-1 text-sm font-medium text-highlighted">{{ t('filters.syntax.title') }}</p>
                <ul>
                  <li v-for="[key, example] in SYNTAX" :key="key">
                    <button
                      type="button"
                      class="flex w-full flex-col items-start gap-0.5 rounded-md px-2 py-2 text-start focus-ring-inset transition-colors hover:bg-elevated focus-visible:bg-elevated"
                      @click="(close(), addToSearch(example))"
                    >
                      <code class="font-mono text-xs text-highlighted" dir="ltr">{{ example }}</code>
                      <span class="text-xs text-muted">{{ t(`filters.syntax.${key}`) }}</span>
                    </button>
                  </li>
                </ul>
              </div>
            </template>
          </UPopover>
          <UTooltip v-if="filters.q" :text="t('filters.clearSearch')">
            <UButton
              icon="i-octicon-x-16"
              color="neutral"
              variant="link"
              size="sm"
              :aria-label="t('filters.clearSearch')"
              @click="filters.q = ''"
            />
          </UTooltip>
          <UKbd v-else value="/" class="pointer-coarse:hidden" />
        </template>
      </UInput>

      <div class="flex items-center gap-1">
        <template v-if="!activeView">
          <UButton
            v-if="lastView"
            color="neutral"
            variant="ghost"
            class="enter hidden sm:inline-flex lg:@max-[47rem]:hidden"
            :label="t('views.update', { name: viewName(lastView) })"
            @click="updateView(lastView)"
          />
          <UButton
            color="neutral"
            icon="i-octicon-bookmark-16"
            class="enter"
            :label="t('views.save')"
            :ui="{ label: 'hidden sm:block', leadingIcon: 'sm:hidden' }"
            @click="askToSave"
          />
        </template>
        <UDropdownMenu :items="sortItems" :content="{ align: 'end' }">
          <UButton
            color="neutral"
            variant="ghost"
            icon="i-octicon-sort-desc-16"
            :label="t(`filters.sorts.${filters.sort}`)"
            :aria-label="t('filters.sort')"
            :ui="{ base: 'text-toned', label: 'hidden sm:block lg:@max-[47rem]:hidden', leadingIcon: 'text-muted' }"
          />
        </UDropdownMenu>
      </div>
    </div>

    <div
      class="flex [scrollbar-width:none] items-center gap-2 overflow-x-auto overscroll-x-contain px-4 py-3 *:shrink-0 sm:flex-wrap sm:overflow-visible sm:px-6 short:flex-nowrap short:overflow-x-auto"
      @wheel="keepSideways"
    >
      <ChoiceGroup
        v-for="group in toggles"
        :key="group.facet"
        :label="t(`filters.${group.facet}.title`)"
        :choices="group.choices"
        :picked="(value) => selected(group.facet).includes(value)"
        @pick="(value) => toggle(group.facet, value)"
      />

      <FacetMenu
        v-for="[facet, list] in menus"
        :key="facet"
        :title="t(`filters.${facet}.title`)"
        :options="list"
        :picked="selected(facet)"
        :single="singlePick(facet)"
        @toggle="(value) => toggle(facet, value)"
      />

      <UButton
        v-for="stack in stacks"
        :key="stack.value"
        v-bind="pressed(true)"
        trailing-icon="i-octicon-x-16"
        class="enter"
        :aria-label="t('filters.stack.unpick', { name: stack.label })"
        :ui="{ trailingIcon: 'opacity-70' }"
        @click="toggle('stack', stack.value)"
      >
        <span>{{ t('filters.stack.title') }}</span>
        <span class="opacity-50">·</span>
        <bdi dir="ltr" class="font-mono text-xs">{{ stack.label }}</bdi>
      </UButton>

      <UButton
        v-if="!isDefault"
        color="neutral"
        variant="link"
        class="enter"
        :label="t('filters.clear')"
        @click="resetFilters"
      />

      <span v-if="historyShown !== null" class="text-xs text-muted sm:ms-auto">{{
        t('results.historyLoading', { percent: historyShown })
      }}</span>
    </div>
  </div>
</template>
