import { fileURLToPath } from 'node:url'

import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vitest/config'

import { languages } from './src/lib/language-table.ts'

export default defineConfig({
  plugins: [vue(), languages()],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  test: { environment: 'jsdom', include: ['test/unit/**/*.test.ts'] },
})
