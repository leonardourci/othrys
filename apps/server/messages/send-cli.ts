import { queueCardInput } from '#workers/card-input.ts'
import { startOverride } from '#workers/cli.ts'
import { harnessOf, knownHarness } from '#agents/providers.ts'
import { meta, required, commit, integer, HISTORY_LIMIT, HISTORY_MAX, type Output } from '#cli/cli-support.ts'
import { loadTitan } from '#store/store.ts'
import { scanEvents } from '#store/event-log.ts'
import { readServer, askHost } from '#app/server-state.ts'
import { TITAN_ACTOR, ownerActor } from '#titan/actors.ts'
import { TitanError } from '#store/errors.ts'
import { liveTask } from '#tasks/select.ts'
import { findCard } from '#tasks/push-rules.ts'
import { effectiveDispatch } from '#accounts/dispatch-config.ts'
import { titanConfig } from '#titan/config.ts'
import { titanCandidate } from '#titan/agent-choice.ts'
import { titanEvent, titanDelivery } from '#titan/titan.ts'
import { mentionContext } from '#chat/mentions.ts'
import { resolveSkillReferences } from '#chat/skill-invocation.ts'
import { withWriter } from '#store/writer.ts'
import { applyDecision } from '#store/decision.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { waitsForQuota } from '#pauses/gate.ts'
import { failTitanInput } from './received.ts'
import { isCommand } from '#messages/queue/state.ts'
import { agentRequest } from '#cli/request-context.ts'
import { accountOut } from '#accounts/account-waits.ts'
import { withAccount } from '#titan/agent-choice.ts'

export async function titanSend({
  values,
  titanId,
}: {
  values: Record<string, string | boolean | undefined>
  titanId: string
}): Promise<Output> {
  const m = meta({ values })

  const ref = values.task === undefined ? undefined : required({
    value: values.task as string,
    what: '--task',
  })

  if (!ref && values.action !== undefined) {
    throw new TitanError({
      message: '--action needs --task',
      code: 'VALIDATION_ERROR',
    })
  }

  if (values.queue && (values['to-owner'] || agentRequest() || !ownerActor({ actor: m.actor })
    || m.actor.startsWith('agent:'))) {
    throw new TitanError({
      message: '--queue is for the owner\'s own messages to Titan',
      code: 'VALIDATION_ERROR',
    })
  }

  // Read before the Titan writer, so the shared registry lock is never taken inside it.
  const effective = effectiveDispatch()
  const result = await commit({
    titanId,
    meta: m,
    intent: {
      type: 'titan.message',
      card: ref ?? '$all',
    },
    decide: ({ state }) => {
      const task = ref ? findCard({
        state,
        ref,
      }) : undefined

      if (task && !liveTask({ card: task })) {
        throw new TitanError({
          message: 'choose a task, not an unassigned session',
          code: 'VALIDATION_ERROR',
        })
      }

      const action = String(values.action ?? 'send')

      if (action !== 'send' && action !== 'worker') {
        throw new TitanError({
          message: '--action must be send or worker',
          code: 'VALIDATION_ERROR',
        })
      }

      const entered = task
        ? String(values.text ?? `${action === 'worker' ? 'Create a worker for' : 'Work with me on'} task ${task.id}: ${task.title}. Read its task.log and worker.log before continuing.`)
        : required({
          value: values.text as string | undefined,
          what: '--text',
        })
      const provider = titanCandidate({
        state,
        dispatch: effective.dispatch,
      }).harness
      const text = resolveSkillReferences({
        text: entered,
        provider,
      })
      const context = mentionContext({
        state,
        text,
      })
      const decision = titanEvent({
        state,
        meta: m,
        cardId: task?.id ?? '$all',
        change: {
          type: 'titan.message',
          data: {
            ...(task ? { task: task.id } : {}),
            action,
            ...(values['to-owner'] ? { toOwner: true } : {}),
            ...(values.queue ? { queued: true } : {}),
            ...(!values['to-owner'] && ownerActor({ actor: m.actor }) ? { awaitsReceipt: true } : {}),
            text,
            ...(text !== entered ? { enteredText: entered } : {}),
            ...(m.details ? { details: m.details } : {}),
            ...(context ? { context } : {}),
            titan: titanConfig({
              state,
              id: titanId,
            }).titan.id,
          },
        },
      })

      if ('event' in decision) {
        decision.event.messageId = decision.event.id
      }

      return decision
    },
  })

  if (values['to-owner'] || m.actor === TITAN_ACTOR || typeof result.message !== 'string') {
    return result
  }

  if (values.queue) {
    return {
      ...result,
      state: 'queued',
      help: ['Titan gets it with the other queued messages once it has finished what it is doing'],
    }
  }

  const message = loadTitan({ titanId }).state.titanMessages
    ?.find(message => message.id === result.message)

  if (!message) {
    return result
  }

  if (result.duplicate && (!message.failure || !ownerActor({ actor: m.actor }))) {
    return result
  }

  if (!await readServer({ titanId })) {
    return result
  }

  if (result.duplicate) {
    const claimed = await withWriter({
      titanId,
      fn: ({ writer }) => {
        const current = writer.state.titanMessages?.find(input => input.id === message.id)

        if (!current?.failure || current.stopped) {
          return false
        }

        applyDecision({
          writer,
          decision: titanEvent({
            state: writer.state,
            cardId: TITAN_CARD,
            meta: {
              actor: m.actor,
              at: m.at,
            },
            change: {
              type: 'titan.input',
              data: {
                message: message.id,
                state: 'retrying',
              },
            },
          }),
        })

        return true
      },
    })

    if (!claimed) {
      return result
    }
  }

  try {
    const state = loadTitan({ titanId }).state
    const chosen = withAccount({
      state,
      agent: titanCandidate({
        state,
        dispatch: effective.dispatch,
      }),
    })
    const refused = chosen.account !== undefined && accountOut({
      account: chosen.account,
      model: chosen.model,
    })
    const pause = state.pause
    const newOwnerInput = !agentRequest() && ownerActor({ actor: m.actor }) && !m.actor.startsWith('agent:')
      && pause
      && state.eventIds[message.id] > (state.eventIds[pause.id] ?? Number.POSITIVE_INFINITY)
    let resumeSummary: string | undefined

    if (newOwnerInput) {
      const resumed = await askHost({
        titanId,
        body: {
          action: 'pause',
          scope: { titan: true },
          resume: true,
          input: TITAN_CARD,
          ifPaused: pause.id,
          meta: {
            ...m,
            id: `${message.id}:resume`,
          },
        },
      })
      resumeSummary = typeof resumed.summary === 'string' ? resumed.summary : undefined
    }

    const messages = loadTitan({ titanId }).state.titanMessages ?? []
    const waiting = messages.filter(input => input.id !== message.id
      && waitsForQuota({ message: input }) && !input.queued)
    const goTogether = refused && ![
      ...waiting,
      message,
    ].some(input => isCommand({ message: input }))
    const pending = goTogether ? waiting : []
    const text = [
      ...pending,
      message,
    ].map(input => titanDelivery({ message: input })).join('\n\n')
    const hosted = await askHost({
      titanId,
      body: {
        action: 'titan',
        id: message.id,
        text,
        actor: m.actor,
        carried: pending.map(input => input.id),
        resumeSummary,
      },
    })

    return {
      ...result,
      ...hosted,
      help: ['The Othrys server runs Titan; replies and startup errors appear in its chat'],
    }
  } catch (error) {
    await withWriter({
      titanId,
      fn: ({ writer }) => failTitanInput({
        writer,
        input: message.id,
        error: (error as Error).message,
        at: new Date().toISOString(),
      }),
    })
    throw error
  }
}

