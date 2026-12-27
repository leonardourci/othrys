import { ownerActor } from '#titan/actors.ts'
import type { TitanState } from '#store/model.ts'
import { titanConfig } from '#titan/config.ts'
import type { TitanMessage } from '#titan/model.ts'
import type { Writer } from '#store/writer.ts'
import type { Live } from '#workers/hosting/host-types.ts'
import { applyDecision } from '#store/decision.ts'
import { titanEvent } from '#titan/titan.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { accountWait } from '#accounts/quota-state.ts'
import { waitsForQuota } from '#pauses/gate.ts'

export function titanDeliveryId({
  message,
  release = false,
}: {
  message: Pick<TitanMessage, 'id' | 'attempt'>
  release?: boolean
}) {
  const attempt = message.attempt ? `:retry:${message.attempt}` : ''
  const compact = release ? ':compact' : ''

  return `${message.id}${attempt}${compact}:hosted`
}

const QUEUE_BATCH = 'queue:'

export const queueBatchId = ({
  first,
  seq,
}: {
  first: string
  seq: number
}) => `${QUEUE_BATCH}${first}:${seq}`

export function titanInputDispatched({
  state,
  message,
}: {
  state: TitanState
  message: TitanMessage
}) {
  return message.received !== undefined || Object.hasOwn(
    state.eventIds,
    titanDeliveryId({ message }),
  )
    || Object.hasOwn(
      state.eventIds,
      titanDeliveryId({
        message,
        release: true,
      }),
    )
}

export const receivedTexts = ({ messages = [] }: { messages?: TitanMessage[] }) =>
  messages.flatMap(({
    text,
    received,
  }) => received ? [
    {
      text,
      at: received,
    },
  ] : [])

export const heldByCompaction = ({ state }: { state: TitanState }) =>
  new Set(state.cards[TITAN_CARD]?.compaction?.inputs.flatMap(input => [
    input.id,
    ...input.carried ?? [],
  ]))

export const missingFromTitan = ({
  state,
  message,
}: {
  state: TitanState
  message: TitanMessage
}) => !titanInputDispatched({
  state,
  message,
}) && !waitsForQuota({ message }) && !heldByCompaction({ state }).has(message.id)

export function failTitanInput({
  writer,
  input,
  error,
  at,
}: {
  writer: Writer
  input: string
  error: string
  at: string
}) {
  const message = writer.state.titanMessages?.find(message => message.id === input)
  const account = writer.state.cards[TITAN_CARD]?.agent?.account

  if (accountWait({
    waits: writer.state.accountWaits,
    account,
    model: writer.state.cards[TITAN_CARD]?.settings?.model,
  })) {
    return
  }

  const owner = message && !message.toOwner && ownerActor({ actor: message.actor })
  const batch = !message && input.startsWith(QUEUE_BATCH)

  if (!batch && (!message || message.received || message.stopped || message.failure || !owner)) {
    return
  }

  applyDecision({
    writer,
    decision: titanEvent({
      state: writer.state,
      cardId: TITAN_CARD,
      meta: {
        actor: 'othrys',
        at,
      },
      change: {
        type: 'titan.input',
        data: {
          message: input,
          state: 'failed',
          error,
        },
      },
    }),
  })
}

export const untakenInputs = ({ entry }: { entry: Pick<Live, 'carried' | 'untaken'> }): string[] =>
  [...entry.untaken].flatMap(input => [
    input,
    ...entry.carried.get(input) ?? [],
  ])

export const untakenByTitan = ({ live }: { live: ReadonlyMap<string, Live> }) => [...live.values()]
  .filter(entry => entry.task === TITAN_CARD && !entry.refused)
  .flatMap(entry => untakenInputs({ entry }))

// The owner's messages Titan took with this input: the input itself and the ones its text lists, such as a recap's.
export function receivedWith({
  state,
  input,
  carried,
}: {
  state: TitanState
  input: string
  carried: readonly string[]
}): string[] {
  const config = titanConfig({ state })
  const taken = new Set([
    input,
    ...carried,
  ])

  return (state.titanMessages ?? []).filter(message =>
    !message.toOwner && message.titan === config.titan.id
    && ownerActor({ actor: message.actor }) && !message.received
    && taken.has(message.id))
    .map(message => message.id)
}
