<script setup lang="ts">
// Settings' list of the reader's rules, for areas, generated files and long lines alike: each with its pattern as
// written, what it does and where, which change in place, and a row to add one by its pattern.
import UButton from '@nuxt/ui/components/Button.vue'
import UInput from '@nuxt/ui/components/Input.vue'
import USelect from '@nuxt/ui/components/Select.vue'
import UTooltip from '@nuxt/ui/components/Tooltip.vue'
import { computed, nextTick, onScopeDispose, ref, shallowRef, useTemplateRef } from 'vue'
import { useI18n } from 'vue-i18n'

import RuleMark from '@/components/RuleMark.vue'
import { doesName, filesName, whereName } from '@/components/rules'
import { patternTest } from '@/lib/patterns'
import { sameRepo } from '@/lib/refs'
import { patternOf, ruleKey } from '@/lib/rules'
import { repos } from '@/stores/data'
import { changeRule, dropRule, putRule } from '@/stores/rules'
import { settings } from '@/stores/settings'
import { RULE_KINDS, RULE_VALUES, type Does, type Rule } from '@/types'

const { t } = useI18n()

const keyOf = (does: Does) => `${does.kind}:${String(does.value)}`

// What a rule can do, grouped by its kind, each with its key in the menus: long lines first, areas, the longest list,
// last.
const doings = computed(() =>
  RULE_KINDS.toReversed().map((kind) => ({
    kind,
    items: RULE_VALUES[kind].map((value) => {
      const does = { kind, value } as Does
      return { value: keyOf(does), label: doesName(does), does }
    }),
  })),
)
const doesItems = computed(() =>
  doings.value.map((group) => [{ type: 'label' as const, label: t(`rules.kinds.${group.kind}`) }, ...group.items]),
)
const doingOf = (key: unknown) => doings.value.flatMap((group) => group.items).find((item) => item.value === key)

const EVERY = '*'
const whereItems = computed(() => {
  const names: string[] = []
  for (const name of [
    ...[...repos.value.values()].map((repo) => repo.fullName),
    ...settings.rules.map((rule) => rule.repo),
  ])
    if (name && !names.some((other) => sameRepo(other, name))) names.push(name)
  return [
    { value: EVERY, label: t('rules.everyRepo') },
    ...names.toSorted((a, b) => a.localeCompare(b)).map((repo) => ({ value: repo, label: repo })),
  ]
})
const repoOf = (where: unknown) => (where === EVERY ? null : (where as string))

// A rule added or changed to say otherwise of the same files, where another said it, takes that one's place. The list
// says so, with a way back, as a toast's Undo is out of reach behind Settings for the keyboard and screen readers.
const replaced = shallowRef<{ said: string; undo: () => void; id: string } | null>(null)
const sayReplaced = (other: Rule | null, undo: () => void, id: string) =>
  (replaced.value = other && {
    said: t('rules.replaced', { files: filesName(other.pattern), where: whereName(other.repo) }),
    undo,
    id,
  })

// After a change, the keyboard's focus goes to what's still there: a rule's row, or the pattern to type the next in.
const list = useTemplateRef<HTMLElement>('list')
const rowOf = (id: string | undefined) => list.value?.querySelector<HTMLElement>(`[data-rule="${id}"]`)
const focusTyping = () => list.value?.querySelector<HTMLElement>('form input')?.focus()

const typed = ref('')
const typedDoes = ref(keyOf({ kind: 'lines', value: 'wrap' }))
const typedWhere = ref(EVERY)
const notPattern = ref(false)

// The rule's row lights up a moment, new or there already.
const flashed = ref<string | null>(null)
let flashing = 0
onScopeDispose(() => clearTimeout(flashing))

async function add() {
  const pattern = patternOf(typed.value)
  const does = doingOf(typedDoes.value)?.does
  notPattern.value = !patternTest(pattern)
  if (notPattern.value || !does) return
  const repo = repoOf(typedWhere.value)
  const rule = { ...does, pattern, repo }
  const was = settings.rules.find((other) => ruleKey(other) === ruleKey(rule)) ?? null
  const undo = putRule(rule)
  const added = settings.rules.find((other) => ruleKey(other) === ruleKey(rule))!
  sayReplaced(was?.value === rule.value ? null : was, undo, added.id)
  typed.value = ''
  flashed.value = added.id
  clearTimeout(flashing)
  flashing = window.setTimeout(() => (flashed.value = null), 1200)
  await nextTick()
  rowOf(added.id)?.scrollIntoView({ block: 'nearest' })
  focusTyping()
}

function change(rule: Rule, to: Does | Pick<Rule, 'repo'>) {
  const done = changeRule(rule, to)
  sayReplaced(done.replaced, done.undo, rule.id)
}

