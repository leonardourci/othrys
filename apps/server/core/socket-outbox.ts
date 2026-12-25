import type { ServerMessage } from './server-transport.ts'

export const MAX_SOCKET_BYTES = 1 << 20
const MAX_ACTIVITY_FRAME_BYTES = 64 * 1024
const DRAIN_RETRY_MS = 100

interface Frame {
  message: ServerMessage
  bytes: number
  text: string
  snapshot: boolean
}

interface ActivitySnapshot {
  cardFrames: Iterator<Frame>
  scope?: string
}

function encode({
  message,
  snapshot = false,
}: {
  message: ServerMessage
  snapshot?: boolean
}): Frame {
  const text = JSON.stringify(message)

  return {
    message,
    text,
    bytes: Buffer.byteLength(text),
    snapshot,
  }
}

function* activityFrames({
  message,
  ids,
  maxBytes,
}: {
  message: Extract<ServerMessage, { type: 'latest' }>
  ids: Set<string>
  maxBytes: number
}): Generator<Frame> {
  const frameFor = ({ cards }: { cards: string[] }) => {
    const select = <Value>({ values = {} }: { values?: Record<string, Value> }) =>
      Object.fromEntries(cards.filter(id => Object.hasOwn(
        values,
        id,
      )).map(id => [
        id,
        values[id]!,
      ]))

    return encode({
      message: {
        ...message,
        messages: select({ values: message.messages }),
        actions: select({ values: message.actions }),
        spend: select({ values: message.spend }),
        usage: select({ values: message.usage }),
      },
    })
  }

  let cards: string[] = []
  let bytes = 0

  for (const id of ids) {
    const cardBytes = frameFor({ cards: [id] }).bytes

    if (cards.length && bytes + cardBytes > maxBytes) {
      yield frameFor({ cards })
      cards = []
      bytes = 0
    }

    cards.push(id)
    bytes += cardBytes
  }

  yield frameFor({ cards })
}

export function createSocketOutbox({
  socket,
  limit = MAX_SOCKET_BYTES,
}: {
  socket: {
    bufferedAmount: number
    open(): boolean
    send({
      text,
      message,
    }: {
      text: string
      message: ServerMessage
    }): void
    disconnect(): void
  }
  limit?: number
}) {
  const frames: (Frame | ActivitySnapshot)[] = []
  let bytes = 0
  let largeFrameQueued = false
  let closed = false
  let timer: ReturnType<typeof setTimeout> | undefined

  const removeFromBudget = ({ frame }: { frame: Frame }) => {
    if (frame.bytes > limit) {
      largeFrameQueued = false
    } else {
      bytes -= frame.bytes
    }
  }

  const close = () => {
    closed = true
    clearTimeout(timer)
    timer = undefined
    frames.length = 0
    bytes = 0
    largeFrameQueued = false
  }

  const scheduleDrain = () => {
    if (!timer) {
      timer = setTimeout(
        drain,
        DRAIN_RETRY_MS,
      )
      timer.unref()
    }
  }

  const drain = () => {
    timer = undefined

    if (closed || !socket.open()) {
      close()

      return
    }

    while (frames.length && socket.bufferedAmount < limit) {
      const next = frames[0]!
      let frame: Frame

      if ('cardFrames' in next) {
        const item = next.cardFrames.next()

        if (item.done) {
          frames.shift()

          continue
        }

        frame = item.value
      } else {
        frame = next
        frames.shift()
        removeFromBudget({ frame })
      }

      socket.send({
        text: frame.text,
        message: frame.message,
      })
    }

    if (frames.length) {
      scheduleDrain()
    }
  }

  const send = ({
    message,
    snapshot = false,
  }: {
    message: ServerMessage
    snapshot?: boolean
  }): boolean => {
    if (closed || !socket.open()) {
      return false
    }

    if (message.type === 'latest' && !snapshot) {
      let previous: Frame | undefined

      for (let i = frames.length - 1; i >= 0; i -= 1) {
        const frame = frames[i]!

        if ('cardFrames' in frame || frame.snapshot
          || frame.message.type === 'home.delta' || frame.message.type === 'home.snapshot') {
          break
        }

        if (frame.message.type === 'latest' && frame.message.scope === message.scope
          && frame.message.subscription === message.subscription) {
          previous = frame

          break
        }
      }

      if (previous?.message.type === 'latest') {
        message = {
          ...previous.message,
          ...message,
          messages: {
            ...previous.message.messages,
            ...message.messages,
          },
          actions: {
            ...previous.message.actions,
            ...message.actions,
          },
          spend: {
            ...previous.message.spend,
            ...message.spend,
          },
          usage: {
            ...previous.message.usage,
            ...message.usage,
          },
        }
        frames.splice(
          frames.indexOf(previous),
          1,
        )
        removeFromBudget({ frame: previous })
      }
    }

    if (snapshot && message.type === 'latest') {
      const previous = frames.findIndex(item => 'cardFrames' in item && item.scope === message.scope)

      if (previous !== -1) {
        frames.splice(
          previous,
          1,
        )
      }

      const ids = new Set([
        ...Object.keys(message.messages),
        ...Object.keys(message.actions),
        ...Object.keys(message.spend ?? {}),
        ...Object.keys(message.usage ?? {}),
      ])

      if (ids.size > 1) {
        frames.push({
          cardFrames: activityFrames({
            message,
            ids,
            maxBytes: Math.min(
              limit,
              MAX_ACTIVITY_FRAME_BYTES,
            ),
          }),
          scope: message.scope,
        })

        if (!timer) {
          drain()
        }

        return true
      }
    }

    const frame = encode({
      message,
      snapshot,
    })

    if (snapshot && message.type === 'latest' && bytes + frame.bytes > limit) {
      frames.push({
        cardFrames: [frame].values(),
        scope: message.scope,
      })
      scheduleDrain()

      return true
    }

    if (!frames.length && socket.bufferedAmount < limit) {
      socket.send({
        text: frame.text,
        message,
      })

      return true
    }

    const largeFrame = frame.bytes > limit
    const overBudget = largeFrame ? largeFrameQueued : bytes + frame.bytes > limit

    if (overBudget) {
      close()
      socket.disconnect()

      return false
    }

    frames.push(frame)

    if (largeFrame) {
      largeFrameQueued = true
    } else {
      bytes += frame.bytes
    }

    scheduleDrain()

    return true
  }

  return {
    send,
    close,
  }
}
