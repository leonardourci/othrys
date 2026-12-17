import { createServer, type Server } from 'node:net'
import type { AddressInfo } from 'node:net'
import { openLink, type Frame, type Link } from './link.ts'
import { log } from '#core/diagnostics.ts'

// The hub's door for runners. The runner dials; its first frame names its version, and a version other than the hub's gets no sessions.
export interface RunnerConnection {
  id: string
  version: string
  link: Link
  // A runner on another version stays connected but gets no new starts.
  current: boolean
}

export interface RunnerHub {
  port: number
  runners(): RunnerConnection[]
  close(): Promise<void>
}

export async function listenForRunners({
  port,
  version,
  onFrame,
  onConnect,
  onGone,
}: {
  port: number
  version: string
  onFrame?({
    runner,
    frame,
  }: {
    runner: RunnerConnection
    frame: Frame
  }): void
  onConnect?({ runner }: { runner: RunnerConnection }): void
  onGone?({ runner }: { runner: RunnerConnection }): void
}): Promise<RunnerHub> {
  const connected = new Map<string, RunnerConnection>()
  const server: Server = createServer(socket => {
    let runner: RunnerConnection | undefined

    const link = openLink({
      socket,
      onFrame: ({ frame }) => {
        if (runner) {
          onFrame?.({
            runner,
            frame,
          })

          return
        }

        const id = frame.type === 'hello' && typeof frame.runner === 'string' ? frame.runner : undefined
        const theirs = typeof frame.version === 'string' ? frame.version : undefined

        if (id === undefined || theirs === undefined) {
          link.close()

          return
        }

        // A runner that dials again replaces its older, half-dead connection.
        connected.get(id)?.link.close()
        runner = {
          id,
          version: theirs,
          link,
          current: theirs === version,
        }
        connected.set(
          id,
          runner,
        )
        link.send({
          frame: {
            type: 'welcome',
            version,
            current: runner.current,
          },
        })
        log({
          operation: 'runner.connect',
          name: `${id} ${theirs}`,
        })
        onConnect?.({ runner })
      },
      onClose: () => {
        if (runner && connected.get(runner.id) === runner) {
          connected.delete(runner.id)
          log({
            operation: 'runner.gone',
            name: runner.id,
          })
          onGone?.({ runner })
        }
      },
    })
  })

  await new Promise<void>((
    resolve,
    reject,
  ) => {
    server.once(
      'error',
      reject,
    )
    server.listen(
      port,
      '127.0.0.1',
      resolve,
    )
  })

  return {
    port: (server.address() as AddressInfo).port,
    runners: () => [...connected.values()],
    close: async () => {
      for (const runner of connected.values()) {
        runner.link.close()
      }

      await new Promise(resolve => server.close(resolve))
    },
  }
}
