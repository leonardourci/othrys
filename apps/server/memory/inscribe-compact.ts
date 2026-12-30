import { COMPACT_COMMAND, compactCommand } from '#agents/compact-command.ts'
import { ownerActor } from '#titan/actors.ts'
import { applyDecision } from '#store/decision.ts'
import type { TitanState } from '#store/model.ts'
import type { Writer } from '#store/writer.ts'
import { titanWorking } from '#messages/chat-queue.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import type { TitanMessage } from '#titan/model.ts'
import { titanEvent } from '#titan/titan.ts'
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

// The request waits on its own, so a Stop that takes the command back leaves it in line.
export function inscribeAskWithdrawn({
  state,
  id,
}: {
  state: TitanState
  id: string
}): boolean {
  if (!id.startsWith(ASK_PREFIX)) {
    return false
  }

  const held = heldInscribeCompact({ state })
  const command = state.titanMessages?.find(message => message.id === held?.id) ?? held

  return !command || inscribeAskId({ message: command }) !== id
}

function saveRequest({
  state,
  command,
}: {
  state: TitanState
  command: Pick<TitanMessage, 'id' | 'attempt'>
}) {
  const ask = inscribeAskId({ message: command })
  const asked = state.eventIds[titanDeliveryId({ message: { id: ask } })]
  const pass = asked === undefined ? undefined : state.historyMilestones?.find(item => item.kind === 'inscribe'
    && item.state !== 'started' && (item.receipts?.[0]?.seq ?? 0) > asked)

  return {
    ask,
    asked,
    pass,
  }
}

export function askAgainAfterStop({
  writer,
  at,
}: {
  writer: Writer
  at: string
}): string | undefined {
  const { state } = writer
  const held = heldInscribeCompact({ state })
  const command = state.titanMessages?.find(message => message.id === held?.id)

  if (!command) {
    return undefined
  }

  const {
    asked,
    pass,
  } = saveRequest({
    state,
    command,
  })

  if (asked === undefined || pass) {
    return undefined
  }

  applyDecision({
    writer,
    decision: titanEvent({
      state,
      cardId: TITAN_CARD,
      meta: {
        actor: 'othrys',
        at,
      },
      change: {
        type: 'titan.input',
        data: {
          message: command.id,
          state: 'retrying',
        },
      },
    }),
  })

  return command.id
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
  const {
    ask,
    asked,
    pass,
  } = saveRequest({
    state,
    command: state.titanMessages?.find(item => item.id === message) ?? { id: message },
  })

  if (asked === undefined) {
    return { state: 'running' }
  }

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
