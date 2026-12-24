import type { Socket } from 'node:net'

const MAX_PENDING_LINE_LENGTH = 16 * 1024 * 1024

export type Frame = { type: string } & Record<string, unknown>

export interface Link {
  send({ frame }: { frame: Frame }): void
  close(): void
}

const parseFrame = ({ line }: { line: string }): Frame | undefined => {
  let value: unknown

  try {
    value = JSON.parse(line)
  } catch {
    return undefined
  }

  const isFrame = typeof value === 'object' && value !== null && typeof (value as Frame).type === 'string'

  return isFrame ? value as Frame : undefined
}

export function openLink({
  socket,
  onFrame,
  onClose,
}: {
  socket: Socket
  onFrame({ frame }: { frame: Frame }): void
  onClose(): void
}): Link {
  let pending = ''
  let closed = false

  const finish = () => {
    if (!closed) {
      closed = true
      socket.destroy()
      onClose()
    }
  }

  socket.setEncoding('utf8')
  socket.setNoDelay(true)
  socket.on(
    'data',
    (chunk: string) => {
      pending += chunk

      for (let end = pending.indexOf('\n'); end !== -1 && !closed; end = pending.indexOf('\n')) {
        const line = pending.slice(
          0,
          end,
        )
        pending = pending.slice(end + 1)
        const frame = parseFrame({ line })

        if (!frame) {
          finish()

          return
        }

        onFrame({ frame })
      }

      if (pending.length > MAX_PENDING_LINE_LENGTH) {
        finish()
      }
    },
  )
  socket.on(
    'error',
    finish,
  )
  socket.on(
    'close',
    finish,
  )

  return {
    send: ({ frame }) => {
      if (!closed) {
        socket.write(`${JSON.stringify(frame)}\n`)
      }
    },
    close: finish,
  }
}
