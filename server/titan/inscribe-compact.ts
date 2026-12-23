import { ownerActor } from '#core/actors.ts'
import type { TitanState } from '#core/model.ts'
import { titanWorking } from './chat-queue.ts'
import { TITAN_CARD } from './identity.ts'
import type { TitanMessage } from './model.ts'
import { titanDeliveryId } from './received.ts'

export const INSCRIBE_COMPACT_COMMAND = '/inscribe-compact'

export const INSCRIBE_ASK = `<othrys-wake>Run the inscribe skill now: the owner sent ${INSCRIBE_COMPACT_COMMAND}, and Othrys compacts this session once the pass finishes, or not at all if it fails. Its sweep starts at the last inscribe, so it covers everything since then.</othrys-wake>`

const NO_PASS_ERROR = 'Titan ended its turn without finishing an inscribe pass, so Othrys did not compact'

export const inscribeCompactCommand = ({ text }: { text: string }) =>
  text.trim() === INSCRIBE_COMPACT_COMMAND

const ASK_PREFIX = 'inscribe:compact:'

export const inscribeAskInput = ({ id }: { id: string }) => id.startsWith(ASK_PREFIX)

export function inscribeAskId({ message }: { message: Pick<TitanMessage, 'id' | 'attempt'> }) {
  const attempt = message.attempt ? `:retry:${message.attempt}` : ''

  return `${ASK_PREFIX}${message.id}${attempt}`
}

export function heldInscribeCompact({ state }: { state: TitanState }) {
  return state.cards[TITAN_CARD]?.compaction?.inputs.find(input => !input.accepted
    && ownerActor({ actor: input.actor }) && inscribeCompactCommand({ text: input.text }))
}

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
  const failure = state.titanMessages?.find(item => item.id === ask)?.failure

  if (failure) {
    return {
      state: 'failed',
      error: failure,
    }
  }

  const asked = state.eventIds[titanDeliveryId({ message: { id: ask } })]

  if (asked === undefined) {
    return { state: 'running' }
  }

  const pass = state.historyMilestones?.find(item => item.kind === 'inscribe' && item.state !== 'started'
    && (item.receipts?.[0]?.seq ?? 0) > asked)

  if (pass?.state === 'finished') {
    return { state: 'finished' }
  }

  if (pass) {
    return {
      state: 'failed',
      error: `Inscribe failed, so Othrys did not compact: ${pass.error ?? 'Inscribe did not complete'}`,
    }
  }

  // Titan can take the ask in for its next turn while another turn ends, so only the end of the turn it ran in counts.
  const ran = `${ask}:received` in state.eventIds

  return titanWorking({ state }) || (ran && false) ? { state: 'running' } : {
    state: 'failed',
    error: NO_PASS_ERROR,
  }
}
