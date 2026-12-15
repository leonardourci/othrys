import { ownerActor } from '#core/actors.ts'
import { loadTitan } from '#core/store.ts'
import { log } from '#core/diagnostics.ts'
import { loopPeakSince } from '#diagnostics/loop-delay.ts'
import { TITAN_CARD } from '#titan/identity.ts'

export interface MessageHop {
  sentAt: number
  takenAt: number
  inputId: string
}

export function ownerSentAt({
  titanId,
  card,
  inputId,
}: {
  titanId: string
  card: string
  inputId: string
}) {
  if (card !== TITAN_CARD) {
    return undefined
  }

  const message = loadTitan({ titanId }).state.titanMessages?.find(item => item.id === inputId)

  if (!message || message.toOwner || !ownerActor({ actor: message.actor })) {
    return undefined
  }

  const sentAt = Date.parse(message.at)

  return Number.isNaN(sentAt) ? undefined : sentAt
}

export function logMessageHops({
  hop,
  titanId,
  key,
  card,
  turnStartedAt,
}: {
  hop: MessageHop
  titanId: string
  key: string
  card: string
  turnStartedAt?: number
}) {
  const end = turnStartedAt ?? hop.takenAt

  log({
    operation: 'message.hops',
    titanId,
    taskId: card,
    sessionId: key,
    correlationId: hop.inputId,
    sentToTakenMs: hop.takenAt - hop.sentAt,
    takenToStartMs: turnStartedAt === undefined ? undefined : turnStartedAt - hop.takenAt,
    ms: end - hop.sentAt,
    loopPeakMs: loopPeakSince({ at: hop.sentAt }),
  })
}
