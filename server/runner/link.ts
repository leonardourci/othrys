import type { Socket } from 'node:net'

// One frame is one JSON line, so a half-written line never reaches a reader.
const MAX_FRAME_BYTES = 16 * 1024 * 1024

export type Frame = { type: string } & Record<string, unknown>

export interface Link {
  send({ frame }: { frame: Frame }): boolean
  close(): void
  readonly closed: boolean
}

// Both ends of the link speak through this: lines in, frames out, one call to onClose however it ends.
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

      for (let end = pending.indexOf('\n'); end !== -1; end = pending.indexOf('\n')) {
        const line = pending.slice(
          0,
          end,
        )
        pending = pending.slice(end + 1)
        let frame: unknown

        try {
          frame = JSON.parse(line)
        } catch {
          // A line that is not JSON means the other end is not a runner; drop the link.
          finish()

          return
        }

        if (typeof frame === 'object' && frame !== null && typeof (frame as Frame).type === 'string') {
          onFrame({ frame: frame as Frame })
        }
      }

      if (pending.length > MAX_FRAME_BYTES) {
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
    send: ({ frame }) => !closed && socket.write(`${JSON.stringify(frame)}\n`),
    close: finish,
    get closed() {
      return closed
    },
  }
}
