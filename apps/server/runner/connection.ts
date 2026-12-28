import { readdirSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { connect } from 'node:net'
import { extname, join } from 'node:path'
import type { HostedSession } from '#agents/provider.ts'
import { background } from '#app/background.ts'
import { localToken } from '#app/server-state.ts'
import { SOURCE_CONDITIONS } from '#app/source-conditions.ts'
import { installedVersion } from '#cli/version.ts'
import { log, writeHandedOver } from '#diagnostics/diagnostics.ts'
import { findProcess, startProcess, stopProcess } from '#programs/process.ts'
import { programAddress } from '#store/local-socket.ts'
import { othrysHome } from '#store/paths.ts'
import { runnerClient } from './client.ts'
import { PROTOCOL, type FromRunner, type Greeting, type HeldSummary, type LogFrame } from './frames.ts'
import { openLink } from './link.ts'

const RUNNERS = 'runner'
const GREETING_TIMEOUT_MS = 5000
// A short id keeps the socket path under the 100-byte limit for the HTTP socket's folder.
const SOCKET_ID_CHARS = 8

export type RunnerConnection = ReturnType<typeof connectRunner>

const command = ({
  version,
  socket,
}: {
  version: string
  socket?: string
}) => {
  const args = [
    process.execPath,
    ...SOURCE_CONDITIONS,
    join(
      import.meta.dirname,
      `program${extname(import.meta.filename)}`,
    ),
    '--version',
    version,
  ]

  if (socket) {
    args.push(
      '--socket',
      socket,
    )
  }

  return args
}

type Connection = Awaited<ReturnType<typeof greet>>
type Opening = Parameters<Connection['client']['open']>[0]
type TakingOver = Parameters<Connection['client']['takeOver']>[0]

async function greet({
  url,
  lost,
  released,
}: {
  url: string
  lost(): void
  released(): void
}) {
  const greeted = Promise.withResolvers<Greeting>()
  const socket = connect(programAddress({ value: url }).connection)
  let connected = false
  const client = runnerClient({
    send: ({ frame }) => link.send({ frame }),
    released,
  })
  const link = openLink({
    socket,
    onFrame: ({ frame: received }) => {
      const frame = received as FromRunner | Greeting | LogFrame

      if (frame.type === 'log') {
        writeHandedOver({ line: frame.line })
      } else if (frame.type !== 'welcome') {
        client.receive({ frame })
      } else if (frame.protocol === PROTOCOL) {
        connected = true
        greeted.resolve(frame)
      } else {
        link.close()
      }
    },
    onClose: () => {
      greeted.reject(new Error('The runner closed the connection'))

      if (connected) {
        client.lost()
        lost()
      }
    },
  })
  const timer = setTimeout(
    link.close,
    GREETING_TIMEOUT_MS,
  )
  link.send({
    frame: {
      type: 'hello',
      protocol: PROTOCOL,
      token: localToken(),
    },
  })

  try {
    return {
      greeting: await greeted.promise,
      client,
      leave() {
        connected = false
        client.leave()
        link.close()
      },
      close: link.close,
    }
  } finally {
    clearTimeout(timer)
  }
}

export interface RunnerStatus {
  pid: number
  version: string
  agents: number
}

interface Runner {
  name: string
  pid: number
  version: string
  outdated: boolean
  connection: Connection
}

const runnerName = ({ version }: { version: string }) => join(
  RUNNERS,
  version.replaceAll(
    /[^\w.+-]/g,
    '-',
  ),
)

export const recordedRunners = () => {
  try {
    return readdirSync(join(
      othrysHome(),
      RUNNERS,
    )).map(version => join(
      RUNNERS,
      version,
    ))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error
    }

    return []
  }
}

