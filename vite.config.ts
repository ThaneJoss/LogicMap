import { createRequire } from 'node:module'
import { cloudflare } from '@cloudflare/vite-plugin'
import { defineConfig } from 'vite'

const require = createRequire(import.meta.url)

export default defineConfig({
  plugins: [cloudflare()],
  // pdf2md configures CJK fonts through the same unpdf module as the worker.
  resolve: { alias: [{ find: /^unpdf$/, replacement: require.resolve('unpdf') }] },
  optimizeDeps: { include: ['unpdf', '@opendocsg/pdf2md'] },
  worker: { format: 'es' },
  build: { target: 'esnext' },
})
