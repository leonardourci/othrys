import { setTimeout as delay } from 'node:timers/promises'
import { log } from '#diagnostics/diagnostics.ts'
import { fileChecksum, findProcess, followProcess, startProcess, stopProcess } from './process.ts'

const RECONNECT_DELAY_MS = 1000

type Address = { url: string }

export interface ProgramDescription {
  name: string
  eventsPath: string
  observe({ line }: { line: string }): void
  installed(): Promise<string | undefined>
  handOver?({ url }: Address): Promise<(({ url }: Address) => Promise<unknown>) | undefined>
}

export function connectProgram({
  name,
  eventsPath,
  observe,
  installed,
  handOver,
}: ProgramDescription) {
  const closing = new AbortController()
  const following = new AbortController()
  let connection: Promise<string> | undefined
  let serving: string | undefined
  let connectedPid: number | undefined
  let reconnection: Promise<void> | undefined

  const follow = async ({ url }: Address) => ({
    url,
    ...await followProcess({
      url: `${url}${eventsPath}`,
      observe,
      signal: following.signal,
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
  }) => {
    connectedPid = pid
    log({
      operation: `${name}.process.connect`,
      action,
      pid,
      ms: performance.now() - since,
    })
  }

  const connect = async () => {
    const since = performance.now()
    const binary = await installed()
    const checksum = binary ? await fileChecksum({ path: binary }) : undefined
    const running = await findProcess({ name })

    const unchanged = running?.checksum === checksum || running?.pid === connectedPid

    if (running && unchanged) {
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
      command: [binary],
      checksum,
      signal: closing.signal,
    })
    const followed = await follow(started).catch(async error => {
      await stopProcess({ name })

      throw error
    })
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
        if (connection === current) {
          connection = undefined
          serving = undefined
        }

        return
      }

      if (connection === current) {
        connection = undefined
        serving = undefined
        await delay(
          RECONNECT_DELAY_MS,
          undefined,
          { ref: false },
        )
        await findAgain()
      }
    }

    void keep()

    return current
  }

  const findAgain = async () => {
    try {
      if (!closing.signal.aborted && await findProcess({ name })) {
        await url()
      }
    } catch (error) {
      failed({ error })
    }
  }

  return {
    url,
    isServing: () => serving !== undefined,
    reconnect() {
      reconnection ??= findAgain()

      return reconnection
    },
    async replace({
      path,
      idle,
    }: {
      path: string
      idle(): Promise<void>
    }) {
      await connection?.catch(() => undefined)

      const running = await findProcess({ name })

      if (running && running.checksum !== await fileChecksum({ path })) {
        await idle()
        connection = undefined
        serving = undefined
        connectedPid = undefined
      }
    },
    async close({ restarting = false }: { restarting?: boolean } = {}) {
      closing.abort()
      await connection?.catch(() => undefined)

      const running = await findProcess({ name })

      if (running && !restarting) {
        await stopProcess({ name })
      }

      following.abort()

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
