import { ownerActor } from '#core/actors.ts'
import { applyDecision } from '#core/decision.ts'
import type { TitanEvent, TitanState } from '#core/model.ts'
import type { Writer } from '#core/writer.ts'
import { titanConfig } from '#titan/config.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import type { TitanMessage } from '#titan/model.ts'
import { titanInputDispatched } from '#titan/received.ts'
import { titanEvent } from '#titan/titan.ts'

export interface MessageQueueState {
  order?: string[]
  held?: {
    reason: 'stopped' | 'failed'
    at: string
  }
}

export type MessageQueueChange =
  | {
    change: 'hold'
    reason: 'stopped' | 'failed'
  }
  | {
    change: 'edit'
    message: string
    text: string
    enteredText?: string
    context?: string
  }
  | {
    change: 'move'
    message: string
    before?: string
  }
  | {
    change: 'now'
    message: string
  }

const COMMAND = /^\/[a-zA-Z][\w:-]*(?:\s|$)/

export const isCommand = ({ message }: { message: TitanMessage }) =>
  COMMAND.test(message.text.trimStart())

export function queuedTitanMessages({ state }: { state: TitanState }): TitanMessage[] {
  const titan = titanConfig({ state }).titan.id
  const order = state.messageQueue?.order ?? []

  const rank = ({ message }: { message: TitanMessage }) => {
    const index = order.indexOf(message.id)

    return index < 0 ? order.length : index
  }

  return (state.titanMessages ?? [])
    .filter(message => message.queued && message.titan === titan && !message.toOwner
      && !message.received && !message.stopped && ownerActor({ actor: message.actor })
      && !(isCommand({ message }) && titanInputDispatched({
        state,
        message,
      })))
    .map((
      message,
      index,
    ) => ({
      message,
      index,
    }))
    .sort((
      a,
      b,
    ) => rank({ message: a.message }) - rank({ message: b.message }) || a.index - b.index)
    .map(({ message }) => message)
}

function titanQueueHeld({ state }: { state: TitanState }) {
  return state.messageQueue?.held
}

export function nextBatch({ state }: { state: TitanState }): TitanMessage[] | undefined {
  const queue = queuedTitanMessages({ state })
  const first = queue[0]

  if (titanQueueHeld({ state }) || !first) {
    return undefined
  }

  if (isCommand({ message: first })) {
    return [first]
  }

  const end = queue.findIndex((
    message,
    index,
  ) => index > 0 && isCommand({ message }))

  return end < 0 ? queue : queue.slice(
    0,
    end,
  )
}

export function holdMessageQueue({
  writer,
  reason,
  at,
}: {
  writer: Writer
  reason: 'stopped' | 'failed'
  at: string
}) {
  if (titanQueueHeld({ state: writer.state })) {
    return
  }

  applyDecision({
    writer,
    decision: titanEvent({
      state: writer.state,
      cardId: TITAN_CARD,
      meta: {
        at,
        actor: 'othrys',
      },
      change: {
        type: 'message.queue',
        data: {
          change: 'hold',
          reason,
        },
      },
    }),
  })
}

const release = ({ state }: { state: TitanState }) => {
  if (state.messageQueue?.held) {
    delete state.messageQueue.held
  }
}

export function applyMessageQueue({
  state,
  event,
}: {
  state: TitanState
  event: TitanEvent
}) {
  if (event.type === 'titan.message') {
    if (!event.data.queued && !event.data.toOwner && event.data.action === 'send'
      && ownerActor({ actor: event.actor }) && !event.actor.startsWith('agent:')) {
      release({ state })
    }

    return
  }

  if (event.type === 'titan.input') {
    if (event.data.state === 'retrying') {
      release({ state })
    } else if (event.data.state === 'failed') {
      state.messageQueue ??= {}
      state.messageQueue.held ??= {
        reason: 'failed',
        at: event.at,
      }
    }

    return
  }

  if (event.type === 'scope.pause') {
    if ('titan' in event.data.scope && !event.data.pause) {
      release({ state })
    }

    return
  }

  if (event.type !== 'message.queue') {
    return
  }

  const change = event.data
  state.messageQueue ??= {}

  if (change.change === 'hold') {
    state.messageQueue.held ??= {
      reason: change.reason,
      at: event.at,
    }

    return
  }

  const message = state.titanMessages?.find(item => item.id === change.message)

  if (!message) {
    return
  }

  if (change.change === 'edit') {
    message.text = change.text
    message.enteredText = change.enteredText
    message.context = change.context
  } else if (change.change === 'now') {
    delete message.queued
    release({ state })
  } else {
    const ids = queuedTitanMessages({ state }).map(item => item.id)
      .filter(id => id !== change.message)
    const at = change.before === undefined ? -1 : ids.indexOf(change.before)
    ids.splice(
      at < 0 ? ids.length : at,
      0,
      change.message,
    )
    state.messageQueue.order = ids
  }
}
