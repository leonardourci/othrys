import { createServer, type AddressInfo } from 'node:net'
import { openLink, type Link } from './link.ts'
import { log } from '#core/diagnostics.ts'

export interface RunnerConnection {
  id: string
  version: string
  link: Link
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
}: {
  port: number
  version: string
}): Promise<RunnerHub> {
  const connected = new Map<string, RunnerConnection>()
  const openLinks = new Set<Link>()
  const server = createServer(socket => {
    let runner: RunnerConnection | undefined

    const link = openLink({
      socket,
      onFrame: ({ frame }) => {
        if (runner) {
          return
        }

        const id = frame.type === 'hello' && typeof frame.runner === 'string' ? frame.runner : undefined
        const theirs = typeof frame.version === 'string' ? frame.version : undefined

        if (id === undefined || theirs === undefined) {
          link.close()

          return
        }

        const replaced = connected.get(id)
        replaced?.link.close()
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
      },
      onClose: () => {
        openLinks.delete(link)

        if (runner && connected.get(runner.id) === runner) {
          connected.delete(runner.id)
          log({
            operation: 'runner.gone',
            name: runner.id,
          })
        }
      },
    })
    openLinks.add(link)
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
      for (const link of openLinks) {
        link.close()
      }

      await new Promise(resolve => server.close(resolve))
    },
  }
}
