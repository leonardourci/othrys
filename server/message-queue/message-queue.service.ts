import { ownerActor } from '#core/actors.ts'
import { background } from '#core/background.ts'
import { commit, meta as commandMeta, required, type Output } from '#core/cli-support.ts'
import { applyDecision } from '#core/decision.ts'
import type { Host } from '#core/host-types.ts'
import type { TitanEvent, TitanState } from '#core/model.ts'
import { askHost, readServer } from '#core/server-state.ts'
import { loadTitan } from '#core/store.ts'
import type { Writer } from '#core/writer.ts'
import { mayRun } from '#pauses/gate.ts'
import { TitanError } from '#store/errors.ts'
import { titanWorking } from '#titan/chat-queue.ts'
import { titanConfig } from '#titan/config.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { heldInscribeCompact } from '#titan/inscribe-compact.ts'
import type { TitanMessage } from '#titan/model.ts'
import { othrysRunsTitan, titanDelivery, titanEvent } from '#titan/titan.ts'
import { titanInputDispatched } from '#titan/received.ts'
import { activeCompaction } from '#workers/compaction/state.ts'

// Messages the owner queued wait until the agent has finished everything it is doing, then go together in one turn.
export interface MessageQueueState {
  // The owner's order; messages missing from it follow in the order they were sent.
  order?: string[]
  // Nothing is released after Stop or a failed turn until the owner resumes, retries or sends something.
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
  }
  | {
    change: 'move'
    message: string
    // The message it now goes before; none puts it last.
    before?: string
  }
  | {
    change: 'now'
    message: string
  }

const COMMAND = /^\/[\w:.-]+(\s|$)/

const isCommand = ({ message }: { message: TitanMessage }) => COMMAND.test(message.text.trim())

