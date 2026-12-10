import type { ThreadPage } from '#titan/transcripts-read.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import type { PendingIntent } from '#web-shared/pending-intents.ts'
import type { PendingTurn } from '#web-workers/pending-turns.ts'
import { log } from './log.ts'

const MAX_UNFINISHED_SENDS = 50

interface Send {
  titanId: string
  card: string
  messageId: string
  started: number
  hidden: boolean
  grey: boolean
  badge?: 'waiting' | 'starting'
}

const localHost = ({ host }: { host: string }) => host === '127.0.0.1' || host === '[::1]'
  || host === 'localhost' || host.endsWith('.localhost')

export function createSendTimings() {
  const sends = new Map<string, Send>()
  const hidden = () => document.visibilityState === 'hidden'

  const report = ({
    send,
    operation,
    status,
  }: {
    send: Send
    operation: 'page.send-ack' | 'page.send-turn'
    status?: string
  }) => log({
    operation,
    titanId: send.titanId,
    taskId: send.card === TITAN_CARD ? undefined : send.card,
    messageId: send.messageId,
    ms: performance.now() - send.started,
    connection: localHost({ host: location.hostname }) ? 'local' : 'remote',
    visibility: send.hidden || hidden() ? 'hidden' : 'visible',
    status,
  })

  const forgetDone = ({
    id,
    send,
  }: {
    id: string
    send: Send
  }) => {
    if (!send.grey && !send.badge) {
      sends.delete(id)
    }
  }

  const bubbleCleared = ({
    id,
    send,
  }: {
    id: string
    send: Send
  }) => {
    report({
      send,
      operation: 'page.send-ack',
    })
    send.grey = false
    forgetDone({
      id,
      send,
    })
  }

  return {
    start({
      id,
      titanId,
      card,
      messageId,
      badge,
    }: {
      id: string
      titanId: string
      card: string
      messageId: string
      badge?: Send['badge']
    }) {
      sends.delete(id)
      sends.set(
        id,
        {
          titanId,
          card,
          messageId,
          badge,
          grey: true,
          started: performance.now(),
          hidden: hidden(),
        },
      )

      if (sends.size > MAX_UNFINISHED_SENDS) {
        const oldest = sends.keys().next()

        if (!oldest.done) {
          sends.delete(oldest.value)
        }
      }
    },
    visibilityChanged() {
      if (hidden()) {
        sends.forEach(send => {
          send.hidden = true
        })
      }
    },
    received({ id }: { id: string }) {
      const send = sends.get(id)

      if (send?.grey && send.card === TITAN_CARD) {
        bubbleCleared({
          id,
          send,
        })
      }
    },
    refused({ id }: { id: string }) {
      sends.delete(id)
    },
    turnFailed({ id }: { id: string }) {
      const send = sends.get(id)

      if (send) {
        send.badge = undefined
        forgetDone({
          id,
          send,
        })
      }
    },
    // A closed task chat can no longer say when the message appeared; the badge stays on the card.
    chatsOpen({
      titanId,
      cards,
    }: {
      titanId: string
      cards: string[]
    }) {
      for (const [
        id,
        send,
      ] of sends) {
        const task = send.titanId === titanId && send.card !== TITAN_CARD
        const closed = task && !cards.includes(send.card)

        if (closed) {
          send.grey = false
          forgetDone({
            id,
            send,
          })
        }
      }
    },
    shown({
      titanId,
      read,
    }: {
      titanId: string
      read({ card }: { card: string }): ThreadPage | null
    }) {
      for (const [
        id,
        send,
      ] of sends) {
        if (!send.grey || send.titanId !== titanId) {
          continue
        }

        const page = read({ card: send.card })
        const entries = page?.conversation?.entries ?? page?.entries ?? []
        const arrived = entries.some(entry => [
          entry.id,
          entry.reference,
          entry.replyId,
          entry.messageId,
        ].includes(send.messageId))

        if (arrived) {
          bubbleCleared({
            id,
            send,
          })
        }
      }
    },
    turns({
      titanId,
      intents,
      pending,
    }: {
      titanId: string
      intents: PendingIntent<unknown>[]
      pending: Record<string, PendingTurn>
    }) {
      for (const [
        id,
        send,
      ] of sends) {
        if (!send.badge || send.titanId !== titanId) {
          continue
        }

        const failed = pending[send.card]?.error !== undefined
        const started = intents.some(intent => intent.id === id && intent.stage === 'confirmed')

        if (!failed && !started) {
          continue
        }

        if (started && !failed) {
          report({
            send,
            operation: 'page.send-turn',
            status: send.badge,
          })
        }

        send.badge = undefined
        forgetDone({
          id,
          send,
        })
      }
    },
  }
}

export type SendTimings = ReturnType<typeof createSendTimings>
