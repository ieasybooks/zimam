<script setup lang="ts">
// The code themes to pick from in Settings, each with a short sample in its own colors.
import UIcon from '@nuxt/ui/components/Icon.vue'
import { onMounted, shallowRef } from 'vue'
import { useI18n } from 'vue-i18n'

import { pieceLook } from '@/components/pull/looks'
import { OTHER_THEMES, tokenize, type Token } from '@/lib/highlight'
import { paint } from '@/lib/paint'
import { settings } from '@/stores/settings'
import { CODE_THEMES, type CodeTheme } from '@/types'

const { t } = useI18n()

const SAMPLE = 'const paid = orders.filter((o) => o.paid)\nreturn `${paid.length} of ${total}` // done'
const LINES = SAMPLE.split('\n')
// A text for each theme, as a text's tokens are kept in one theme at a time.
const TEXTS = Object.fromEntries(CODE_THEMES.map((theme) => [theme, { text: SAMPLE }])) as Record<
  CodeTheme,
  { text: string }
>
const samples = shallowRef<Partial<Record<CodeTheme, Token[][] | null>>>({})
const sampleIn = (theme: CodeTheme) => LINES.map((line, at) => paint(line, samples.value[theme]?.[at], null))

const nameOf = (theme: CodeTheme) => (theme === 'zimam' ? t('app.name') : OTHER_THEMES[theme].name)

onMounted(() => {
  for (const theme of CODE_THEMES)
    void tokenize(TEXTS[theme], 'typescript', theme).then(
      (tokens) => (samples.value = { ...samples.value, [theme]: tokens }),
    )
})
</script>

<template>
  <div class="space-y-2">
    <p class="text-sm text-toned" aria-hidden="true">{{ t('settings.pull.codeTheme.title') }}</p>
    <div role="group" :aria-label="t('settings.pull.codeTheme.title')" class="grid gap-2">
      <button
        v-for="theme in CODE_THEMES"
        :key="theme"
        type="button"
        class="rounded-md px-3 py-2 text-start ring-1 focus-ring transition-colors ring-inset"
        :class="
          settings.codeTheme === theme
            ? 'bg-elevated ring-2 ring-primary'
            : 'ring-default hover:bg-elevated/60 hover:ring-accented'
        "
        :aria-pressed="settings.codeTheme === theme"
        @click="settings.codeTheme = theme"
      >
        <span class="flex items-center gap-2 text-[13px]">
          <span class="font-medium text-highlighted">{{ nameOf(theme) }}</span>
          <span v-if="theme === 'zimam'" class="text-muted">{{ t('settings.pull.codeTheme.default') }}</span>
          <UIcon v-if="settings.codeTheme === theme" name="i-octicon-check-16" class="ms-auto size-4 text-primary" />
        </span>
        <span class="diff-code diff-text mt-1 block overflow-hidden whitespace-pre" dir="ltr" aria-hidden="true"
          ><template v-for="(line, at) in sampleIn(theme)" :key="at"
            ><span v-for="(piece, index) in line" :key="index" v-bind="pieceLook(piece)">{{ piece.text }}</span
            >{{ '\n' }}</template
          ></span
        >
      </button>
    </div>
  </div>
</template>
