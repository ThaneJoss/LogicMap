import { bindings, defineConfig, defineWorker } from 'cf/config'

export default defineConfig(({ mode }) => ({
  worker: defineWorker({
    name: 'logicmap',
    entrypoint: './src/worker.ts',
    compatibilityDate: '2026-12-01',
    env: {
      ASSETS: bindings.assets(),
      LOGIN: bindings.worker({ worker: 'login' }),
      DECISIONS: bindings.worker({ worker: 'account', exportName: 'LogicMapDecisions' }),
      // cf d1 migrations apply --local needs a stable local database UUID.
      DB: bindings.d1(mode === 'development'
        ? { id: '00000000-0000-4000-8000-000000000001' }
        : { name: 'logicmap-archive' }),
      PDFS: bindings.r2({ name: 'logicmap-pdfs' }),
      UPLOAD_LIMIT: bindings.rateLimit({ namespace: '7142331', simple: { limit: 5, period: 60 } }),
    },
    assets: { runWorkerFirst: ['/api/*'] },
    domains: ['paper.thanejoss.com'],
  }),
}))
