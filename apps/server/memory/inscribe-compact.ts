import { COMPACT_COMMAND, compactCommand } from '#agents/compact-command.ts'
import { ownerActor } from '#titan/actors.ts'
import type { TitanState } from '#store/model.ts'
import { titanWorking } from '#messages/chat-queue.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import type { TitanMessage } from '#titan/model.ts'
import { titanDeliveryId } from '#messages/received.ts'
import { INSCRIBE_COMPACT_COMMAND } from './names.ts'

const INSCRIBE_ASK = `<othrys-wake>Run the inscribe skill now: the owner sent ${INSCRIBE_COMPACT_COMMAND}, and Othrys compacts this session once the pass finishes, or not at all if it fails. Its sweep starts at the last inscribe, so it covers everything since then.</othrys-wake>`

const NO_PASS_ERROR = 'Titan ended its turn without finishing an inscribe pass, so Othrys did not compact'

export const inscribeAsk = ({ text }: { text: string }) => compactCommand({ text })
  ? `<othrys-wake>Run the inscribe skill now: the owner sent ${COMPACT_COMMAND}. Othrys compacts this session after the pass, even if saving fails. Its sweep starts at the last inscribe.</othrys-wake>`
  : INSCRIBE_ASK

export const inscribeCompactCommand = ({ text }: { text: string }) =>
  text.trim() === INSCRIBE_COMPACT_COMMAND || compactCommand({ text })

const ASK_PREFIX = 'inscribe:compact:'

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
  untaken,
}: {
  state: TitanState
  message: string
  untaken: readonly string[]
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

  return titanWorking({ state }) || untaken.includes(ask) ? { state: 'running' } : {
    state: 'failed',
    error: NO_PASS_ERROR,
  }
}
