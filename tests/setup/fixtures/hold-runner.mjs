// KEEP: Loaded into every Node process a test starts; only the runner waits, while the file <home>/hold-runner exists.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const POLL_MS = 10
const isRunner = /[/\\]runner[/\\]program\.[jt]s$/.test(process.argv[1] ?? '')

while (isRunner && existsSync(join(
  process.env.OTHRYS_HOME,
  'hold-runner',
))) {
  await delay(POLL_MS)
}