export function titanMessages({
  values,
  titanId,
}: {
  values: Record<string, string | boolean | undefined>
  titanId: string
}): Output {
  const state = loadTitan({ titanId }).state
  const after = integer({
    value: values.after,
    flag: '--after',
  }) ?? 0
  const limit = Math.min(
    integer({
      value: values.limit,
      flag: '--limit',
    }) ?? HISTORY_LIMIT,
    HISTORY_MAX,
  )

  if (limit < 1) {
    throw new TitanError({
      message: '--limit must be positive',
      code: 'VALIDATION_ERROR',
    })
  }

  const events = []

  for (const event of scanEvents({
    titanId,
    after,
    types: [
      'titan.message',
      'task.reminder-due',
    ],
  })) {
    if (event.type === 'task.reminder-due' && event.data.grouped) {
      continue
    }

    events.push(event)

    if (events.length === limit) {
      break
    }
  }

  const through = events.at(-1)?.seq ?? after

  return {
    titan: titanConfig({
      state,
      id: titanId,
    }).titan.id,
    messages: events.length
      ? events.map(e => {
        if (e.type !== 'titan.message' && e.type !== 'task.reminder-due') {
          throw new Error(`Unexpected ${e.type} in Titan messages`)
        }

        const data = e.type === 'task.reminder-due' ? e.data.message : e.data

        return values.full ? e : {
          seq: e.seq,
          id: e.id,
          at: e.at,
          actor: e.actor,
          task: data.task ?? 'none',
          action: data.action,
          text: data.text,
          ...(data.details ? { details: data.details } : {}),
          ...('context' in data && data.context ? { context: data.context } : {}),
        }
      })
      : `none: no messages after seq ${after}`,
    through,

  }
}

export async function sendWorker({
  titanId,
  task,
  text,
  values,
  replaceWaitingAgent,
}: {
  titanId: string
  task: string
  text: string
  values: Record<string, string | boolean | undefined>
  replaceWaitingAgent: boolean
}) {
  const card = findCard({
    state: loadTitan({ titanId }).state,
    ref: task,
  })
  const override = startOverride({ values })
  const effective = effectiveDispatch()
  const registered = override?.account ? effective.accounts[override.account] : undefined
  const attached = card.agent && harnessOf({ provider: card.agent.provider })
  const harness = knownHarness({ name: values.harness ?? registered?.provider ?? attached })

  if (!harness) {
    throw new TitanError({
      code: 'VALIDATION_ERROR',
      message: 'Choose --harness or a registered --account for the worker',
    })
  }

  const m = meta({ values })

  if (values.queue && (agentRequest() || !ownerActor({ actor: m.actor }) || m.actor.startsWith('agent:'))) {
    throw new TitanError({
      code: 'VALIDATION_ERROR',
      message: '--queue is for the owner\'s own messages to a task',
    })
  }

  return queueCardInput({
    titanId,
    task,
    text,
    agent: {
      ...override,
      harness,
    },
    meta: {
      ...m,
      id: values['idempotency-key'] as string | undefined,
    },
    afterTurn: values.queue === true,
    replaceWaitingAgent,
  })
}
