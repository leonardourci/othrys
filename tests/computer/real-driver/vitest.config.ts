import { defineConfig } from 'vitest/config'

const conditions = ['source']
const TEST_MS = 240_000

export default defineConfig({
  resolve: { conditions },
  ssr: {
    resolve: {
      conditions,
      externalConditions: conditions,
    },
  },
  test: {
    include: ['tests/computer/real-driver/*.mac.ts'],
    execArgv: ['--conditions=source'],
    // KEEP: Short, to leave room for the names of the sockets, and the folder's own name, since /tmp and the usual temporary folder are links here.
    env: {
      TMPDIR: '/private/tmp',
      OTHRYS_HOME: '/private/tmp/othrys-real-driver',
    },
    reporters: ['verbose'],
    testTimeout: TEST_MS,
    hookTimeout: TEST_MS,
  },
})
