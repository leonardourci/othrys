import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { promisify } from 'node:util'
import { on, once } from 'node:events'
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { connect, createServer, type Server, Socket } from 'node:net'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { localRequest } from '#connection/local-request.ts'
import { formatOf, keptFormat, lock } from './guarded-serve.ts'
import { CONTROL_SOCKET, TRIAL_TIMEOUT_MS, trialState } from './runner-trial.ts'
import { runnerProbes, type Probe } from './runner-probes.ts'
import { chooseStandIn, prepareStandIns } from './runner-stand-ins.ts'
import { trialProcesses } from './runner-processes.ts'

const POLL_MS = 25
const REQUEST_TIMEOUT_MS = 1000
const APP_STOP_GRACE_MS = 5000
const copy = process.env.OTHRYS_HOME!
const state = JSON.parse(readFileSync(
  trialState({ copy }),
  'utf8',
)) as {
  token: string
  port: number
  build: string
  source: string
}
const httpSocket = join(
  copy,
  'http.sock',
)
const proofPath = join(
  copy,
  'trial-proof.json',
)
const proof: {
  starts: {
    build: string
    health: unknown
    probes: Probe[]
  }[]
} = { starts: [] }
const bridges = new Set<Socket>()
let app: ChildProcess | undefined
let stopping = false
let front: Server | undefined
const control = createServer()
const descendants = trialProcesses()

async function compatible({ build }: { build: string }): Promise<string> {
  const cli = join(
    resolve(build),
    'cli',
    'othrys.js',
  )
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [
      cli,
      'serve',
      '--help',
    ],
    { timeout: TRIAL_TIMEOUT_MS },
  )

  if (!stdout.includes('--http-socket')) {
    throw new Error(`${build} does not support guarded runner Unix transports; select a compatible GitHub build`)
  }

  return cli
}

async function stopApp({ restart }: { restart: boolean }): Promise<void> {
  for (const socket of bridges) {
    socket.destroy()
  }

  if (!app || app.exitCode !== null || app.signalCode !== null) {
    return
  }

  await descendants.remember({ parent: app.pid! })
  const ended = once(
    app,
    'exit',
    { signal: AbortSignal.timeout(restart ? TRIAL_TIMEOUT_MS : APP_STOP_GRACE_MS) },
  )
  app.kill(restart ? 'SIGUSR2' : 'SIGTERM')

  try {
    await ended
  } catch (error) {
    if (restart || (error as NodeJS.ErrnoException).code !== 'ABORT_ERR') {
      throw error
    }

    if (app.exitCode !== null || app.signalCode !== null) {
      return
    }

    const killed = once(
      app,
      'exit',
      { signal: AbortSignal.timeout(TRIAL_TIMEOUT_MS) },
    )
    app.kill('SIGKILL')
    await killed
    throw new Error(
      'trial app did not stop gracefully; killed its verified process',
      { cause: error },
    )
  }
}

async function startApp({
  build,
  cli,
  titan,
}: {
  build: string
  cli: string
  titan: string
}): Promise<void> {
  if (stopping) {
    throw new Error('trial is stopping')
  }

  const probes = await runnerProbes({
    copy,
    source: state.source,
    port: state.port,
  })

  if (stopping) {
    throw new Error('trial is stopping')
  }

  if (JSON.parse(readFileSync(
    formatOf({ folder: copy }),
    'utf8',
  )).version === Number.MAX_SAFE_INTEGER) {
    copyFileSync(
      keptFormat({ copy }),
      formatOf({ folder: copy }),
    )
  }

  app = spawn(
    process.execPath,
    [
      cli,
      'serve',
      '--titan',
      titan,
      '--port',
      String(state.port),
      '--http-socket',
      httpSocket,
    ],
    {
      env: process.env,
      stdio: [
        'ignore',
        'inherit',
        'inherit',
      ],
      cwd: copy,
    },
  )
  app.on(
    'error',
    error => console.error(error.message),
  )
  const started = Date.now()
  let last = 'no health answer'

  while (Date.now() - started < TRIAL_TIMEOUT_MS) {
    if (app.exitCode !== null || app.signalCode !== null) {
      throw new Error(`trial server exited before ready (${app.exitCode ?? app.signalCode})`)
    }

    try {
      const response = await localRequest({
        port: state.port,
        socket: httpSocket,
        path: '/health',
        timeoutMs: REQUEST_TIMEOUT_MS,
      })
      const health = JSON.parse(response.text) as {
        pid?: number
        titans?: string[]
      }
      const info = JSON.parse(readFileSync(
        join(
          copy,
          'server.json',
        ),
        'utf8',
      )) as {
        pid?: number
        httpSocket?: string
      }

      const mounted = response.ok && health.pid === app.pid && health.titans?.includes(titan)
      const recorded = info.pid === app.pid && info.httpSocket === httpSocket

      if (mounted && recorded) {
        proof.starts.push({
          build,
          health,
          probes,
        })
        writeFileSync(
          proofPath,
          `${JSON.stringify(
            proof,
            null,
            2,
          )}\n`,
        )

        return
      }

      last = response.text
    } catch (error) {
      last = String(error)
    }

    await delay(POLL_MS)
  }

  throw new Error(`trial server did not become ready: ${last}`)
}

let shutdownWork: Promise<void> | undefined

