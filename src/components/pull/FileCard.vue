<script setup lang="ts">
// The card a file's tag opens, beside it, for what Zimam decides about how the file reads: its area, whether it's
// generated, and its long lines. Each says why, and changes the same way: by a rule for the file, its folder or its
// type, in this repository or every one, which goes in Settings with the reader's other rules.
import UButton from '@nuxt/ui/components/Button.vue'
import UIcon from '@nuxt/ui/components/Icon.vue'
import UPopover from '@nuxt/ui/components/Popover.vue'
import UTooltip from '@nuxt/ui/components/Tooltip.vue'
import { useToast } from '@nuxt/ui/composables'
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'

import ChoiceGroup from '@/components/ChoiceGroup.vue'
import { placeName, reasonOf } from '@/components/pull/areas'
import { fileCard, onTag } from '@/components/pull/fileCard'
import RuleMark from '@/components/RuleMark.vue'
import { filesName, ruleSentence, valueName, whereName, yoursName } from '@/components/rules'
import { rulesIn, scopesOf, SCOPES, withRule, type Scope } from '@/lib/rules'
import { formatNumber } from '@/locale'
import { generatedWhy, listedFiles, subject } from '@/stores/pull'
import { dropRule, linesOf, putRule, ruleIn } from '@/stores/rules'
import { settings } from '@/stores/settings'
import { RULE_VALUES, type Does, type Rule, type RuleKind } from '@/types'

const { t } = useI18n()
const toast = useToast()

const file = computed(() => listedFiles.value.find((each) => each.path === fileCard.value?.path) ?? null)
const placed = computed(() => file.value?.place ?? null)
const repo = computed(() => subject.value?.ref.repo ?? '')
const open = computed({
  get: () => !!placed.value,
  set: (value) => {
    if (!value) fileCard.value = null
  },
})

const base = computed(() => file.value?.path.slice(file.value.path.lastIndexOf('/') + 1) ?? '')
const lines = computed(() => (file.value ? file.value.additions + file.value.deletions : 0))

interface Row {
  kind: RuleKind
  value: string
  /** What the file is, for the kind, as a rule would say it: none for a file in no area. */
  does: Does | null
  /** The reader's rule that decides it, if one does. */
  rule: Rule | null
  why: string
  /** Whether a rule can change it: a generated file's area can't, as it's in none, whatever a rule says. */
  changes: boolean
}

const rows = computed<Row[]>(() => {
  const found = file.value
  const place = placed.value
  if (!found || !place) return []
  const ruled = ruleIn(repo.value)
  const generated = ruled('generated', found.path)
  const longLines = linesOf(repo.value, found.path)
  return [
    {
      kind: 'area',
      value: found.generated ? t('rules.noArea') : placeName(place),
      does: place.area ? { kind: 'area', value: place.area } : null,
      rule: found.generated ? null : ruled('area', found.path),
      why: found.generated ? t('rules.why.generatedArea') : reasonOf(place),
      changes: !found.generated,
    },
    {
      kind: 'generated',
      value: t(found.generated ? 'rules.yes' : 'rules.no'),
      does: { kind: 'generated', value: found.generated },
      rule: generated,
      why: generated ? '' : t(`rules.why.${generatedWhy(found)}`),
      changes: true,
    },
    {
      kind: 'lines',
      value: valueName({ kind: 'lines', value: longLines.value }),
      does: { kind: 'lines', value: longLines.value },
      rule: longLines.rule,
      why: t('rules.why.longLines'),
      changes: true,
    },
  ]
})

// --- Changing one: which files, where, then what ----------------------------------------------------------------------

/** What a rule of each kind is usually for: an area goes by folder, as code is laid out. */
const USUAL: Record<RuleKind, { scope: Scope; everywhere: boolean }> = {
  area: { scope: 'folder', everywhere: false },
  generated: { scope: 'file', everywhere: false },
  lines: { scope: 'type', everywhere: true },
}

const editing = ref<RuleKind | null>(null)
const scope = ref<Scope>('file')
const everywhere = ref(false)
let from: HTMLElement | null = null
let elsewhere = false
watch(fileCard, (card) => {
  editing.value = null
  elsewhere = false
  if (card) from = card.anchor
})
// A file gone from the diff, as after a push, takes its card with it.
watch(file, (found) => found || (fileCard.value = null))

/**
 * Each choice of files, where the reader picked: the files of the diff its rule would decide for, as the reader's rules
 * would read with it put in, and the rule that would still decide for this file when it's not this one.
 */
