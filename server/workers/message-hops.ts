import { loadTitan } from '#core/store.ts'
import { log } from '#core/diagnostics.ts'
import { loopPeakSince } from '#diagnostics/loop-delay.ts'
import { TITAN_CARD } from '#titan/identity.ts'

export interface MessageHop {
  sentAt: number
  takenAt: number
  inputId: string
}

// When the server recorded the owner's message to Titan; other inputs and cards' replies carry no send time.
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
  const sentAt = message ? Date.parse(message.at) : Number.NaN

  return Number.isNaN(sentAt) ? undefined : sentAt
}

// One line per owner message: where its time went and how bad the event loop was meanwhile. A message that joins a
// running turn has no turn start to wait for.
export function logMessageHops({
  hop,
  titanId,
  key,
  card,
  started,
}: {
  hop: MessageHop
  titanId: string
  key: string
  card: string
  started?: number
}) {
  const end = started ?? hop.takenAt

  log({
    operation: 'message.hops',
    titanId,
    taskId: card,
    sessionId: key,
    correlationId: hop.inputId,
    sentToTakenMs: hop.takenAt - hop.sentAt,
    takenToStartMs: started === undefined ? undefined : started - hop.takenAt,
    ms: end - hop.sentAt,
    loopPeakMs: loopPeakSince({ at: hop.sentAt }),
  })
}
