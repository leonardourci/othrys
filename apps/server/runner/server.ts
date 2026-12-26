import { timingSafeEqual } from 'node:crypto'
import { createServer, type AddressInfo } from 'node:net'
import type { Provider } from '#agents/provider.ts'
import type { ProviderId } from '#agents/providers.ts'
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

// The runner's door: it serves the one Othrys that knows the home's token, and nobody else.
export async function serveRunner({
  providers,
  port,
  token,
  version,
  aloneMs,
  left,
}: {
  providers: Record<ProviderId, Pick<Provider, 'open'>>
  port: number
  token: string
  version: string
  aloneMs: number
  // Othrys closed the connection, or none came within aloneMs.
  left(): void
}) {
  let othrys: Link | undefined
  const send = ({ frame }: { frame: FromRunner | Greeting | LogFrame }) => othrys?.send({ frame })
  const sessions = runnerSessions({
    providers,
    send,
  })
  const alone = setTimeout(
    left,
    aloneMs,
  )
  const server = createServer(socket => {
    const link = openLink({
      socket,
      onFrame: ({ frame }) => {
        if (link === othrys) {
          sessions.receive({ frame: frame as ToRunner })

          return
        }

        const welcome = !othrys && greets({
          frame,
          token,
        })

        if (!welcome) {
          link.close()

          return
        }

        clearTimeout(alone)
        othrys = link
        send({
          frame: {
            type: 'welcome',
            protocol: PROTOCOL,
            version,
          },
        })
      },
      onClose: () => {
        if (link === othrys) {
          left()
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
    log: ({ line }: { line: LogFrame['line'] }) => send({
      frame: {
        type: 'log',
        line,
      },
    }),
    close: sessions.closeAll,
  }
}
