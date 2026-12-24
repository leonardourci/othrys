import { log } from '#core/diagnostics.ts'
import { fileChecksum, findProcess, followProcess, startProcess, stopProcess } from './process.ts'

type Address = { url: string }

export interface ProgramDescription {
  // Names its folder in the home and its log lines.
  name: string
  apiVersion: number
  // The request that stays open while Othrys is there and carries the program's events.
  eventsPath: string
  observe({ line }: { line: string }): void
  // The installed program, when there is one.
  installed(): Promise<string | undefined>
  // Asked before a running program is replaced; what it returns runs on the one that takes over.
  handOver?({ url }: Address): Promise<(({ url }: Address) => Promise<unknown>) | undefined>
}

// A program Othrys starts as a process of its own, which outlives a restart of Othrys.
export function connectProgram({
  name,
  apiVersion,
  eventsPath,
  observe,
  installed,
  handOver,
}: ProgramDescription) {
  const closing = new AbortController()
  let connection: Promise<string> | undefined
  // The connection's address once the program answered it.
  let serving: string | undefined
  let reconnection: Promise<void> | undefined

  const follow = async ({ url }: Address) => ({
    url,
    ...await followProcess({
      url: `${url}${eventsPath}`,
      observe,
      signal: closing.signal,
    }),
  })

  const failed = ({ error }: { error: unknown }) => log({
    operation: `${name}.process.reconnect`,
    level: 'warn',
    error,
  })

  const connected = ({
    action,
    since,
    pid,
  }: {
    action: 'started' | 'found' | 'replaced'
    since: number
    pid: number
  }) => log({
    operation: `${name}.process.connect`,
    action,
    pid,
    ms: performance.now() - since,
  })

  const connect = async () => {
    const since = performance.now()
    const binary = await installed()
    const checksum = binary ? await fileChecksum({ path: binary }) : undefined
    const running = await findProcess({ name })
    const fits = checksum === undefined
      ? running?.apiVersion === apiVersion
      : running?.checksum === checksum

    if (running && fits) {
      try {
        const found = await follow(running)
        connected({
          action: 'found',
          since,
          pid: running.pid,
        })

        return found
      } catch (error) {
        failed({ error })
      }
    }

    if (!binary || !checksum) {
      throw new Error(`The ${name} program is not installed`)
    }

    const takeOver = running ? await handOver?.(running) : undefined
    await stopProcess({ name })
    const started = await startProcess({
      name,
      apiVersion,
      binary,
      checksum,
      signal: closing.signal,
    })
    const followed = await follow(started)
    connected({
      action: running ? 'replaced' : 'started',
      since,
      pid: started.pid,
    })
    await takeOver?.(followed)

    return followed
  }

  const url = (): Promise<string> => {
    if (closing.signal.aborted) {
      throw new Error('Othrys is stopping')
    }

    if (connection) {
      return connection
    }

    const connecting = connect()
    const current = connecting.then(({ url }) => url)
    connection = current

    const keep = async () => {
      try {
        const {
          url,
          ended,
        } = await connecting

        if (connection === current) {
          serving = url
        }

        await ended

        if (connection === current && !closing.signal.aborted) {
          log({
            operation: `${name}.process.end`,
            level: 'warn',
          })
        }
      } catch {
        // The request that asked for this connection reports why it failed.
      }

      if (connection === current) {
        connection = undefined
        serving = undefined
      }
    }

    void keep()

    return current
  }

  return {
    url,
    isServing: () => serving !== undefined,
    // Connects to the program an earlier run of Othrys left running. Starts none when there is none.
    reconnect() {
      reconnection ??= (async () => {
        try {
          if (await findProcess({ name })) {
            await url()
          }
        } catch (error) {
          failed({ error })
        }
      })()

      return reconnection
    },
    // The next request connects to the installed program, once `idle` says the running one can go.
    async replace({
      path,
      idle,
    }: {
      path: string
      idle(): Promise<void>
    }) {
      const running = await findProcess({ name })

      if (running && running.checksum !== await fileChecksum({ path })) {
        await idle()
        connection = undefined
        serving = undefined
      }
    },
    // A restart keeps the program running for the next run of Othrys to find.
    async close({ restarting = false }: { restarting?: boolean } = {}) {
      closing.abort()
      await connection?.catch(() => undefined)

      const running = await findProcess({ name })

      if (running && !restarting) {
        await stopProcess({ name })
      }

      if (running) {
        log({
          operation: `${name}.process.leave`,
          action: restarting ? 'kept' : 'stopped',
          pid: running.pid,
        })
      }
    },
  }
}
