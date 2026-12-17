import { connect } from 'node:net'
import { openLink, type Frame, type Link } from './link.ts'

const RECONNECT_MS = 1000

export function runRunner({
  host,
  port,
  runner,
  version,
  signal,
  onFrame,
  reconnectMs = RECONNECT_MS,
}: {
  host: string
  port: number
  runner: string
  version: string
  signal: AbortSignal
  onFrame?({
    link,
    frame,
  }: {
    link: Link
    frame: Frame
  }): void
  reconnectMs?: number
}): Promise<void> {
  return new Promise(resolve => {
    let timer: NodeJS.Timeout | undefined
    let current: Link | undefined

    const dial = () => {
      const socket = connect({
        host,
        port,
      })
      const link: Link = openLink({
        socket,
        onFrame: ({ frame }) => onFrame?.({
          link,
          frame,
        }),
        onClose: () => {
          if (current === link) {
            current = undefined
          }

          if (signal.aborted) {
            resolve()

            return
          }

          timer = setTimeout(
            dial,
            reconnectMs,
          )
        },
      })
      current = link
      socket.once(
        'connect',
        () => link.send({
          frame: {
            type: 'hello',
            runner,
            version,
          },
        }),
      )
    }

    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)

        if (current) {
          current.close()
        } else {
          resolve()
        }
      },
      { once: true },
    )
    dial()
  })
}
