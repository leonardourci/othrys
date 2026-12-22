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
import { effectiveDispatch } from '#workers/dispatch-config.ts'
import { requireStopAuthority } from '#core/stop-authority.ts'
import { titanCandidate } from '#titan/agent-choice.ts'
import { mentionContext } from '#titan/mentions.ts'
import { resolveSkillReferences } from '#titan/skill-invocation.ts'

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
    enteredText?: string
    context?: string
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

const COMMAND = /^\/[a-zA-Z][\w:-]*(?:\s|$)/

const isCommand = ({ message }: { message: TitanMessage }) => COMMAND.test(message.text.trimStart())

// A batch goes to Titan under its own input id, so a turn that Stop cuts leaves every message in it queued.
const BATCH_INPUT = 'queue:'

export const queueBatchInput = ({ id }: { id: string }) => id.startsWith(BATCH_INPUT)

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
      // A command goes out under its own id and may never be confirmed as received, so sending it settles it.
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

export function titanQueueHeld({ state }: { state: TitanState }) {
  return state.messageQueue?.held
}

// The messages that go in the next turn: a command alone, or every message up to the next command.
function nextBatch({ state }: { state: TitanState }): TitanMessage[] | undefined {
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

// Releases the queue when Titan is idle, and hands the owner's waiting messages to an Othrys wake so they go first.
export function createMessageQueue({
  titanId,
  host,
  busy,
}: {
  titanId: string
  host(): Host
  // Work the host holds in memory: a turn waiting in its chain or a compaction settling.
  busy(): boolean
}) {
  // Set from a release until Titan is idle again, so a batch Titan has not taken yet is never sent twice.
  let inFlight = false
  // Set until the host has taken the release into its turn chain.
  let releasing = false

  const reconcile = ({ state }: { state: TitanState }) => {
    if (releasing || busy() || titanWorking({ state }) || !nothingPending({ state })) {
      return
    }

    inFlight = false
    const batch = nextBatch({ state })
    const first = batch?.[0]

    if (!batch || !first) {
      return
    }

    inFlight = true
    releasing = true
    const command = isCommand({ message: first })
    background({
      name: 'message queue release',
      run: () => host().titan(command ? {
        id: first.id,
        actor: first.actor,
        text: titanDelivery({ message: first }),
      } : {
        id: `${BATCH_INPUT}${first.id}:${state.seq}`,
        actor: first.actor,
        text: batchText({ batch }),
        carried: batch.map(message => message.id),
      })
        .finally(() => {
          releasing = false
        }),
    })
  }

  return {
    reconcile,
    // What an Othrys wake about to start a turn does with the queue: carry it first, or yield to a queued command.
    forWake: ({ state }: { state: TitanState }): 'yield' | {
      text: string
      carried: string[]
    } | undefined => {
      // The turn that asks for an inscribe is a wake too; the queue waits for the compaction after it.
      const batch = inFlight || releasing || titanWorking({ state }) || !nothingPending({ state })
        ? undefined
        : nextBatch({ state })

      if (!batch?.[0]) {
        return undefined
      }

      if (isCommand({ message: batch[0] })) {
        return 'yield'
      }

      inFlight = true

      return {
        text: batchText({ batch }),
        carried: batch.map(message => message.id),
      }
    },
    // A wake that yielded leaves the turn chain on its own; the command goes once it has.
    releaseSoon: () => {
      setImmediate(() => reconcile({ state: loadTitan({ titanId }).state }))
    },
  }
}

export type MessageQueue = ReturnType<typeof createMessageQueue>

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
  requireStopAuthority({ meta: m })
  // Read before the Titan writer, so the shared registry lock is never taken inside it.
  const effective = effectiveDispatch()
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

      // An edit resolves skills and mentions again, as a new message would.
      let data = change

      if (change.change === 'edit') {
        const entered = change.text
        const text = resolveSkillReferences({
          text: entered,
          provider: titanCandidate({
            state,
            dispatch: effective.dispatch,
          }).harness,
        })
        const context = mentionContext({
          state,
          text,
        })
        data = {
          change: 'edit',
          message: id,
          text,
          ...(text === entered ? {} : { enteredText: entered }),
          ...(context ? { context } : {}),
        }
      }

      return titanEvent({
        state,
        meta: m,
        cardId: TITAN_CARD,
        change: {
          type: 'message.queue',
          data,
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
