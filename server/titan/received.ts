import { ownerActor } from '#core/actors.ts'
import type { TitanState } from '#core/model.ts'
import { titanConfig } from './config.ts'
import type { TitanMessage } from './model.ts'
import type { Writer } from '#core/writer.ts'
import { applyDecision } from '#core/decision.ts'
import { titanEvent } from './titan.ts'
import { TITAN_CARD } from './identity.ts'
import { accountWait } from '#workers/quota-state.ts'
import { holdMessageQueue, queueBatchInput } from '#message-queue/message-queue.service.ts'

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

export function titanInputDispatched({
  state,
  message,
}: {
  state: TitanState
  message: TitanMessage
}) {
  return Object.hasOwn(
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
  })) {
    return
  }

  if (!message && queueBatchInput({ id: input })) {
    holdMessageQueue({
      writer,
      reason: 'failed',
      at,
    })

    return
  }

  const owner = message && !message.toOwner && ownerActor({ actor: message.actor })

  if (!message || message.received || message.stopped || message.failure || !owner) {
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
  holdMessageQueue({
    writer,
    reason: 'failed',
    at,
  })
}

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
