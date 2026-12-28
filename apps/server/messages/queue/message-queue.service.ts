import { agentText } from '#chat/comment-message.ts'
import { background } from '#app/background.ts'
import { commit, meta as commandMeta, required, type Output } from '#cli/cli-support.ts'
import type { Host } from '#workers/hosting/host-types.ts'
import type { TitanState } from '#store/model.ts'
import { loadTitan } from '#store/store.ts'
import type { Writer } from '#store/writer.ts'
import { requireStopAuthority } from '#workers/stop-authority.ts'
import type { Meta } from '#cli/command-meta.ts'
import { ownerActor } from '#titan/actors.ts'
import { agentRequest } from '#cli/request-context.ts'
import { mayRun } from '#pauses/gate.ts'
import type { PauseScope } from '#pauses/model.ts'
import { requestPause } from '#pauses/request.ts'
import { TitanError } from '#store/errors.ts'
import { titanCandidate } from '#titan/agent-choice.ts'
import { titanWorking } from '#messages/chat-queue.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { heldInscribeCompact } from '#memory/inscribe-compact.ts'
import { mentionContext } from '#chat/mentions.ts'
import type { TitanMessage } from '#titan/model.ts'
import { failTitanInput, queueBatchId } from '#messages/received.ts'
import { resolveSkillReferences } from '#chat/skill-invocation.ts'
import { othrysRunsTitan, titanDelivery, titanEvent } from '#titan/titan.ts'
import { activeCompaction } from '#agents/compaction/state.ts'
import { effectiveDispatch } from '#accounts/dispatch-config.ts'
import { decideReply } from '#messages/reply-rules.ts'
import { findCard } from '#tasks/push-rules.ts'
import type { Card, RepliedEvent } from '#tasks/model.ts'
import {
  handOver,
  isCommand,
  leftTitanQueue,
  nextBatch,
  nextCardBatch,
  queuedTitanMessages,
  type MessageQueueChange,
} from './state.ts'
import { markMessagesStopped } from '#titan/stop-inputs.ts'
import { QUEUE_REMOVED, queuedCardReplies, removedFromQueue } from './order.ts'

export { holdCardQueue, holdMessageQueue, leftTitanQueue, nextCardBatch, queuedTitanMessages } from './state.ts'

