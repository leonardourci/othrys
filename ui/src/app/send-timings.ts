import type { ThreadPage } from '#titan/transcripts-read.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import type { PendingIntent } from '#web-shared/pending-intents.ts'
import type { PendingTurn } from '#web-workers/pending-turns.ts'
import { log } from './log.ts'

// How long the owner saw each send's grey bubble and its starting or waiting badge, logged once each when it clears.

// Sends whose bubble or badge never cleared are dropped, oldest first, past this many.
const TRACKED_MAX = 50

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

  const cleared = ({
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

      if (sends.size > TRACKED_MAX) {
        sends.delete(sends.keys().next().value!)
      }
    },
    visibilityChanged() {
      if (hidden()) {
        sends.forEach(send => {
          send.hidden = true
        })
      }
    },
    // Titan's bubble clears on the server's answer; a task's stays grey until its chat shows the message.
    answered({ id }: { id: string }) {
      const send = sends.get(id)

      if (send?.grey && send.card === TITAN_CARD) {
        cleared({
          id,
          send,
        })
      }
    },
    refused({ id }: { id: string }) {
      sends.delete(id)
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
          cleared({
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

        // A badge replaced by an error never saw its turn start.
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
