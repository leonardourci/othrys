import { defineConfig } from 'vitest/config'

const conditions = ['source']

export default defineConfig({
  resolve: { conditions },
  ssr: {
    resolve: {
      conditions,
      externalConditions: conditions,
    },
  },
  test: {
    pool: 'forks',
    execArgv: ['--conditions=source'],
    setupFiles: ['tests/setup/environment.ts'],
    include: ['scripts/site/pictures/*.scene.ts'],
    testTimeout: 180_000,
    hookTimeout: 60_000,
  },
})
