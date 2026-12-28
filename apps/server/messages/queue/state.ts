import { compactCommand } from '#agents/compact-command.ts'
import { ownerActor } from '#titan/actors.ts'
import { applyDecision } from '#store/decision.ts'
import type { TitanEvent, TitanState } from '#store/model.ts'
import type { Writer } from '#store/writer.ts'
import { titanConfig } from '#titan/config.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import type { TitanMessage } from '#titan/model.ts'
import { titanInputDispatched } from '#messages/received.ts'
import { titanEvent } from '#titan/titan.ts'
import type { Card } from '#tasks/model.ts'
import type { Reply } from '#workers/model.ts'
import { waitsForQuota } from '#pauses/gate.ts'
import { serverCommandText } from '#upgrade/model.ts'
import { queuedCardReplies } from './order.ts'

export interface MessageQueueState {
  order?: string[]
  held?: {
    reason: 'stopped' | 'failed'
    at: string
  }
  handed?: string[]
  now?: string[]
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
  | {
    change: 'returned'
  }

const COMMAND = /^\/[a-zA-Z][\w:-]*(?:\s|$)/

export const isCommand = ({ message }: { message: Pick<TitanMessage, 'text'> }) =>
  COMMAND.test(message.text.trimStart())

export const othrysCommand = ({ text }: { text: string }) => compactCommand({ text })
  || serverCommandText({ text })

export function nextCardBatch({ card }: { card: Card }): Reply[] | undefined {
  const queue = queuedCardReplies({ card })
  const first = queue[0]

  if (card.messageQueue?.held || !first) {
    return undefined
  }

  const command = ({ reply }: { reply: Reply }) => isCommand({ message: { text: reply.text ?? '' } })

  if (command({ reply: first })) {
    return [first]
  }

  const end = queue.findIndex((
    reply,
    index,
  ) => index > 0 && command({ reply }))

  return end < 0 ? queue : queue.slice(
    0,
    end,
  )
}

export function holdCardQueue({
  writer,
  card,
  reason,
  at,
}: {
  writer: Writer
  card: string
  reason: 'stopped' | 'failed'
  at: string
}) {
  const current = writer.state.cards[card]

  if (!current || current.messageQueue?.held || !queuedCardReplies({ card: current }).length) {
    return
  }

  applyDecision({
    writer,
    decision: titanEvent({
      state: writer.state,
      cardId: card,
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

function applyCardQueue({
  card,
  change,
  event,
}: {
  card: Card
  change: MessageQueueChange
  event: TitanEvent
}) {
  card.messageQueue ??= {}

  if (change.change === 'hold') {
    card.messageQueue.held ??= {
      reason: change.reason,
      at: event.at,
    }

    return
  }

  if (change.change === 'returned') {
    return
  }

  const reply = card.replies?.find(item => item.id === change.message)

  if (!reply?.worker) {
    return
  }

  if (change.change === 'edit') {
    reply.text = change.text
    reply.enteredText = change.enteredText
  } else if (change.change === 'now') {
    delete reply.worker.afterTurn
    reply.sentAt = event.at
    reply.sentSeq = event.seq
    delete card.messageQueue.held
  } else {
    const ids = queuedCardReplies({ card }).map(item => item.id)
      .filter(id => id !== change.message)
    const index = change.before === undefined ? -1 : ids.indexOf(change.before)
    ids.splice(
      index < 0 ? ids.length : index,
      0,
      change.message,
    )
    card.messageQueue.order = ids
  }
}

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

export function leftTitanQueue({
  state,
  message,
}: {
  state: TitanState
  message: string
}) {
  const {
    handed = [],
    now = [],
  } = state.messageQueue ?? {}

  return handed.includes(message) || now.includes(message)
}

export const waitingTitanMessages = ({ state }: { state: TitanState }) =>
  queuedTitanMessages({ state }).filter(message => !leftTitanQueue({
    state,
    message: message.id,
  }))

function titanQueueHeld({ state }: { state: TitanState }) {
  return state.messageQueue?.held
}

export function nextBatch({ state }: { state: TitanState }): TitanMessage[] | undefined {
  const queue = queuedTitanMessages({ state })
  const first = queue[0]

  const leavesRefusedToNextTry = queue.some(message => waitsForQuota({ message }))

  const handed = state.messageQueue?.handed?.length

  if (titanQueueHeld({ state }) || handed || leavesRefusedToNextTry || !first) {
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
  const { state } = writer

  if (titanQueueHeld({ state }) || !queuedTitanMessages({ state }).length) {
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

function sentFromQueue({
  state,
  message,
  event,
}: {
  state: TitanState
  message: string
  event: TitanEvent
}) {
  const sent = state.titanMessages?.find(item => item.id === message)

  if (sent) {
    sent.at = event.at
    sent.sentSeq = event.seq
    delete sent.failure
  }
}

const release = ({ state }: { state: TitanState }) => {
  if (state.messageQueue?.held) {
    delete state.messageQueue.held
  }
}

export function handOver({
  writer,
  messages,
  at,
}: {
  writer: Writer
  messages?: string[]
  at: string
}) {
  const meta = {
    at,
    actor: 'othrys',
  }

  if (!messages) {
    applyDecision({
      writer,
      decision: titanEvent({
        state: writer.state,
        cardId: TITAN_CARD,
        meta,
        change: {
          type: 'message.queue',
          data: { change: 'returned' },
        },
      }),
    })

    return
  }

  for (const message of messages) {
    applyDecision({
      writer,
      decision: titanEvent({
        state: writer.state,
        cardId: TITAN_CARD,
        meta,
        change: {
          type: 'titan.input',
          data: {
            message,
            state: 'sent',
          },
        },
      }),
    })
  }
}

export function settleMessageQueue({
  state,
  event,
}: {
  state: TitanState
  event: TitanEvent
}) {
  const card = event.cardId === TITAN_CARD ? undefined : state.cards[event.cardId]

  if (card?.messageQueue?.held && !queuedCardReplies({ card }).length) {
    delete card.messageQueue.held
  }

  const queue = state.messageQueue

  if (!queue?.held && !queue?.handed?.length && !queue?.now?.length) {
    return
  }

  const waiting = new Set(queuedTitanMessages({ state }).map(message => message.id))

  if (queue.handed?.length) {
    queue.handed = queue.handed.filter(id => waiting.has(id))
  }

  if (queue.now?.length) {
    queue.now = queue.now.filter(id => waiting.has(id))
  }

  if (queue.held && !waiting.size) {
    delete queue.held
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
    } else if (event.data.state === 'sent') {
      const message = event.data.message

      if (queuedTitanMessages({ state }).some(item => item.id === message)) {
        state.messageQueue ??= {}
        state.messageQueue.handed = [
          ...(state.messageQueue.handed ?? []).filter(id => id !== message),
          message,
        ]
        sentFromQueue({
          state,
          message,
          event,
        })
      }
    } else if (event.data.state === 'failed') {
      delete state.messageQueue?.handed
      delete state.messageQueue?.now

      if (queuedTitanMessages({ state }).length) {
        state.messageQueue ??= {}
        state.messageQueue.held ??= {
          reason: 'failed',
          at: event.at,
        }
      }
    }

    return
  }

  if (event.type === 'scope.pause') {
    if ('titan' in event.data.scope && !event.data.pause) {
      release({ state })
    }

    if ('task' in event.data.scope && !event.data.pause) {
      delete state.cards[event.data.scope.task]?.messageQueue?.held
    }

    return
  }

  if (event.type === 'card.replied') {
    const { data } = event

    if (data.state === 'queued' && data.text && data.worker && !data.worker.afterTurn && !data.worker.session
      && ownerActor({ actor: event.actor }) && !event.actor.startsWith('agent:')) {
      delete state.cards[event.cardId]?.messageQueue?.held
    }

    return
  }

  if (event.type !== 'message.queue') {
    return
  }

  if (event.cardId !== TITAN_CARD) {
    const card = state.cards[event.cardId]

    if (card) {
      applyCardQueue({
        card,
        change: event.data,
        event,
      })
    }

    return
  }

  const change = event.data
  state.messageQueue ??= {}

  if (change.change === 'hold') {
    state.messageQueue.held ??= {
      reason: change.reason,
      at: event.at,
    }
    delete state.messageQueue.handed
    delete state.messageQueue.now

    return
  }

  if (change.change === 'returned') {
    delete state.messageQueue.handed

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
    state.messageQueue.now = [
      ...(state.messageQueue.now ?? []).filter(id => id !== message.id),
      message.id,
    ]
    sentFromQueue({
      state,
      message: message.id,
      event,
    })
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
