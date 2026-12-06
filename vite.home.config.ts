import { fileURLToPath } from 'node:url'

import { defineConfig } from 'vite'

// The home page, zimam.codes: a static site of its own, in English at / and in Arabic at /ar/. It shares nothing with
// the app at runtime, only the fonts and the brand.
const root = fileURLToPath(new URL('./home', import.meta.url))

export default defineConfig({
  root,
  server: {
    host: '127.0.0.1',
    port: 5210,
    strictPort: true,
    allowedHosts: process.env.ZIMAM_DEV_HOST ? [process.env.ZIMAM_DEV_HOST] : [],
  },
  preview: { host: '127.0.0.1', port: 5211, strictPort: true },
  build: {
    outDir: fileURLToPath(new URL('./dist-home', import.meta.url)),
    emptyOutDir: true,
    // The list's workspace, some 600 KB of JSON, is a chunk of its own that loads after the first frame.
    chunkSizeWarningLimit: 700,
    // Every asset stays a file, so the security policy can keep `font-src 'self'` without `data:`.
    assetsInlineLimit: 0,
    rolldownOptions: {
      input: { en: `${root}/index.html`, ar: `${root}/ar/index.html`, notFound: `${root}/404.html` },
    },
  },
})
