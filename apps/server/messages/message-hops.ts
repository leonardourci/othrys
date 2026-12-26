import { receivedWith } from './received.ts'
import { loadTitan } from '#store/store.ts'
import { log } from '#diagnostics/diagnostics.ts'
import { loopPeakSince } from '#diagnostics/loop-delay.ts'
import { TITAN_CARD } from '#titan/identity.ts'

export interface MessageHop {
  sentAt: number
  takenAt: number
  inputId: string
  messageId: string
}

export function ownerMessageHops({
  titanId,
  inputId,
  carried,
}: {
  titanId: string
  inputId: string
  carried: readonly string[]
}): MessageHop[] {
  const takenAt = Date.now()
  const { state } = loadTitan({ titanId })
  const ids = new Set(receivedWith({
    state,
    input: inputId,
    carried,
  }))
  const hops: MessageHop[] = []

  for (const message of state.titanMessages ?? []) {
    if (!ids.has(message.id)) {
      continue
    }

    const sentAt = Date.parse(message.at)

    if (Number.isFinite(sentAt)) {
      hops.push({
        sentAt,
        takenAt,
        inputId,
        messageId: message.id,
      })
    }
  }

  return hops
}

export function logMessageHops({
  hop,
  titanId,
  key,
  turnStartedAt,
}: {
  hop: MessageHop
  titanId: string
  key: string
  turnStartedAt?: number
}) {
  const end = turnStartedAt ?? hop.takenAt

  log({
    operation: 'message.hops',
    titanId,
    taskId: TITAN_CARD,
    sessionId: key,
    correlationId: hop.inputId,
    messageId: hop.messageId,
    sentToTakenMs: hop.takenAt - hop.sentAt,
    takenToStartMs: turnStartedAt === undefined ? undefined : turnStartedAt - hop.takenAt,
    ms: end - hop.sentAt,
    loopPeakMs: loopPeakSince({ at: hop.sentAt }),
  })
}