const choices = computed(() => {
  const found = file.value
  const kind = editing.value
  if (!found || !kind) return []
  return scopesOf(found.path).map(({ scope: each, pattern }) => {
    const rule = { id: '', kind, pattern, repo: everywhere.value ? null : repo.value, value: RULE_VALUES[kind][0] }
    const decide = rulesIn(withRule(settings.rules, rule as Rule), repo.value)
    const decides = (path: string) => decide(kind, path) === rule
    // No rule gives a generated file an area.
    const here = listedFiles.value.filter((other) => !(kind === 'area' && other.generated) && decides(other.path))
    return { scope: each, pattern, here: here.length, still: decides(found.path) ? null : decide(kind, found.path) }
  })
})
const picked = computed(() => choices.value.find((each) => each.scope === scope.value) ?? null)

const options = computed(() => {
  const kind = editing.value
  const row = rows.value.find((each) => each.kind === kind)
  if (!kind || !row) return []
  return RULE_VALUES[kind].map((value) => {
    const does = { kind, value } as Does
    return { value, does, name: valueName(does), now: value === row.does?.value }
  })
})

const root = useTemplateRef<HTMLElement>('root')
async function edit(row: Row) {
  const found = file.value
  if (!found) return
  editing.value = row.kind
  // A rule that decides it already, for this file, its folder or its type, is the one to change. Else the kind's usual
  // files, the file alone for a folder at the root, which has none; or the broadest choice that would decide for it.
  const scopes = scopesOf(found.path)
  const own = row.rule && scopes.find((each) => each.pattern === row.rule?.pattern)
  const usual = scopes.some((each) => each.scope === USUAL[row.kind].scope) ? USUAL[row.kind].scope : 'file'
  everywhere.value = own ? row.rule?.repo === null : USUAL[row.kind].everywhere
  const order = own ? [own.scope] : [usual, ...SCOPES.toReversed()]
  scope.value =
    order.find((each) => choices.value.some((choice) => choice.scope === each && !choice.still)) ??
    choices.value[0].scope
  await nextTick()
  root.value?.querySelector<HTMLElement>('[data-values] button')?.focus()
}

async function back() {
  const kind = editing.value
  editing.value = null
  await nextTick()
  root.value?.querySelector<HTMLElement>(`[data-kind="${kind}"] button`)?.focus()
}

const whereChoices = computed(() => [
  { value: 'repo', label: repo.value },
  { value: 'all', label: t('rules.everyRepo') },
])

function done(title: string, description: string, undo: () => void) {
  fileCard.value = null
  toast.add({
    title,
    description,
    icon: 'i-octicon-check-16',
    actions: [{ label: t('rules.undo'), color: 'neutral', variant: 'outline', onClick: undo }],
  })
}

function pick(does: Does) {
  const pattern = picked.value?.pattern
  if (!pattern) return
  const rule = { ...does, pattern, repo: everywhere.value ? null : repo.value }
  done(ruleSentence(rule), t('rules.saved', { where: whereName(rule.repo) }), putRule(rule))
}

function remove(rule: Rule) {
  done(t('rules.removed', { files: filesName(rule.pattern) }), whereName(rule.repo), dropRule(rule))
}

// Another file's tag, or this one's again, answers its own click, or its focus: it opens its card, or closes this
// one. Anywhere else, the card closes and leaves the focus where the reader put it.
function outside(event: CustomEvent<{ originalEvent: Event }>) {
  if (onTag(event.detail.originalEvent.target)) event.preventDefault()
  else elsewhere = true
}
function closed(event: Event) {
  if (elsewhere || !from?.isConnected) return
  event.preventDefault()
  from.focus()
}
</script>

