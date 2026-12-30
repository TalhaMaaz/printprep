/// <reference types="vitest/config" />
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { defineConfig, type Plugin } from 'vite'

// In-browser build: write the full list of built files into sw.js, so the first visit
// downloads everything and the app then works offline (even tools not used yet).
function precacheList(): Plugin {
  let outDir = ''
  return {
    name: 'printprep-precache',
    apply: 'build',
    configResolved(c) { outDir = c.build.outDir.startsWith('/') ? c.build.outDir : join(c.root, c.build.outDir) },
    writeBundle(_opts, bundle) {
      const files = Object.keys(bundle).filter((f) => !f.endsWith('.map')).map((f) => './' + f)
      const list = ['./', './manifest.webmanifest', './icons/icon-192.png', './icons/icon-512.png',
        './icons/apple-touch-icon.png', ...files.filter((f) => f !== './index.html')]
      const sw = join(outDir, 'sw.js')
      const src = readFileSync(sw, 'utf8')
        .replace(/const CACHE = .*\n/, `const CACHE = 'printprep-${Date.now()}'\n`)
        .replace(/const SHELL = .*\n/, `const SHELL = ${JSON.stringify(list)}\n`)
      writeFileSync(sw, src)
    },
  }
}

// Two builds of the same UI:
//   default      -> talks to the Python server (printprep serve)
//   --mode device -> runs the whole engine in the browser (no server; static hosting)
export default defineConfig(({ mode }) => {
  const local = mode === 'device'
  const backend = local ? '/src/engine/localApi.ts' : '/src/lib/httpApi.ts' // root-relative
  return {
    plugins: [react(), tailwindcss(), ...(local ? [precacheList()] : [])],
    // the in-browser build may be served from a sub-folder (e.g. GitHub Pages): relative paths
    base: local ? './' : '/',
    resolve: { alias: { '@backend': backend } },
    worker: { format: 'es' },
    optimizeDeps: { exclude: ['mupdf'] }, // ships its own wasm + top-level await
    server: {
      host: true,
      port: local ? 5174 : 5173,
      proxy: local ? undefined : { '/api': { target: 'http://127.0.0.1:8765', changeOrigin: false } },
      fs: { allow: ['..'] }, // built-in presets live in ../printprep/engine/presets
    },
    build: { target: 'es2022', chunkSizeWarningLimit: 800, outDir: local ? 'dist-local' : 'dist' },
    test: { environment: 'jsdom', include: ['src/**/*.test.{ts,tsx}'] },
  }
})
