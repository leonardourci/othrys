import { ownerActor } from '#app/actors.ts'
import type { TitanState } from '#app/model.ts'
import { titanWorking } from './chat-queue.ts'
import { TITAN_CARD } from './identity.ts'
import type { TitanMessage } from './model.ts'
import { titanDeliveryId } from './received.ts'

// The owner's /inscribe-compact runs an inscribe pass, then compacts Titan's session only if that pass finished.
export const INSCRIBE_COMPACT_COMMAND = '/inscribe-compact'

export const INSCRIBE_ASK = `<othrys-wake>Run the inscribe skill now: the owner sent ${INSCRIBE_COMPACT_COMMAND}, and Othrys compacts this session once the pass finishes, or not at all if it fails. Its sweep starts at the last inscribe, so it covers everything since then.</othrys-wake>`

const NO_PASS_ERROR = 'Titan ended its turn without finishing an inscribe pass, so Othrys did not compact'

export const inscribeCompactCommand = ({ text }: { text: string }) =>
  text.trim() === INSCRIBE_COMPACT_COMMAND

// A retried command asks again, since the pass its earlier attempt asked for already ended.
export function inscribeAskId({ message }: { message: Pick<TitanMessage, 'id' | 'attempt'> }) {
  const attempt = message.attempt ? `:retry:${message.attempt}` : ''

  return `inscribe:compact:${message.id}${attempt}`
}

export function heldInscribeCompact({ state }: { state: TitanState }) {
  return state.cards[TITAN_CARD]?.compaction?.inputs.find(input => !input.accepted
    && ownerActor({ actor: input.actor }) && inscribeCompactCommand({ text: input.text }))
}

// Where the pass the command asked for stands: still running, finished, or the error that stops the compaction.
export function inscribeOutcome({
  state,
  message,
}: {
  state: TitanState
  message: string
}): { state: 'running' } | { state: 'finished' } | {
  state: 'failed'
  error: string
} {
  const command = state.titanMessages?.find(item => item.id === message) ?? { id: message }
  const ask = inscribeAskId({ message: command })
  const asked = state.eventIds[titanDeliveryId({ message: { id: ask } })]

  if (asked === undefined) {
    return { state: 'running' }
  }

  const pass = state.historyMilestones?.find(item => item.kind === 'inscribe' && item.state !== 'started'
    && item.seq > asked)

  if (pass?.state === 'finished') {
    return { state: 'finished' }
  }

  if (pass) {
    return {
      state: 'failed',
      error: `Inscribe failed, so Othrys did not compact: ${pass.error ?? 'Inscribe did not complete'}`,
    }
  }

  return titanWorking({ state }) ? { state: 'running' } : {
    state: 'failed',
    error: NO_PASS_ERROR,
  }
}
