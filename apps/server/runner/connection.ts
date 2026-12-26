import { connect } from 'node:net'
import { extname, join } from 'node:path'
import { localToken } from '#app/server-state.ts'
import { SOURCE_CONDITIONS } from '#app/source-conditions.ts'
import { installedVersion } from '#cli/version.ts'
import { log, writeHandedOver } from '#diagnostics/diagnostics.ts'
import { findProcess, startProcess, stopProcess } from '#programs/process.ts'
import { runnerClient } from './client.ts'
import { PROTOCOL, type FromRunner, type Greeting, type HeldSummary, type LogFrame } from './frames.ts'
import { openLink } from './link.ts'

const NAME = 'runner'
const GREETING_TIMEOUT_MS = 5000

export type RunnerConnection = ReturnType<typeof connectRunner>

const command = () => [
  process.execPath,
  ...SOURCE_CONDITIONS,
  join(
    import.meta.dirname,
    `program${extname(import.meta.filename)}`,
  ),
  '--version',
  installedVersion(),
]

type Connection = Awaited<ReturnType<typeof greet>>
type Opening = Parameters<Connection['client']['open']>[0]
type TakingOver = Parameters<Connection['client']['takeOver']>[0]

// Resolves once the runner answered; from then on its agents are reached through the client.
async function greet({
  url,
  lost,
}: {
  url: string
  lost(): void
}) {
  const {
    hostname,
    port,
  } = new URL(url)
  const greeted = Promise.withResolvers<Greeting>()
  const socket = connect({
    host: hostname,
    port: Number(port),
  })
  let connected = false
  const client = runnerClient({ send: ({ frame }) => link.send({ frame }) })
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
    const { sessions } = await greeted.promise

    return {
      client,
      sessions,
      // The agents go on, and the next Othrys takes them over.
      leave() {
        connected = false
        link.close()
      },
      close: link.close,
    }
  } finally {
    clearTimeout(timer)
  }
}

// Othrys's connection to the program that holds its agents. An Othrys that starts takes over the one it finds,
// and the first agent it opens starts one.
export function connectRunner() {
  const closing = new AbortController()
  let connection: Promise<Connection> | undefined
  // What an earlier Othrys left and nobody has taken over yet.
  let unclaimed: HeldSummary[] = []

  const greetProcess = async ({
    action,
    since,
    pid,
    url,
  }: {
    action: 'started' | 'found'
    since: number
    pid: number
    url: string
  }) => {
    const connected = await greet({
      url,
      lost: () => {
        connection = undefined

        if (!closing.signal.aborted) {
          log({
            operation: 'runner.process.end',
            level: 'warn',
          })
        }
      },
    })
    log({
      operation: 'runner.process.connect',
      action,
      pid,
      count: connected.sessions.length,
      ms: performance.now() - since,
    })

    return connected
  }

  const start = async () => {
    const since = performance.now()
    const started = await startProcess({
      name: NAME,
      command: command(),
      checksum: installedVersion(),
      signal: closing.signal,
    })

    return await greetProcess({
      ...started,
      action: 'started',
      since,
    })
  }

  const connected = () => {
    connection ??= start().catch(error => {
      connection = undefined
      throw error
    })

    return connection
  }

  return {
    // Finds the runner an earlier Othrys left. One that does not answer, or not in frames this Othrys knows, ends with its
    // agents, which then resume from their saved sessions.
    async find() {
      const since = performance.now()
      const running = await findProcess({ name: NAME })

      if (!running) {
        return
      }

      try {
        const found = await greetProcess({
          ...running,
          action: 'found',
          since,
        })
        connection = Promise.resolve(found)
        unclaimed = found.sessions
      } catch (error) {
        log({
          operation: 'runner.process.connect',
          level: 'warn',
          pid: running.pid,
          error,
        })
        await stopProcess({ name: NAME })
      }
    },
    // The session of one agent, for the one Titan or task that goes on with it.
    claim({
      provider,
      id,
    }: {
      provider: string
      id: string
    }) {
      const held = unclaimed.find(summary => summary.provider === provider && summary.id === id)
      unclaimed = unclaimed.filter(summary => summary !== held)

      return held
    },
    giveBack({ held }: { held: HeldSummary }) {
      unclaimed.push(held)
    },
    // Nobody goes on with these, so their agents stop.
    async closeUnclaimed() {
      const left = unclaimed
      unclaimed = []
      const running = await connection

      for (const { session } of left) {
        running?.client.closeSession({ session })
      }
    },
    async open({ ...opening }: Opening) {
      const { client } = await connected()

      return {
        ...await client.open(opening),
        outlivesOthrys: true as const,
      }
    },
    async takeOver({ ...taking }: TakingOver) {
      const { client } = await connected()

      return {
        ...client.takeOver(taking),
        outlivesOthrys: true as const,
      }
    },
    async close({ restarting = false }: { restarting?: boolean } = {}) {
      closing.abort()
      const running = await connection?.catch(() => undefined)

      if (restarting) {
        running?.leave()
      } else if (running) {
        // The runner stops its agents first; whatever it leaves ends once the link is gone.
        await stopProcess({ name: NAME })
        running.close()
      }
    },
    stop: () => stopProcess({ name: NAME }),
  }
}