// The owner's queued messages for this Titan, in the order they will be sent.
export function queuedTitanMessages({ state }: { state: TitanState }): TitanMessage[] {
  const titan = titanConfig({ state }).titan.id
  const order = state.messageQueue?.order ?? []

  const rank = ({ message }: { message: TitanMessage }) => {
    const index = order.indexOf(message.id)

    return index < 0 ? order.length : index
  }

  return (state.titanMessages ?? [])
    .filter(message => message.queued && message.titan === titan
      && !message.received && !message.stopped && !titanInputDispatched({
      state,
      message,
    }))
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

export function titanQueueHeld({ state }: { state: TitanState }) {
  return state.messageQueue?.held
}

// The messages that go in the next turn: a command alone, or every message up to the next command.
function nextBatch({
  state,
  skip,
}: {
  state: TitanState
  skip: ReadonlySet<string>
}): TitanMessage[] | undefined {
  const queue = queuedTitanMessages({ state })

  // A message that failed holds the queue behind it until the owner retries it.
  if (titanQueueHeld({ state }) || queue.some(message => message.failure)) {
    return undefined
  }

  const waiting = queue.filter(message => !skip.has(message.id))
  const first = waiting[0]

  if (!first || waiting.length < queue.length) {
    return undefined
  }

  if (isCommand({ message: first })) {
    return [first]
  }

  const end = waiting.findIndex((
    message,
    index,
  ) => index > 0 && isCommand({ message }))

  return end < 0 ? waiting : waiting.slice(
    0,
    end,
  )
}

// No inscribe, compaction, restart or upgrade is under way, and nothing pauses Titan.
function nothingPending({ state }: { state: TitanState }) {
  const card = state.cards[TITAN_CARD]
  const upgrading = (state.upgrades ?? []).some(operation =>
    operation.state === 'queued' || operation.state === 'running' || operation.state === 'restarting')

  const settled = !activeCompaction({ card }) && !card?.compaction?.inputs.length
    && !heldInscribeCompact({ state }) && !state.titanOperation && !upgrading

  return othrysRunsTitan({ state }) && settled && mayRun({
    state,
    account: null,
  })
}

const batchText = ({ batch }: { batch: TitanMessage[] }) =>
  batch.map(message => titanDelivery({ message })).join('\n\n')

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
  // The owner writing to Titan, retrying a message or resuming a stopped Titan lets the queue go again.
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
    delete message.enteredText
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

// Releases the queue when Titan is idle, and hands the owner's waiting messages to an Othrys wake so they go first.
export function createMessageQueue({
  host,
  busy,
}: {
  host(): Host
  // Work the host holds in memory: a turn waiting in its chain or a compaction settling.
  busy(): boolean
}) {
  // Messages handed to a turn that Titan has not taken yet; they return to the queue once Titan is idle again.
  const inFlight = new Set<string>()
  let releasing = false

  const take = ({ state }: { state: TitanState }) => {
    const batch = nextBatch({
      state,
      skip: inFlight,
    })

    for (const message of batch ?? []) {
      inFlight.add(message.id)
    }

    return batch
  }

  return {
    reconcile: ({ state }: { state: TitanState }) => {
      if (releasing || busy() || titanWorking({ state }) || !nothingPending({ state })) {
        return
      }

      inFlight.clear()
      const batch = take({ state })

      if (!batch) {
        return
      }

      const [
        first,
        ...rest
      ] = batch
      releasing = true
      background({
        name: 'message queue release',
        run: async () => {
          try {
            await host().titan({
              id: first!.id,
              actor: first!.actor,
              text: batchText({ batch }),
              carried: rest.map(message => message.id),
            })
          } finally {
            releasing = false
          }
        },
      })
    },
    // An Othrys wake that starts a turn carries the owner's queued messages ahead of its own text.
    forWake: ({ state }: { state: TitanState }) => {
      // The turn that asks for an inscribe is a wake too; the queue waits for the compaction after it.
      const batch = releasing || !nothingPending({ state }) ? undefined : nextBatch({
        state,
        skip: inFlight,
      })

      if (!batch || isCommand({ message: batch[0]! })) {
        return undefined
      }

      for (const message of batch) {
        inFlight.add(message.id)
      }

      return {
        text: batchText({ batch }),
        carried: batch.map(message => message.id),
      }
    },
  }
}

export type MessageQueue = ReturnType<typeof createMessageQueue>

// othrys titan queue <message> --text <new text> | --before <message> | --last | --now
export async function titanQueueCommand({
  values,
  message: ref,
  titanId,
}: {
  values: Record<string, string | boolean | undefined>
  message: string | undefined
  titanId: string
}): Promise<Output> {
  const id = required({
    value: ref,
    what: 'message id',
  })
  const chosen = [
    values.text !== undefined,
    values.before !== undefined,
    values.last === true,
    values.now === true,
  ].filter(Boolean).length

  if (chosen !== 1) {
    throw new TitanError({
      message: 'give one of --text, --before, --last or --now',
      code: 'VALIDATION_ERROR',
    })
  }

  const m = commandMeta({ values })
  let change: MessageQueueChange

  if (values.text !== undefined) {
    change = {
      change: 'edit',
      message: id,
      text: required({
        value: values.text as string,
        what: '--text',
      }),
    }
  } else if (values.now) {
    change = {
      change: 'now',
      message: id,
    }
  } else {
    change = {
      change: 'move',
      message: id,
      ...(values.before === undefined ? {} : { before: String(values.before) }),
    }
  }

  const result = await commit({
    titanId,
    meta: m,
    intent: {
      type: 'message.queue',
      card: TITAN_CARD,
    },
    decide: ({ state }) => {
      const queue = queuedTitanMessages({ state })

      if (!queue.some(message => message.id === id)) {
        throw new TitanError({
          message: 'This message is no longer queued for Titan',
          code: 'NO_ROUTE',
        })
      }

      if (change.change === 'move' && change.before !== undefined
        && !queue.some(message => message.id === change.before)) {
        throw new TitanError({
          message: '--before must name another queued message',
          code: 'VALIDATION_ERROR',
        })
      }

      return titanEvent({
        state,
        meta: m,
        cardId: TITAN_CARD,
        change: {
          type: 'message.queue',
          data: change,
        },
      })
    },
  })

  if (change.change !== 'now' || !await readServer({ titanId })) {
    return result
  }

  // Sent now, it joins Titan's running turn as any message the owner sends.
  const sent = loadTitan({ titanId }).state.titanMessages?.find(message => message.id === id)

  if (!sent) {
    return result
  }

  return {
    ...result,
    ...await askHost({
      titanId,
      body: {
        action: 'titan',
        id,
        text: titanDelivery({ message: sent }),
        actor: m.actor,
      },
    }),
  }
}
