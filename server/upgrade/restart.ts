import { TitanError } from '#store/errors.ts'
import { INHERITED } from '#workers/host.ts'
import { AUTH_ENV } from '#workers/dispatch.ts'
import { IDENTITY } from '#core/request-context.ts'
import { infoPath, processStart, startupRevision, type ServerInfo } from '#core/server-state.ts'
import { activeBuildDirectory, reclaimInactiveBuilds, selectActiveBuild, stagedRestart } from './pending.ts'
import { OTHRYS_ROOT } from '#store/installation.ts'
import { spawn } from 'node:child_process'
import { closeSync, existsSync, openSync, readFileSync, writeSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { interactiveServiceFile, serviceFile, startService } from '#setup/service.ts'
import { othrysHome } from '#store/storage.ts'
import { runProcess } from '#core/run-process.ts'
import { setTimeout as delay } from 'node:timers/promises'
import { Socket } from 'node:net'

export const RESTART_SIGNAL = 'SIGUSR2'

// A server Othrys starts never takes the caller's Othrys or terminal identity, nor a worker's or Titan's login,
// so its agents get the owner's environment plus what their card names.
function serverEnvironment(): NodeJS.ProcessEnv {
  const actor = process.env.OTHRYS_ACTOR ?? ''
  const agent = /^(worker:|helper:|titan$)/.test(actor) || process.env.OTHRYS_HOSTED !== undefined
    || process.env.OTHRYS_TASK !== undefined

  // Othrys's own settings, such as OTHRYS_HOME, stay; only who the caller is and its terminal go.
  const identity = ({ name }: { name: string }) => INHERITED.test(name)
    && (!name.startsWith('OTHRYS_') || (IDENTITY as readonly string[]).includes(name))

  return Object.fromEntries(Object.entries(process.env)
    .filter(([name]) => !identity({ name }) && !(agent && AUTH_ENV.test(name))))
}

const STOP_MS = 5000
const START_MS = 120000
const POLL_MS = 100

type Running = {
  info: ServerInfo
  start: string
}

async function running(): Promise<Running | undefined> {
  let info: ServerInfo

  try {
    info = JSON.parse(readFileSync(
      infoPath(),
      'utf8',
    ))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined
    }

    throw error
  }

  if (!Number.isSafeInteger(info.pid) || info.pid <= 0 || info.pid === process.pid) {
    throw new TitanError({
      message: 'The application process identity is not verifiable',
      code: 'SERVER_UNAVAILABLE',
    })
  }

  const start = await processStart({ pid: info.pid })

  if (!start) {
    return undefined
  }

  let claim: {
    pid?: number
    processStart?: string
  }

  try {
    claim = JSON.parse(readFileSync(
      join(
        othrysHome(),
        'server.lock',
      ),
      'utf8',
    ))
  } catch {
    throw new TitanError({
      message: 'The application process identity is not verifiable',
      code: 'SERVER_UNAVAILABLE',
    })
  }

  if (claim.pid !== info.pid || claim.processStart !== start) {
    throw new TitanError({
      message: 'The application process identity is not verifiable',
      code: 'SERVER_UNAVAILABLE',
    })
  }

  return {
    info,
    start,
  }
}

async function waitFor({
  check,
  timeout,
  progress,
}: {
  check(): boolean | Promise<boolean>
  timeout: number
  progress?(): string | undefined | Promise<string | undefined>
}) {
  let lastProgress: string | undefined
  let deadline = Date.now() + timeout

  while (Date.now() < deadline) {
    if (await check()) {
      return true
    }

    const revision = await progress?.()

    if (revision !== undefined && revision !== lastProgress) {
      deadline = Date.now() + timeout
      lastProgress = revision
    }

    await delay(POLL_MS)
  }

  return false
}

function launch({
  root,
  args,
}: {
  root: string
  args: string[]
}) {
  const log = openSync(
    join(
      othrysHome(),
      'service.log',
    ),
    'a',
    0o600,
  )

  try {
    const child = spawn(
      process.execPath,
      [
        join(
          root,
          'dist/cli/othrys.js',
        ),
        ...args,
      ],
      {
        detached: true,
        env: {
          ...serverEnvironment(),
          OTHRYS_ACTOR: 'cli',
        },
        stdio: [
          'ignore',
          log,
          log,
        ],
      },
    )
    child.on(
      'error',
      error => process.stderr.write(`Othrys start failed: ${error.message}\n`),
    )
    child.unref()
  } finally {
    closeSync(log)
  }
}

const RESTART = `const [staged, active, root] = process.argv.slice(1)
const incoming = staged ? await import(staged).catch(error => console.error(\`The upgraded restart did not load: \${String(error)}\`)) : undefined
if (incoming?.restartInstall) await incoming.restartInstall({ root })
else {
  if (incoming) console.error('The upgraded restart does not export restartInstall; using the active restart')
  await (await import(active)).restartOthrys()
}`

