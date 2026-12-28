import { timingSafeEqual } from 'node:crypto'
import { createServer, type AddressInfo } from 'node:net'
import type { Provider } from '#agents/provider.ts'
import type { ProviderId } from '#agents/providers.ts'
import { localSocket, socketUrl } from '#store/local-socket.ts'
import { PROTOCOL, type FromRunner, type Greeting, type Hello, type LogFrame, type ToRunner } from './frames.ts'
import { openLink, type Frame, type Link } from './link.ts'
import { runnerSessions } from './sessions.ts'

function greets({
  frame,
  token,
}: {
  frame: Frame
  token: string
}): boolean {
  const {
    type,
    token: given,
  } = frame as Partial<Hello>
  const expected = Buffer.from(token)
  const received = Buffer.from(typeof given === 'string' ? given : '')

  return type === 'hello' && received.length === expected.length && timingSafeEqual(
    received,
    expected,
  )
}

export async function serveRunner({
  providers,
  port,
  socket,
  token,
  version,
  aloneMs,
  withoutOthrys,
}: {
  providers: Record<ProviderId, Pick<Provider, 'open'>>
  port: number
  socket?: string
  token: string
  version: string
  aloneMs: number
  withoutOthrys(): void
}) {
  let othrys: Link | undefined
  const send = ({ frame }: { frame: FromRunner | Greeting | LogFrame }) => othrys?.send({ frame })
  const sessions = runnerSessions({
    providers,
    send,
  })
  let alone: NodeJS.Timeout | undefined
  let stopping = false
  const links = new Set<Link>()

  const waitForOthrys = () => {
    if (stopping) {
      return
    }

    alone = setTimeout(
      withoutOthrys,
      aloneMs,
    )
  }

  waitForOthrys()
  const server = createServer(socket => {
    const link = openLink({
      socket,
      onFrame: ({ frame }) => {
        if (link === othrys) {
          sessions.receive({ frame: frame as ToRunner })

          return
        }

        if (!greets({
          frame,
          token,
        })) {
          link.close()

          return
        }

        // KEEP: Only one Othrys runs in a home, so a new one means that the last one is gone.
        const last = othrys
        othrys = link
        last?.close()
        sessions.detach()
        clearTimeout(alone)
        send({
          frame: {
            type: 'welcome',
            protocol: PROTOCOL,
            version,
            sessions: sessions.summaries(),
          },
        })
      },
      onClose: () => {
        links.delete(link)

        if (link === othrys) {
          othrys = undefined
          sessions.detach()
          waitForOthrys()
        }
      },
    })
    links.add(link)
  })
  await new Promise<void>((
    resolve,
    reject,
  ) => {
    server.once(
      'error',
      reject,
    )

    if (socket) {
      server.listen(
        localSocket({ path: socket }),
        resolve,
      )
    } else {
      server.listen(
        port,
        '127.0.0.1',
        resolve,
      )
    }
  })
  const address = server.address()
  const boundPort = typeof address === 'string' ? 0 : (address as AddressInfo).port

  return {
    port: boundPort,
    url: socket ? socketUrl({ path: socket }) : `http://127.0.0.1:${boundPort}`,
    log: ({ line }: { line: LogFrame['line'] }) => send({
      frame: {
        type: 'log',
        line,
      },
    }),
    async close() {
      stopping = true
      clearTimeout(alone)
      await sessions.closeAll()

      for (const link of links) {
        link.close()
      }

      await new Promise<void>((
        resolve,
        reject,
      ) => server.close(
        // eslint-disable-next-line othrys/object-params -- Node owns the server-close callback signature.
        error => error ? reject(error) : resolve(),
      ))
    },
  }
}
