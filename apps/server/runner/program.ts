import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { configuredSessions } from '#agents/command-provider.ts'
import { claudeProvider } from '#agents/claude.ts'
import { codexProvider } from '#agents/codex.ts'
import { piProvider } from '#agents/pi.ts'
import { handOverLogs, log } from '#diagnostics/diagnostics.ts'
import { othrysHome } from '#store/paths.ts'
import { serveRunner } from './server.ts'

const MS_PER_SECOND = 1000

const { values } = parseArgs({
  options: {
    version: { type: 'string' },
    port: { type: 'string' },
    socket: { type: 'string' },
    'exit-without-clients': { type: 'string' },
    'no-log-files': { type: 'boolean' },
  },
})

const token = readFileSync(
  join(
    othrysHome(),
    'token',
  ),
  'utf8',
).trim()

let stopping: Promise<never> | undefined

const stop = ({ code }: { code: number }) => {
  stopping ??= runner.close().then(() => process.exit(code))
}

const runner = await serveRunner({
  providers: {
    agent: configuredSessions(),
    'claude-code': claudeProvider({}),
    codex: codexProvider({}),
    pi: piProvider(),
  },
  port: Number(values.port ?? 0),
  socket: values.socket,
  token,
  version: String(values.version),
  aloneMs: Number(values['exit-without-clients']) * MS_PER_SECOND,
  withoutOthrys: () => stop({ code: 0 }),
})

handOverLogs({ to: runner.log })
process.once(
  'SIGTERM',
  () => stop({ code: 0 }),
)
// KEEP: The agents of every Titan in the home run here, so one stray error is told to Othrys before they all stop.
process.once(
  'uncaughtException',
  error => {
    log({
      level: 'error',
      operation: 'runner.crash',
      error,
    })
    stop({ code: 1 })
  },
)
console.log(JSON.stringify({ url: runner.url }))