async function shutdown(): Promise<void> {
  if (shutdownWork) {
    return await shutdownWork
  }

  stopping = true

  const cleanup = async () => {
    let appFailure: unknown

    try {
      try {
        await stopApp({ restart: false })
      } catch (error) {
        appFailure = error
      }

      await descendants.stop()
    } finally {
      if (JSON.parse(readFileSync(
        formatOf({ folder: copy }),
        'utf8',
      )).version !== Number.MAX_SAFE_INTEGER) {
        copyFileSync(
          formatOf({ folder: copy }),
          keptFormat({ copy }),
        )
      }

      lock({ copy })
    }

    if (app?.exitCode === null && app.signalCode === null) {
      throw appFailure ?? new Error('trial app is still running')
    }

    try {
      if (process.connected) {
        const accepted = on(
          process,
          'message',
          { signal: AbortSignal.timeout(TRIAL_TIMEOUT_MS) },
        )
        process.send!({ type: 'cleaned' })

        for await (const [message] of accepted) {
          if (message.type === 'cleanup-accepted') {
            break
          }
        }
      }
    } finally {
      if (control.listening) {
        control.close()
      }

      if (front?.listening) {
        front.close()
      }

      if (process.connected) {
        process.disconnect?.()
      }
    }

    if (appFailure) {
      process.exitCode = 1; throw appFailure
    }
  }

  shutdownWork = cleanup()

  try {
    await shutdownWork
  } finally {
    shutdownWork = undefined
  }
}

function bridge({ client }: { client: Socket }): void {
  if (stopping) {
    client.destroy()

    return
  }

  const backend = connect(httpSocket)
  bridges.add(client)
  bridges.add(backend)
  client.on(
    'close',
    () => {
      bridges.delete(client); backend.destroy()
    },
  )
  backend.on(
    'close',
    () => {
      bridges.delete(backend); client.destroy()
    },
  )
  client.on(
    'error',
    () => backend.destroy(),
  )
  backend.on(
    'error',
    () => client.destroy(),
  )
  client.pipe(backend).pipe(client)
}

const stopForSignal = () => {
  void shutdown().catch(error => {
    console.error(error); process.exitCode = 1
  })
}

process.on(
  'SIGTERM',
  stopForSignal,
)
process.on(
  'SIGINT',
  stopForSignal,
)
process.once(
  'disconnect',
  stopForSignal,
)

async function run(): Promise<void> {
  front = await new Promise<Server>((
    resolve,
    reject,
  ) => {
    const timeout = setTimeout(
      () => reject(new Error('trial browser listener was not transferred')),
      TRIAL_TIMEOUT_MS,
    )
    process.once(
      'message',
      (
        message: { type: string },
        handle,
      ) => {
        clearTimeout(timeout)

        if (message.type !== 'listener' || !handle) {
          reject(new Error('invalid trial listener transfer'))
        } else {
          resolve(handle as Server)
        }
      },
    )
  })
  front.on(
    'connection',
    client => bridge({ client }),
  )
  process.on(
    'message',
    (
      message: { type: string },
      handle,
    ) => {
      if (message.type === 'connection' && handle instanceof Socket) {
        bridge({ client: handle })
      }
    },
  )
  process.send!({ type: 'listener-ready' })
  mkdirSync(
    join(
      copy,
      'tmp',
    ),
    { recursive: true },
  )
  const cli = await compatible({ build: state.build })
  const {
    titan,
    polis,
  } = prepareStandIns({ copy })
  await startApp({
    build: state.build,
    cli,
    titan,
  })
  await chooseStandIn({
    copy,
    titan,
    polis,
    port: state.port,
    socket: httpSocket,
  })
  let operations = Promise.resolve()

  control.on(
    'connection',
    socket => {
      socket.setTimeout(
        TRIAL_TIMEOUT_MS,
        () => socket.destroy(),
      )
      let input = ''
      socket.on(
        'error',
        error => console.error(`trial control: ${error.message}`),
      )
      socket.on(
        'data',
        chunk => {
          input += String(chunk)

          if (!input.includes('\n')) {
            return
          }

          socket.removeAllListeners('data')
          operations = operations.then(async () => {
            try {
              const command = JSON.parse(input.split('\n')[0]!) as {
                token: string
                action: string
                build?: string
              }

              if (command.token !== state.token) {
                throw new Error('invalid trial control token')
              }

              if (stopping && command.action !== 'stop') {
                throw new Error('trial is stopping')
              }

              if (command.action === 'stop') {
                await shutdown()
              } else if (command.action === 'restart' && command.build) {
                const nextCli = await compatible({ build: command.build })
                await stopApp({ restart: true })

                try {
                  await startApp({
                    build: command.build,
                    cli: nextCli,
                    titan,
                  })
                } catch (error) {
                  process.exitCode = 1
                  await shutdown(); throw error
                }
              } else {
                throw new Error('unknown trial control action')
              }

              socket.end('{}\n')
            } catch (error) {
              socket.end(`${JSON.stringify({ error: String(error) })}\n`)
            }
          })
        },
      )
    },
  )
  control.listen(join(
    copy,
    CONTROL_SOCKET,
  ))
  await once(
    control,
    'listening',
  )
  console.log(`trial: ${JSON.stringify({
    url: `http://127.0.0.1:${state.port}`,
    titan,
    polis,
    proof: proofPath,
  })}`)
}

try {
  await run()
} catch (error) {
  console.error(String(error))
  process.exitCode = 1
  await shutdown()
}