async function drop(rule: Rule) {
  replaced.value = null
  const at = settings.rules.findIndex((other) => other.id === rule.id)
  dropRule(rule)
  await nextTick()
  const next = settings.rules[at] ?? settings.rules[at - 1]
  if (next) rowOf(next.id)?.querySelector<HTMLElement>('button')?.focus()
  else focusTyping()
}

async function undoReplace() {
  const id = replaced.value?.id
  replaced.value?.undo()
  replaced.value = null
  await nextTick()
  rowOf(id)?.querySelector<HTMLElement>('[role="combobox"]')?.focus()
}
</script>

<template>
  <section ref="list" class="space-y-2" :aria-label="t('rules.settings.title')">
    <h4 class="text-sm font-medium text-default">{{ t('rules.settings.title') }}</h4>
    <p class="text-sm text-muted">{{ t('rules.settings.help') }}</p>
    <ul
      v-if="settings.rules.length"
      class="divide-y divide-default overflow-hidden rounded-md ring-1 ring-default ring-inset"
    >
      <li
        v-for="rule in settings.rules"
        :key="rule.id"
        :data-rule="rule.id"
        class="space-y-1.5 py-2 ps-3 pe-1.5 transition-colors duration-300"
        :class="flashed === rule.id && 'bg-primary/10'"
      >
        <div class="flex items-center gap-2">
          <bdi class="min-w-0 flex-1 truncate font-mono text-[12px] text-highlighted rtl:text-right" dir="ltr">{{
            rule.pattern
          }}</bdi>
          <UTooltip :text="t('rules.settings.remove')">
            <UButton
              icon="i-octicon-x-16"
              color="neutral"
              variant="ghost"
              size="xs"
              class="-my-1"
              :aria-label="
                t('rules.settings.removeLabel', {
                  pattern: rule.pattern,
                  does: doesName(rule),
                  where: whereName(rule.repo),
                })
              "
              @click="drop(rule)"
            />
          </UTooltip>
        </div>
        <div class="grid grid-cols-2 gap-1.5 pe-1.5">
          <USelect
            :model-value="keyOf(rule)"
            :items="doesItems"
            size="xs"
            :aria-label="t('rules.settings.what')"
            @update:model-value="change(rule, doingOf($event)!.does)"
          >
            <template #leading>
              <RuleMark :does="rule" />
            </template>
            <template #item-leading="{ item }">
              <RuleMark v-if="'does' in item" :does="item.does" />
            </template>
          </USelect>
          <USelect
            :model-value="rule.repo ?? EVERY"
            :items="whereItems"
            size="xs"
            :aria-label="t('rules.where')"
            @update:model-value="change(rule, { repo: repoOf($event) })"
          />
        </div>
      </li>
    </ul>
    <!-- As a rule's row: its pattern first, then what it does and where. -->
    <form class="space-y-1.5 rounded-md bg-elevated/50 p-2" @submit.prevent="add">
      <div class="flex gap-1.5">
        <UInput
          v-model="typed"
          size="sm"
          class="min-w-0 flex-1"
          :ui="{ base: 'font-mono rtl:text-right' }"
          dir="ltr"
          placeholder="*.vue"
          :aria-label="t('rules.settings.patternLabel')"
          :aria-invalid="notPattern"
          :color="notPattern ? 'error' : 'primary'"
          :highlight="notPattern"
          @update:model-value="notPattern = false"
        />
        <UButton
          type="submit"
          size="sm"
          color="neutral"
          variant="outline"
          :label="t('rules.settings.add')"
          :disabled="!typed.trim()"
        />
      </div>
      <div class="grid grid-cols-2 gap-1.5">
        <USelect v-model="typedDoes" :items="doesItems" size="sm" :aria-label="t('rules.settings.what')">
          <template #leading>
            <RuleMark v-if="doingOf(typedDoes)" :does="doingOf(typedDoes)!.does" />
          </template>
          <template #item-leading="{ item }">
            <RuleMark v-if="'does' in item" :does="item.does" />
          </template>
        </USelect>
        <USelect v-model="typedWhere" :items="whereItems" size="sm" :aria-label="t('rules.where')" />
      </div>
    </form>
    <p role="status" class="text-sm text-muted">
      <template v-if="replaced"
        >{{ replaced.said }}.
        <button
          type="button"
          class="rounded-sm font-medium text-toned underline-offset-2 focus-ring hover:text-highlighted hover:underline"
          @click="undoReplace"
        >
          {{ t('rules.undo') }}
        </button></template
      >
    </p>
    <p v-if="notPattern" class="text-sm text-error">{{ t('rules.settings.bad') }}</p>
    <p v-if="!settings.rules.length" class="text-sm text-muted">{{ t('rules.settings.none') }}</p>
  </section>
</template>
