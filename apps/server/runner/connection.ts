import { connect } from 'node:net'
import { extname, join } from 'node:path'
import { localToken } from '#app/server-state.ts'
import { SOURCE_CONDITIONS } from '#app/source-conditions.ts'
import { installedVersion } from '#cli/version.ts'
import { log, writeHandedOver } from '#diagnostics/diagnostics.ts'
import { startProcess, stopProcess } from '#programs/process.ts'
import { runnerClient } from './client.ts'
import { PROTOCOL, type FromRunner, type Greeting, type LogFrame } from './frames.ts'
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
  const greeted = Promise.withResolvers<void>()
  const socket = connect({
    host: hostname,
    port: Number(port),
  })
  let welcome = false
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
        welcome = true
        greeted.resolve()
      } else {
        link.close()
      }
    },
    onClose: () => {
      greeted.reject(new Error('The runner closed the connection'))

      if (welcome) {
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
    await greeted.promise
  } finally {
    clearTimeout(timer)
  }

  return {
    open: client.open,
    close: link.close,
  }
}

// Othrys's connection to the program that holds its agents, started with the first agent it opens.
export function connectRunner() {
  const closing = new AbortController()
  let connection: ReturnType<typeof greet> | undefined

  const start = async () => {
    const since = performance.now()
    // One that an Othrys left behind when it died still holds agents nobody reads.
    await stopProcess({ name: NAME })
    const started = await startProcess({
      name: NAME,
      command: command(),
      checksum: installedVersion(),
      signal: closing.signal,
    })
    const connected = await greet({
      url: started.url,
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
      action: 'started',
      pid: started.pid,
      ms: performance.now() - since,
    })

    return connected
  }

  const connected = () => {
    connection ??= start().catch(error => {
      connection = undefined
      throw error
    })

    return connection
  }

  return {
    async open({ ...session }: Parameters<Awaited<ReturnType<typeof greet>>['open']>[0]) {
      const { open } = await connected()

      return open(session)
    },
    async close() {
      closing.abort()
      const running = await connection?.catch(() => undefined)

      if (running) {
        // The runner stops its agents first; whatever it leaves ends once the link is gone.
        await stopProcess({ name: NAME })
        running.close()
      }
    },
  }
}