export function removeRefusedTitanMessage({
  writer,
  message: id,
  at,
}: {
  writer: Writer
  message: string
  at: string
}) {
  const message = writer.state.titanMessages?.find(message => message.id === id)

  if (message?.removed) {
    return true
  }

  if (!message?.failure || message.received || message.toOwner || message.stopped) {
    return false
  }

  markMessagesStopped({
    writer,
    messages: [id],
    at,
    removed: true,
  })

  return true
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

export function readyCardBatch({
  state,
  card,
  account,
}: {
  state: TitanState
  card: Card
  account?: string
}) {
  const working = (card.sessionActivity ?? card.activity) === 'working'

  if (working || activeCompaction({ card }) || card.compaction?.inputs.length || !mayRun({
    state,
    card,
    account,
  })) {
    return undefined
  }

  return nextCardBatch({ card })
}

const batchText = ({ batch }: { batch: TitanMessage[] }) =>
  batch.map(message => titanDelivery({ message })).join('\n\n')

export function createMessageQueue({
  titanId,
  host,
  busy,
  untaken,
  write,
}: {
  titanId: string
  host(): Host
  busy(): boolean
  untaken(): string[]
  write<T>({ fn }: { fn: ({ writer }: { writer: Writer }) => T }): Promise<T>
}) {
  let releasing = false

  const releaseSoon = () => {
    setImmediate(() => reconcile({ state: loadTitan({ titanId }).state }))
  }

  const released = () => {
    releasing = false
    releaseSoon()
  }

  const giveBack = async () => await write({
    fn: ({ writer }) => handOver({
      writer,
      at: new Date().toISOString(),
    }),
  })

  type Pick = ({ state }: { state: TitanState }) => TitanMessage[] | undefined

  const claim = async ({ pick }: { pick: Pick }) =>
    await write({
      fn: ({ writer }) => {
        const chosen = pick({ state: writer.state })

        if (chosen?.length) {
          handOver({
            writer,
            messages: chosen.map(message => message.id),
            at: new Date().toISOString(),
          })
        }

        return chosen
      },
    })

  const nowBatch: Pick = ({ state }) => {
    const {
      handed = [],
      now = [],
    } = state.messageQueue ?? {}
    const next = now.find(id => !handed.includes(id))
    const message = queuedTitanMessages({ state }).find(item => item.id === next)

    return message && [message]
  }

  const sendBatch = async ({ pick }: { pick: Pick }) => {
    const batch = await claim({ pick })
    const first = batch?.[0]

    if (!batch || !first) {
      return
    }

    try {
      await host().titan(isCommand({ message: first }) ? {
        id: first.id,
        actor: first.actor,
        text: titanDelivery({ message: first }),
      } : {
        id: queueBatchId({
          first: first.id,
          seq: loadTitan({ titanId }).state.seq,
        }),
        actor: first.actor,
        text: batchText({ batch }),
        carried: batch.map(message => message.id),
      })
    } catch (error) {
      await write({
        fn: ({ writer }) => failTitanInput({
          writer,
          input: first.id,
          error: (error as Error).message,
          at: new Date().toISOString(),
        }),
      })
      throw error
    }
  }

  const deliver = ({
    name,
    pick,
  }: {
    name: string
    pick: Pick
  }) => {
    releasing = true
    background({
      name,
      run: () => sendBatch({ pick }).finally(released),
    })
  }

  const reconcile = ({ state }: { state: TitanState }) => {
    if (releasing) {
      return
    }

    const canSendNow = othrysRunsTitan({ state }) && mayRun({
      state,
      account: null,
    })

    if (canSendNow && nowBatch({ state })) {
      deliver({
        name: 'message queue send now',
        pick: nowBatch,
      })

      return
    }

    if (busy() || titanWorking({ state }) || !nothingPending({ state })) {
      return
    }

    const handed = state.messageQueue?.handed ?? []

    if (handed.length) {
      const inSession = untaken()
      const sessionWillTakeIt = handed.some(id => inSession.includes(id))

      if (sessionWillTakeIt) {
        return
      }

      releasing = true
      background({
        name: 'message queue return',
        run: () => giveBack().finally(() => {
          releasing = false
        }),
      })

      return
    }

    if (nextBatch({ state })) {
      deliver({
        name: 'message queue release',
        pick: nextBatch,
      })
    }
  }

  return {
    reconcile,
    forWake: async ({ state }: { state: TitanState }): Promise<'yield' | {
      text: string
      carried: string[]
    } | undefined> => {
      if (releasing || state.cards[TITAN_CARD]?.compaction?.inputs.some(input => input.route === 'titan')) {
        return 'yield'
      }

      const batch = titanWorking({ state }) || !nothingPending({ state })
        ? undefined
        : nextBatch({ state })

      if (!batch?.[0]) {
        return undefined
      }

      if (isCommand({ message: batch[0] })) {
        return 'yield'
      }

      const claimed = await claim({
        pick: ({ state }) => {
          const chosen = nextBatch({ state })

          return chosen?.[0] && !isCommand({ message: chosen[0] }) ? chosen : undefined
        },
      })

      return claimed ? {
        text: batchText({ batch: claimed }),
        carried: claimed.map(message => message.id),
      } : undefined
    },
    releaseSoon,
  }
}

export type MessageQueue = ReturnType<typeof createMessageQueue>

async function resumeForOwner({
  titanId,
  scope,
  pause,
  meta,
}: {
  titanId: string
  scope: PauseScope
  pause: string
  meta: Meta
}) {
  const fromOwner = !agentRequest() && ownerActor({ actor: meta.actor }) && !meta.actor.startsWith('agent:')

  if (!fromOwner) {
    return
  }

  await requestPause({
    titanId,
    scope,
    resume: true,
    ifPaused: pause,
    meta: {
      at: meta.at,
      actor: meta.actor,
    },
  })
}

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

  let pauseWhenSent: string | undefined
  const result = await commit({
    titanId,
    meta: m,
    intent: {
      type: 'message.queue',
      card: TITAN_CARD,
    },
    decide: ({ state }) => {
      pauseWhenSent = state.pause?.id
      const queue = queuedTitanMessages({ state })

      if (!queue.some(message => message.id === id)) {
        throw new TitanError({
          message: 'This message is no longer queued for Titan',
          code: 'NO_ROUTE',
        })
      }

      if (leftTitanQueue({
        state,
        message: id,
      })) {
        throw new TitanError({
          message: 'This message was already sent to Titan',
          code: 'CONFLICT',
        })
      }

      if (change.change === 'move' && change.before !== undefined
        && !queue.some(message => message.id === change.before)) {
        throw new TitanError({
          message: '--before must name another queued message',
          code: 'VALIDATION_ERROR',
        })
      }

      let data = change

      if (change.change === 'edit') {
        const entered = change.text
        const text = agentText({
          text: resolveSkillReferences({
            text: entered,
            provider: titanCandidate({
              state,
              dispatch: effective.dispatch,
            }).harness,
          }),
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

  if (values.now && !result.duplicate && pauseWhenSent) {
    await resumeForOwner({
      titanId,
      scope: { titan: true },
      pause: pauseWhenSent,
      meta: m,
    })
  }

  return result
}

export async function taskQueueCommand({
  values,
  task,
  message: ref,
  titanId,
}: {
  values: Record<string, string | boolean | undefined>
  task: string | undefined
  message: string | undefined
  titanId: string
}): Promise<Output> {
  const cardRef = required({
    value: task,
    what: 'task id',
  })
  const id = required({
    value: ref,
    what: 'message id',
  })
  const chosen = [
    values.text !== undefined,
    values.before !== undefined,
    values.last === true,
    values.now === true,
    values.remove === true,
  ].filter(Boolean).length

  if (chosen !== 1) {
    throw new TitanError({
      message: 'give one of --text, --before, --last, --now or --remove',
      code: 'VALIDATION_ERROR',
    })
  }

  const m = commandMeta({ values })
  requireStopAuthority({ meta: m })

  let pauseWhenSent: string | undefined
  const result = await commit({
    titanId,
    meta: m,
    intent: {
      type: values.remove ? 'card.replied' : 'message.queue',
      card: cardRef,
    },
    decide: ({ state }) => {
      const card = findCard({
        state,
        ref: cardRef,
      })
      pauseWhenSent = card.pause?.id
      const queue = queuedCardReplies({ card })
      const reply = card.replies?.find(item => item.id === id)

      const refused = values.remove && reply?.state === 'failed' && !reply.received

      if (values.remove && removedFromQueue({ reply })) {
        return { skipped: 'unchanged' }
      }

      if (reply?.worker?.session && !refused) {
        throw new TitanError({
          message: 'This message was already sent to the worker',
          code: 'CONFLICT',
        })
      }

      if (!refused && !queue.some(item => item.id === id)) {
        throw new TitanError({
          message: 'This message is no longer queued for this task',
          code: 'NO_ROUTE',
        })
      }

      if (values.remove) {
        const data: RepliedEvent['data'] = {
          reply: id,
          state: 'failed',
          route: 'othrys',
          detail: QUEUE_REMOVED,
        }

        if (reply?.worker) {
          const withdrawnHandoff = {
            agent: reply.worker.agent,
            afterTurn: true,
          }
          data.worker = withdrawnHandoff
        }

        return decideReply({
          state,
          ref: card.id,
          data,
          meta: m,
        })
      }

      if (values.before !== undefined && !queue.some(item => item.id === values.before)) {
        throw new TitanError({
          message: '--before must name another queued message',
          code: 'VALIDATION_ERROR',
        })
      }

      let change: MessageQueueChange

      if (values.text !== undefined) {
        const entered = required({
          value: values.text as string,
          what: '--text',
        })
        const text = agentText({ text: entered })
        change = {
          change: 'edit',
          message: id,
          text,
          ...(text === entered ? {} : { enteredText: entered }),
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

      return titanEvent({
        state,
        meta: m,
        cardId: card.id,
        change: {
          type: 'message.queue',
          data: change,
        },
      })
    },
  })

  if (values.now && !result.duplicate && pauseWhenSent) {
    await resumeForOwner({
      titanId,
      scope: { task: cardRef },
      pause: pauseWhenSent,
      meta: m,
    })
  }

  return result
}