export function requestRestart({ root = OTHRYS_ROOT }: { root?: string } = {}) {
  const build = selectActiveBuild({ root }) ?? join(
    root,
    'dist',
  )
  const log = openSync(
    join(
      othrysHome(),
      'service.log',
    ),
    'a',
    0o600,
  )
  let child: ReturnType<typeof spawn>

  try {
    let staged: string | undefined

    try {
      staged = stagedRestart({ root })
    } catch (error) {
      writeSync(
        log,
        `The upgraded restart could not be prepared: ${String(error)}\n`,
      )
    }

    child = spawn(
      process.execPath,
      [
        '--input-type=module',
        '--eval',
        RESTART,
        staged ? pathToFileURL(staged).href : '',
        pathToFileURL(join(
          build,
          'upgrade/restart.js',
        )).href,
        root,
      ],
      {
        detached: true,
        env: {
          ...serverEnvironment(),
          OTHRYS_ACTOR: 'cli',
        },
        stdio: [
          'ignore',
          'pipe',
          log,
        ],
      },
    )
  } finally {
    closeSync(log)
  }

  child.unref()
  let output = ''

  if (child.stdout instanceof Socket) {
    child.stdout.unref()
  }

  child.stdout?.on(
    'data',
    chunk => {
      output = (output + String(chunk)).slice(-8192)
    },
  )

  return new Promise<void>((
    resolve,
    reject,
  ) => {
    child.once(
      'error',
      reject,
    )
    child.once(
      'close',
      code => {
        if (code === 0) {
          resolve()
        } else {
          reject(new Error(output.trim() || 'The restart process failed'))
        }
      },
    )
  })
}

export const restartOthrys = () => restartInstall({ root: OTHRYS_ROOT })

/** @public Called by name from RESTART when this build is the one being activated. */
export async function restartInstall({ root }: { root: string }) {
  const activeBefore = activeBuildDirectory({ root })
  const found = await running()
  const unique = found ? [found] : []
  const target = found
  const installed = existsSync(serviceFile().path)
  // A running server says whether its service started it; with none running, an installed service starts the next.
  const managed = target ? target.info.service ?? installed : installed

  for (const item of unique) {
    if (await processStart({ pid: item.info.pid }) === item.start) {
      process.kill(
        item.info.pid,
        RESTART_SIGNAL,
      )
    }
  }

  const stopped = async () => {
    for (const item of unique) {
      if (await processStart({ pid: item.info.pid }) === item.start) {
        return false
      }
    }

    return true
  }

  if (!await waitFor({
    check: stopped,
    timeout: STOP_MS,
  })) {
    for (const item of unique) {
      if (await processStart({ pid: item.info.pid }) === item.start) {
        process.kill(
          item.info.pid,
          'SIGKILL',
        )
      }
    }

    if (!await waitFor({
      check: stopped,
      timeout: STOP_MS,
    })) {
      throw new TitanError({
        message: 'The application did not stop',
        code: 'SERVER_UNAVAILABLE',
      })
    }
  }

  const ready = async () => {
    let candidate: Running | undefined

    try {
      candidate = await running()
    } catch {
      return false
    }

    const replaced = unique.some(item =>
      item.info.pid === candidate?.info.pid && item.start === candidate.start)

    if (!candidate || replaced) {
      return false
    }

    try {
      const response = await fetch(
        `http://127.0.0.1:${candidate.info.port}/health`,
        { signal: AbortSignal.timeout(1000) },
      )
      const health = await response.json() as { pid?: number }

      return response.ok && health.pid === candidate.info.pid
    } catch {
      // The new application is not ready yet.
      return false
    }
  }

  const reloaded = managed && interactiveServiceFile()

  if (reloaded) {
    const job = `gui/${process.getuid!()}/${serviceFile().label}`

    await runProcess({
      command: 'launchctl',
      args: [
        'bootout',
        job,
      ],
    })

    const unloaded = await waitFor({
      check: async () => (await runProcess({
        command: 'launchctl',
        args: [
          'print',
          job,
        ],
      })).status !== 0,
      timeout: STOP_MS,
    })

    if (!unloaded) {
      throw new TitanError({
        message: 'launchd did not unload the Othrys service',
        code: 'SERVER_UNAVAILABLE',
        help: [`Run \`launchctl print ${job}\` to inspect it`],
      })
    }
  }

  if (managed && (!target || reloaded)) {
    await startService()
  }

  if (!managed) {
    const args = [
      'serve',
      ...target?.info.serveArgs ?? [],
    ]

    if (target?.info.port !== undefined && !target.info.serveArgs?.some(arg => arg === '--port' || arg.startsWith('--port='))) {
      args.push(
        '--port',
        String(target.info.port),
      )
    }

    launch({
      root,
      args,
    })
  }

  const started = await waitFor({
    check: ready,
    timeout: START_MS,
    progress: startupRevision,
  })

  if (!started) {
    throw new TitanError({
      message: 'The application did not become ready after restart',
      code: 'SERVER_UNAVAILABLE',
      help: ['Read service.log in OTHRYS_HOME'],
    })
  }

  if (activeBuildDirectory({ root }) !== activeBefore) {
    await reclaimInactiveBuilds({ root })
  }

  return {
    server: unique.length ? 'restarting: ready' : 'starting: ready',
  }
}
