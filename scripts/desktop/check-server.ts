import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { packedCommand, proveRunnerUsesAppProgram } from './packed-server.ts'

const START_TIMEOUT_MS = 60_000
const STOP_TIMEOUT_MS = 20_000
const HEALTH_TIMEOUT_MS = 2_000
const POLL_MS = 500
const [
  program,
  folder,
] = process.argv.slice(2)

if (!program || !folder) {
  console.error('Usage: pnpm shell:check-server <program of the app> <server folder in the app>')
  process.exit(2)
}

const server = {
  program: await realpath(program),
  folder: await realpath(folder),
  home: await mkdtemp(join(
    tmpdir(),
    'othrys-check-server-',
  )),
}
const command = packedCommand({
  server,
  args: [
    'serve',
    '--port',
    '0',
  ],
})
const running = spawn(
  server.program,
  command.args,
  {
    env: command.env,
    stdio: [
      'ignore',
      'inherit',
      'inherit',
    ],
  },
)
const ended = once(
  running,
  'exit',
)

async function health() {
  const { port } = JSON.parse(await readFile(
    join(
      server.home,
      'server.json',
    ),
    'utf8',
  )) as { port: number }
  const response = await fetch(
    `http://127.0.0.1:${port}/health`,
    { signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS) },
  )

  return response.ok
}

async function answers() {
  const deadline = Date.now() + START_TIMEOUT_MS

  while (Date.now() < deadline) {
    if (running.exitCode !== null || running.signalCode !== null) {
      throw new Error(`The packed server ended before it answered (${running.exitCode ?? running.signalCode})`)
    }

    if (await health().catch(() => false)) {
      return
    }

    await new Promise(resolve => setTimeout(
      resolve,
      POLL_MS,
    ))
  }

  throw new Error(`The packed server did not answer /health within ${START_TIMEOUT_MS / 1000} seconds`)
}

try {
  await answers()
  await proveRunnerUsesAppProgram({ server })
  console.log(`Verified the packed server in ${server.folder}`)
} finally {
  const force = setTimeout(
    () => running.kill('SIGKILL'),
    STOP_TIMEOUT_MS,
  )
  running.kill('SIGTERM')
  await ended
  clearTimeout(force)
  await rm(
    server.home,
    {
      recursive: true,
      force: true,
    },
  )
}