export function connectRunner({
  version = installedVersion(),
  socketDirectory,
}: {
  version?: string
  socketDirectory?: string
} = {}) {
  const closing = new AbortController()
  const runners = new Set<Runner>()
  let current: Promise<Runner> | undefined
  let unclaimed: {
    held: HeldSummary
    runner: Runner
  }[] = []

  const stopUnused = async ({ runner }: { runner: Runner }) => {
    const waiting = unclaimed.some(left => left.runner === runner)
    const unused = runner.connection.client.unused()

    if (runner.outdated && !waiting && !closing.signal.aborted && unused) {
      runners.delete(runner)
      runner.connection.leave()
      await stopProcess({ name: runner.name })
    }
  }

  const greetProcess = async ({
    action,
    since,
    name,
    pid,
    url,
  }: {
    action: 'started' | 'found'
    since: number
    name: string
    pid: number
    url: string
  }): Promise<Runner> => {
    const connection = await greet({
      url,
      lost: () => {
        runners.delete(runner)

        if (!runner.outdated) {
          current = undefined
        }

        if (!closing.signal.aborted) {
          log({
            operation: 'runner.process.end',
            level: 'warn',
            pid,
          })
        }
      },
      released: () => background({
        name: 'runner cleanup',
        run: () => stopUnused({ runner }),
      }),
    })
    const runner: Runner = {
      name,
      pid,
      version: connection.greeting.version,
      outdated: connection.greeting.version !== version,
      connection,
    }
    runners.add(runner)
    log({
      operation: 'runner.process.connect',
      action,
      name: runner.version,
      pid,
      count: connection.greeting.sessions.length,
      ms: performance.now() - since,
    })

    return runner
  }

  const start = async () => {
    const since = performance.now()
    const name = runnerName({ version })
    const started = await startProcess({
      name,
      command: command({
        version,
        socket: socketDirectory ? join(
          socketDirectory,
          `${randomUUID().slice(
            0,
            SOCKET_ID_CHARS,
          )}.sock`,
        ) : undefined,
      }),
      checksum: version,
      signal: closing.signal,
    })

    return await greetProcess({
      ...started,
      name,
      action: 'started',
      since,
    })
  }

  const connected = () => {
    if (closing.signal.aborted) {
      throw new Error('Othrys is stopping')
    }

    current ??= start().catch(error => {
      current = undefined
      throw error
    })

    return current
  }

  // KEEP: A runner that does not answer, or not in frames this Othrys knows, ends; its agents resume from their saved sessions.
  const find = async ({ name }: { name: string }) => {
    const since = performance.now()
    const running = await findProcess({ name })

    if (!running) {
      return
    }

    try {
      const runner = await greetProcess({
        ...running,
        name,
        action: 'found',
        since,
      })

      if (!runner.outdated) {
        current = Promise.resolve(runner)
      }

      unclaimed.push(...runner.connection.greeting.sessions.map(held => ({
        held,
        runner,
      })))
    } catch (error) {
      log({
        operation: 'runner.process.connect',
        level: 'warn',
        pid: running.pid,
        error,
      })
      await stopProcess({ name })
    }
  }

  const session = ({
    opened,
    runner,
  }: {
    opened: HostedSession
    runner: Runner
  }): HostedSession => ({
    ...opened,
    outlivesOthrys: true,
    outdated: runner.outdated,
  })

  return {
    async findRunning() {
      await Promise.all(recordedRunners().map(name => find({ name })))
    },
    claim({
      provider,
      id,
    }: {
      provider: string
      id: string
    }) {
      return unclaimed.find(({ held }) => held.provider === provider && held.id === id)?.held
    },
    async closeUnclaimed() {
      const left = unclaimed
      unclaimed = []

      for (const {
        held,
        runner,
      } of left) {
        runner.connection.client.closeSession({ session: held.session })
      }

      await Promise.all([...runners].map(runner => stopUnused({ runner })))
    },
    async open({
      provider,
      options,
    }: Opening) {
      const runner = await connected()

      return session({
        opened: await runner.connection.client.open({
          provider,
          options,
        }),
        runner,
      })
    },
    takeOver({ ...taking }: TakingOver): HostedSession {
      const left = unclaimed.find(({ held }) => held === taking.held)

      if (!left) {
        throw new Error('The runner no longer has this session')
      }

      unclaimed = unclaimed.filter(other => other !== left)

      return session({
        opened: left.runner.connection.client.takeOver(taking),
        runner: left.runner,
      })
    },
    status: (): RunnerStatus[] => [...runners].map(({
      pid,
      version,
      connection,
    }) => ({
      pid,
      version,
      agents: connection.client.sessions(),
    })),
    left: () => closing.signal.aborted,
    async leave() {
      closing.abort()
      await current?.catch(() => undefined)

      for (const { connection } of runners) {
        connection.leave()
      }
    },
    async close() {
      closing.abort()
      await current?.catch(() => undefined)
      // KEEP: Each runner stops its agents first; whatever it leaves ends once the link is gone.
      await Promise.all(recordedRunners().map(name => stopProcess({ name })))

      for (const { connection } of runners) {
        connection.close()
      }
    },
  }
}
