import { bindings, defineConfig, defineWorker } from 'cf/config'

export default defineConfig({
  worker: defineWorker({
    name: 'logicmap',
    entrypoint: './src/worker.ts',
    compatibilityDate: '2026-12-01',
    env: { ASSETS: bindings.assets() },
    assets: { runWorkerFirst: ['/api/*'] },
    domains: ['paper.thanejoss.com'],
  }),
})
