import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

interface InhibitorRecord {
  event: 'started' | 'stopped'
  pid: number
  watched: number
  args: string[]
  cause?: string
}

export function fakeInhibitor() {
  const folder = join(
    process.env.TMPDIR!,
    'fake-inhibitor',
  )
  mkdirSync(
    folder,
    { recursive: true },
  )
  const log = join(
    folder,
    'events.log',
  )
  const command = join(
    folder,
    'caffeinate',
  )
  writeFileSync(
    command,
    `#!/usr/bin/env node
const { appendFileSync } = require('node:fs')
const args = process.argv.slice(2)
const watched = Number(args[args.indexOf('-w') + 1])
const record = (event, cause) => appendFileSync(${JSON.stringify(log)}, JSON.stringify({ event, cause, pid: process.pid, watched, args }) + '\\n')
record('started')
process.once('SIGTERM', () => { record('stopped', 'terminated'); process.exit(0) })
setInterval(() => {
  try { process.kill(watched, 0) } catch { record('stopped', 'watched process exited'); process.exit(0) }
}, 20)
`,
  )
  chmodSync(
    command,
    0o700,
  )

  return {
    options: {
      platform: 'darwin' as const,
      command,
    },
    records: (): InhibitorRecord[] => existsSync(log)
      ? readFileSync(
        log,
        'utf8',
      ).trim()
        .split('\n')
        .filter(Boolean)
        .map(line => JSON.parse(line)) : [],
  }
}