<template>
  <UPopover
    v-model:open="open"
    :reference="fileCard?.anchor"
    :content="{ side: 'bottom', align: 'end', onInteractOutside: outside, onCloseAutoFocus: closed }"
    :ui="{ content: 'w-88 max-w-[calc(100vw-2rem)]' }"
  >
    <template #content>
      <div v-if="file && placed" ref="root" class="text-[13px]">
        <div class="space-y-0.5 border-b border-default px-3 py-2.5">
          <p class="flex items-baseline gap-2">
            <span class="min-w-0 truncate font-mono font-medium text-highlighted" dir="ltr">{{ base }}</span>
            <span class="shrink-0 text-[12px] text-muted">{{
              t('areas.changedLines', { n: formatNumber(lines) }, lines)
            }}</span>
          </p>
          <p class="font-mono text-[12px] break-all text-muted" dir="ltr">{{ file.path }}</p>
        </div>

        <dl v-if="!editing" class="divide-y divide-default">
          <div v-for="row in rows" :key="row.kind" :data-kind="row.kind" class="flex gap-2 px-3 py-2.5">
            <dt class="w-22 shrink-0 leading-6 text-muted">{{ t(`rules.kinds.${row.kind}`) }}</dt>
            <dd class="min-w-0 flex-1 space-y-1">
              <div class="flex min-h-6 items-center gap-1.5 font-medium text-highlighted">
                <RuleMark v-if="row.does" :does="row.does" />
                <span class="min-w-0 flex-1 truncate">{{ row.value }}</span>
                <UButton
                  v-if="row.changes"
                  color="neutral"
                  variant="ghost"
                  size="xs"
                  icon="i-octicon-pencil-16"
                  :label="t('rules.change')"
                  :aria-label="t('rules.changeLabel', { what: t(`rules.kinds.${row.kind}`) })"
                  class="-my-1"
                  @click="edit(row)"
                />
              </div>
              <p class="flex items-start gap-1.5 text-[12px] text-muted">
                <template v-if="row.rule">
                  <UIcon name="i-octicon-person-16" class="mt-px size-3.5 shrink-0" />
                  <span class="min-w-0 flex-1 text-toned">{{ yoursName(row.rule) }}</span>
                  <button
                    type="button"
                    class="shrink-0 rounded-sm underline-offset-2 focus-ring hover:text-highlighted hover:underline"
                    @click="remove(row.rule)"
                  >
                    {{ t('rules.remove') }}
                  </button>
                </template>
                <span v-else>{{ row.why }}</span>
              </p>
            </dd>
          </div>
        </dl>

        <div v-else class="space-y-3 px-3 py-3">
          <p class="flex items-center gap-1.5">
            <UTooltip :text="t('rules.back')">
              <UButton
                color="neutral"
                variant="ghost"
                size="xs"
                icon="i-octicon-arrow-left-16"
                :aria-label="t('rules.back')"
                :ui="{ leadingIcon: 'rtl:-scale-x-100' }"
                class="-ms-1.5"
                @click="back"
              />
            </UTooltip>
            <span class="font-medium text-highlighted">{{ t(`rules.kinds.${editing}`) }}</span>
          </p>

          <div class="space-y-1.5">
            <p class="text-[12px] text-muted">{{ t('rules.which') }}</p>
            <div role="group" :aria-label="t('rules.which')" class="space-y-0.5">
              <button
                v-for="each in choices"
                :key="each.scope"
                type="button"
                :aria-pressed="scope === each.scope"
                class="flex h-7 w-full items-center gap-2 rounded-md px-2 text-start text-[12px] focus-ring transition-colors hover:bg-elevated pointer-coarse:h-10"
                :class="scope === each.scope ? 'bg-elevated text-highlighted' : 'text-toned'"
                @click="scope = each.scope"
              >
                <span
                  class="grid size-3.5 shrink-0 place-items-center rounded-full ring-1 ring-inset"
                  :class="scope === each.scope ? 'ring-primary' : 'ring-accented'"
                >
                  <span v-if="scope === each.scope" class="size-1.5 rounded-full bg-primary" />
                </span>
                <span class="min-w-0 flex-1 truncate">{{ filesName(each.pattern, 'choice') }}</span>
                <span class="shrink-0 text-muted tabular-nums">{{
                  t('rules.here', { n: formatNumber(each.here) }, each.here)
                }}</span>
              </button>
            </div>
          </div>

          <div class="space-y-1.5">
            <p class="text-[12px] text-muted">{{ t('rules.where') }}</p>
            <ChoiceGroup
              size="xs"
              :label="t('rules.where')"
              :choices="whereChoices"
              :picked="(value) => (value === 'all') === everywhere"
              @pick="everywhere = $event === 'all'"
            />
          </div>
          <p v-if="picked?.still" data-still class="flex gap-1.5 text-[12px] text-toned">
            <UIcon name="i-octicon-info-16" class="mt-px size-3.5 shrink-0 text-muted" />{{
              t('rules.still', { files: filesName(picked.still.pattern), where: whereName(picked.still.repo) })
            }}
          </p>

          <div class="space-y-1.5">
            <p class="text-[12px] text-muted">{{ t(`rules.then.${editing}`) }}</p>
            <div data-values class="grid grid-cols-2 gap-0.5">
              <button
                v-for="option in options"
                :key="option.name"
                type="button"
                class="flex h-7 items-center gap-2 rounded-md px-2 text-start text-[12px] focus-ring transition-colors hover:bg-elevated hover:text-highlighted pointer-coarse:h-10"
                :class="option.now ? 'text-highlighted' : 'text-toned'"
                @click="pick(option.does)"
              >
                <RuleMark :does="option.does" />
                <span class="min-w-0 flex-1 truncate">{{ option.name }}</span>
                <UIcon v-if="option.now" name="i-octicon-check-16" class="size-3.5 shrink-0 text-primary" />
              </button>
            </div>
          </div>
          <p class="text-[11px] text-muted">{{ t('rules.inSettings') }}</p>
        </div>
      </div>
    </template>
  </UPopover>
</template>
