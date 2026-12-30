import { requirePremiumRequest } from '#accounts/premium-request.ts'
import { copySettling } from '#projects/copy-lease.ts'
import { taskLease } from '#routine-helper/leases.ts'
import { decideSession } from './sessions.ts'
import { ranInReleasedCopy } from '#projects/copy-pool.ts'
import { commentsOnDrawing } from '#chat/comment-message.ts'
import { mayRun } from '#pauses/gate.ts'
import { changePause } from '#pauses/change.ts'
import { inform } from '#cli/command-notices.ts'
import { randomUUID } from 'node:crypto'
import { background } from '#app/background.ts'
import { applyDecision } from '#store/decision.ts'
import { ownerActor, triesAtOnce } from '#titan/actors.ts'
import { agentRequest } from '#cli/request-context.ts'
import type { Meta } from '#cli/command-meta.ts'
import type { Host, Live } from '#workers/hosting/host-types.ts'
import type { TitanState } from '#store/model.ts'
import { loadTitan } from '#store/store.ts'
import { withWriter } from '#store/writer.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { previousSessionNote } from './worker-brief.ts'
import { TitanError } from '#store/errors.ts'
import { findCard } from '#tasks/push-rules.ts'
import type { Card } from '#tasks/model.ts'
import { candidateIssues, effortProblem } from '#accounts/dispatch-check.ts'
import { handedTo, waitingCardInput, type AgentConfig, type Reply } from './model.ts'
import { harnessOf } from '#agents/providers.ts'
import { decideReply, moveWaitingInputs } from '#messages/reply-rules.ts'
import { sessionId } from './session-attachments.ts'
import { createWakeLine, WAKE_ORDER } from './wake-line.ts'
import { startTask } from './start.ts'
import { sessionCommand } from './session-seam.ts'
import { wasInterrupted } from './activity.ts'
import { quietlyTryAccount, tryAccount } from '#accounts/account-waits.ts'
import { decideChatLine } from '#chat/chat-line.ts'
import { accountLeftText, accountTakenFrom, inputAgent, nextWorker, withPick } from '#titan/agent-to-run.ts'
import { allowsAccount, requireAccountOfTitan } from '#titan/limit.ts'
import { harnessAccount } from '#accounts/account-choice.ts'
import { modelNames } from '#accounts/model-catalog.ts'
import { requireAccount, titanDispatch } from '#accounts/titan-dispatch.ts'
import type { EffectiveDispatch } from '#accounts/dispatch-config.ts'
import { holdCardQueue, nextCardBatch, readyCardBatch } from '#messages/queue/message-queue.service.ts'

const inputAccount = ({
  card,
  agent,
  effective,
}: {
  card: Card
  agent: AgentConfig
  effective: EffectiveDispatch
}) => {
  const staysAttached = card.agent && harnessOf({ provider: card.agent.provider }) === agent.harness

  return agent.account ?? (staysAttached ? card.agent?.account : harnessAccount({
    effective,
    harness: agent.harness,
  }))
}

const sentByOwner = ({ actor }: { actor: string }): boolean =>
  !agentRequest() && ownerActor({ actor }) && !actor.startsWith('agent:')

export function validateCardInput({
  text,
  agent,
}: {
  text: string
  agent: AgentConfig
}) {
  const issues = candidateIssues({ value: [agent] })

  if (!text.trim() || issues.length) {
    throw new TitanError({
      message: issues[0]?.problem ?? 'Message is empty',
      code: 'VALIDATION_ERROR',
    })
  }
}

export async function queueCardInput({
  titanId,
  task,
  text,
  pick,
  once = false,
  meta,
  afterTurn = false,
  ask,
  message,
}: {
  titanId: string
  task: string
  text: string
  pick: AgentConfig
  once?: boolean
  meta: Meta
  afterTurn?: boolean
  ask?: string
  message?: string
}) {
  const byOwner = sentByOwner({ actor: meta.actor })

  if (afterTurn && !byOwner) {
    throw new TitanError({
      code: 'VALIDATION_ERROR',
      message: '--queue is for the owner\'s own messages to a task',
    })
  }

  validateCardInput({
    text,
    agent: pick,
  })

  const id = meta.id ?? randomUUID()

  return await withWriter({
    titanId,
    fn: ({ writer }) => {
      const card = findCard({
        state: writer.state,
        ref: task,
      })
      const known = card.replies?.find(reply => reply.id === id)

      if (known) {
        if (known.text !== text) {
          throw new TitanError({
            message: 'This message ID belongs to another send',
            code: 'CONFLICT',
          })
        }

        if (known.state !== 'failed') {
          return {
            task: card.id,
            reply: id,
            state: known.state,
          }
        }
      }

      requireCardInputTarget({ card })
      const effective = titanDispatch({ state: writer.state })
      const present = nextWorker({
        card,
        effective,
      })
      const agent = withPick({
        present: present?.agent,
        pick,
      })
      const keepsModel = present !== undefined && agent.harness === present.agent.harness
        && agent.model === present.agent.model

      if (!keepsModel) {
        requirePremiumRequest({
          titanId,
          ...meta,
          ...agent,
          ask,
          message,
        })
      }

      const keepsAccount = present !== undefined && agent.account === present.agent.account
      const change = agentChange({
        card,
        agent,
        effective,
      })

      const effortIssue = change !== 'none' && agent.effort && effortProblem({
        harness: agent.harness,
        model: agent.model,
        effort: agent.effort,
        names: modelNames(),
      })

      if (effortIssue) {
        throw new TitanError({
          code: 'VALIDATION_ERROR',
          message: effortIssue,
        })
      }

      if (change === 'session') {
        requireAccount({
          effective,
          harness: agent.harness,
          prefer: agent.account,
        })
      }

      const chosenByAgent = !byOwner && !once && !keepsAccount

      if (agent.account && chosenByAgent) {
        requireAccountOfTitan({
          limit: effective.limit!,
          account: agent.account,
        })
      }

      if (card.pause && !afterTurn && byOwner) {
        changePause({
          writer,
          scope: { task: card.id },
          resume: true,
          meta: {
            ...meta,
            id: `${id}:resume`,
          },
        })
      }

      const isOutside = agent.account !== undefined && !allowsAccount({
        limit: effective.limit,
        account: agent.account,
      })
      const isOneOff = isOutside && (!keepsAccount || present.once)

      moveWaitingInputs({
        writer,
        card: card.id,
        agent,
        once: isOneOff || undefined,
        meta,
      })
      const answersTitan = card.needsYou?.audience === 'owner' && ownerActor({ actor: meta.actor })
        && commentsOnDrawing({ text })
      applyDecision({
        writer,
        decision: decideReply({
          state: writer.state,
          ref: card.id,
          data: {
            reply: id,
            state: 'queued',
            route: 'othrys',
            text,
            worker: {
              agent,
              ...(isOneOff ? { once: true } : {}),
              ...(afterTurn ? { afterTurn } : {}),
            },
            ...(answersTitan ? { answersTitan } : {}),
          },
          meta: {
            ...meta,
            id: known ? undefined : `${id}:queued`,
          },
        }),
      })

      const asked = triesAtOnce({ actor: meta.actor }) && mayRun({
        state: writer.state,
        card: writer.state.cards[card.id],
        account: null,
      })

      if (asked) {
        tryAccount({
          account: inputAccount({
            card,
            agent,
            effective,
          }),
          model: agent.model,
          titanId,
          task: card.id,
          inputs: [id],
        })
      }

      return {
        task: card.id,
        reply: id,
        state: 'queued' as const,
      }
    },
  })
}

function requireCardInputTarget({ card }: { card: Card }) {
  if (card.id === TITAN_CARD) {
    throw new TitanError({
      message: 'Choose a task rather than the Titan',
      code: 'CONFLICT',
    })
  }

  if (card.hidden) {
    inform({
      task: card.id,
      reason: 'Message sent to a hidden task',
      clear: `Review the visibility of task ${card.id} in the UI.`,
    })
  }

  if (card.queue) {
    inform({
      task: card.id,
      reason: 'Message sent while the task remains queued',
      clear: `Review the queue for task ${card.id} in the UI.`,
    })
  }

  const outside = !!card.sessionIds?.length && card.agent?.host !== 'othrys'

  if (outside) {
    throw new TitanError({
      message: 'Continue this worker in Othrys before changing its agent',
      code: 'NO_ROUTE',
    })
  }
}

function agentChange({
  card,
  agent,
  effective,
}: {
  card: Card
  agent: AgentConfig
  effective: EffectiveDispatch
}) {
  if (!card.agent || ranInReleasedCopy({ card }) || accountTakenFrom({
    card,
    effective,
  })) {
    return 'session'
  }

  const harness = harnessOf({ provider: card.agent.provider })
  const changesAccount = agent.account !== undefined && card.agent.account !== agent.account

  if (harness !== agent.harness || changesAccount) {
    return 'session'
  }

  const changesSettings = ([
    'model',
    'effort',
  ] as const).some(setting =>
    agent[setting] !== undefined && agent[setting] !== card.settings?.[setting])

  return changesSettings ? 'settings' : 'none'
}

export function createCardInputs({
  titanId,
  live,
  host,
  closing,
}: {
  titanId: string
  live: Map<string, Live>
  host(): Host
  closing(): boolean
}) {
  const sending = new Set<string>()
  const wakeLine = createWakeLine({
    retry: () => background({
      name: 'card.wake',
      context: { titanId },
      run: () => host().reconcile({ state: loadTitan({ titanId }).state }),
    }),
  })

  const heldBack = new Set<string>()
  let started = false

  const mayStart = ({ reply }: { reply: Reply }) => {
    if (heldBack.has(reply.id) && !wakeLine.mayWake({
      id: reply.id,
      order: WAKE_ORDER.asked,
    })) {
      return false
    }

    heldBack.delete(reply.id)

    return true
  }

  const record = async ({
    card,
    reply,
    state,
    detail,
    session,
  }: {
    card: Card
    reply: Reply
    state: 'queued' | 'failed'
    detail?: string
    session?: string
  }) => await withWriter({
    titanId,
    fn: ({ writer }) => {
      const current = writer.state.cards[card.id]?.replies?.find(saved => saved.id === reply.id)

      if (current?.state !== 'queued') {
        return false
      }

      const at = new Date().toISOString()
      applyDecision({
        writer,
        decision: decideReply({
          state: writer.state,
          ref: card.id,
          data: {
            reply: reply.id,
            state,
            route: 'othrys',
            detail,
            worker: session ? handedTo({
              worker: current.worker!,
              session,
              at,
            }) : {
              ...current.worker!,
              session,
            },
          },
          meta: {
            actor: 'othrys',
            at,
          },
        }),
      })

      return true
    },
  })

  const sayAccountLeft = async ({
    card,
    agent,
    effective,
  }: {
    card: Card
    agent: AgentConfig
    effective: EffectiveDispatch
  }) => {
    const left = accountTakenFrom({
      card,
      effective,
    })

    if (!left || left === agent.account) {
      return
    }

    await withWriter({
      titanId,
      fn: ({ writer }) => applyDecision({
        writer,
        decision: decideChatLine({
          state: writer.state,
          id: `account-left:${sessionId({ agent: card.agent! })}`,
          task: card.id,
          text: accountLeftText({
            who: 'The worker',
            account: agent.account ?? agent.harness,
            left,
          }),
        }),
      }),
    })
  }

  const deliver = async ({
    card,
    reply,
  }: {
    card: Card
    reply: Reply
  }) => {
    let failed = false
    let releaseStart = () => {}

    const effective = titanDispatch({ state: loadTitan({ titanId }).state })
    const agent = inputAgent({
      card,
      worker: reply.worker!,
      effective,
    })
    const account = inputAccount({
      card,
      agent,
      effective,
    })

    try {
      if (!mayRun({
        state: loadTitan({ titanId }).state,
        card,
        account,
        model: agent.model,
      })) {
        return
      }

      const current = card.agent
      const change = agentChange({
        card,
        agent,
        effective,
      })

      const running = current && live.get(sessionId({ agent: current }))

      if (change !== 'none' && running?.session) {
        await sessionCommand({
          entry: running,
          command: {
            kind: 'interrupt',
            cancelQueued: false,
          },
        })
      }

      if (change === 'session') {
        if (copySettling({
          titanId,
          task: card.id,
        })) {
          return
        }

        releaseStart = taskLease({
          titanId,
          task: card.id,
          actor: 'main',
          message: true,
        })
        let previous = current && sessionId({ agent: current })
        const restoresCopy = ranInReleasedCopy({ card })

        if (previous) {
          const released = await host().release({ task: card.id })

          if ('busy' in released) {
            return
          }
        }

        if (previous && restoresCopy) {
          const releasedSession = previous
          await withWriter({
            titanId,
            fn: ({ writer }) => {
              const target = writer.state.cards[card.id]
              const session = writer.state.sessions?.[releasedSession]

              if (session?.taskId !== card.id || target?.sessionIds?.[0] !== releasedSession
                || !ranInReleasedCopy({ card: target })) {
                throw new TitanError({
                  code: 'SESSION_CONFLICT',
                  message: 'The worker changed; retry the message',
                })
              }

              return applyDecision({
                writer,
                decision: decideSession({
                  state: writer.state,
                  ref: releasedSession,
                  task: null,
                  meta: {
                    actor: 'othrys',
                    at: new Date().toISOString(),
                    id: `card:${reply.id}:released-session`,
                  },
                }),
              })
            },
          })
          previous = undefined
        }

        const {
          harness: targetHarness,
          ...override
        } = agent
        const repeatsBrief = reply.text?.trim() === card.brief?.trim()
        const started = await startTask({
          titanId,
          task: card.id,
          via: 'othrys',
          harness: targetHarness,
          override,
          once: reply.worker!.once,
          replacement: previous,
          folder: previous ? card.folder : undefined,
          inputId: reply.id,
          prompt: [
            previousSessionNote({
              titanId,
              card,
            }),
            repeatsBrief ? undefined : reply.text,
          ].filter(Boolean).join('\n\n') || undefined,
          meta: {
            actor: 'web',
            at: new Date().toISOString(),
            id: `card:${reply.id}`,
          },
        })
        const anotherActorHoldsTask = started.launch === 'waiting' || started.launch === 'pending'

        if (anotherActorHoldsTask) {
          await record({
            card,
            reply,
            state: 'failed',
            detail: String(started.blocker),
          })
        } else {
          await sayAccountLeft({
            card,
            agent,
            effective,
          })
        }
      } else {
        for (const setting of [
          'model',
          'effort',
        ] as const) {
          const value = agent[setting]

          if (value && value !== card.settings?.[setting]) {
            await host().set({
              card: card.id,
              setting,
              value,
              actor: 'web',
            })
          }
        }

        const ready = await record({
          card,
          reply,
          state: 'queued',
          session: sessionId({ agent: current! }),
        })

        if (!ready) {
          return
        }

        const sent = await host().send({
          card: card.id,
          text: reply.text!,
          actor: 'web',
          direct: true,
          inputId: reply.id,
        })

        if (sent?.deferred) {
          await record({
            card,
            reply,
            state: 'queued',
            detail: 'Paused before handoff',
          })
        }
      }
    } catch (error) {
      failed = true
      const state = loadTitan({ titanId }).state
      const paused = !mayRun({
        state,
        card: state.cards[card.id],
        account,
        model: agent.model,
      })
      await record({
        card,
        reply,
        state: paused || closing() ? 'queued' : 'failed',
        detail: error instanceof Error ? error.message : String(error),
      })
    } finally {
      releaseStart()
      sending.delete(card.id)

      // KEEP: A message that came while this one failed was passed over.
      if (failed) {
        background({
          name: 'card.next',
          context: {
            titanId,
            taskId: card.id,
          },
          run: () => host().reconcile({ state: loadTitan({ titanId }).state }),
        })
      }
    }
  }

  const deliverBatch = async ({ card: id }: { card: string }) => {
    try {
      const { state } = loadTitan({ titanId })
      const effective = titanDispatch({ state })
      const card = state.cards[id]
      const first = card && nextCardBatch({ card })?.[0]
      const changesAgent = ({
        card,
        reply,
      }: {
        card: Card
        reply: Reply
      }) => agentChange({
        card,
        agent: inputAgent({
          card,
          worker: reply.worker!,
          effective,
        }),
        effective,
      }) !== 'none'

      if (!card || !first) {
        return
      }

      if (!card.agent || changesAgent({
        card,
        reply: first,
      })) {
        await deliver({
          card,
          reply: first,
        })

        return
      }

      const session = sessionId({ agent: card.agent })
      const claimed = await withWriter({
        titanId,
        fn: ({ writer }) => {
          const current = writer.state.cards[id]
          const candidates = current ? nextCardBatch({ card: current }) ?? [] : []
          const differentAgent = current ? candidates.findIndex(reply => changesAgent({
            card: current,
            reply,
          })) : 0
          const batch = differentAgent < 0 ? candidates : candidates.slice(
            0,
            differentAgent,
          )

          const at = new Date().toISOString()

          for (const reply of batch) {
            applyDecision({
              writer,
              decision: decideReply({
                state: writer.state,
                ref: id,
                data: {
                  reply: reply.id,
                  state: 'queued',
                  route: 'othrys',
                  worker: handedTo({
                    worker: reply.worker!,
                    session,
                    at,
                  }),
                },
                meta: {
                  actor: 'othrys',
                  at,
                },
              }),
            })
          }

          return batch
        },
      })

      for (const [
        index,
        reply,
      ] of claimed.entries()) {
        const sent = await host().send({
          card: id,
          text: reply.text!,
          actor: 'web',
          direct: true,
          inputId: reply.id,
          unlessInterrupted: index > 0,
        })
          .catch(() => ({ deferred: true }))

        // KEEP: The next start asks the agent's transcript which of these arrived.
        if (closing()) {
          return
        }

        if (sent?.deferred) {
          await withWriter({
            titanId,
            fn: ({ writer }) => {
              for (const unsent of claimed.slice(index)) {
                applyDecision({
                  writer,
                  decision: decideReply({
                    state: writer.state,
                    ref: id,
                    data: {
                      reply: unsent.id,
                      state: 'queued',
                      route: 'othrys',
                      worker: {
                        ...unsent.worker!,
                        session: undefined,
                      },
                    },
                    meta: {
                      actor: 'othrys',
                      at: new Date().toISOString(),
                    },
                  }),
                })
              }

              holdCardQueue({
                writer,
                card: id,
                reason: index > 0 && wasInterrupted({ card: writer.state.cards[id] }) ? 'stopped' : 'failed',
                at: new Date().toISOString(),
              })
            },
          })

          return
        }
      }
    } finally {
      sending.delete(id)
    }
  }

  const reconcile = ({ state }: { state: TitanState }) => {
    for (const card of Object.values(state.cards)) {
      const waiting = card.replies?.filter(saved => waitingCardInput({ reply: saved })) ?? []
      const reply = waiting.find(saved => !saved.worker?.afterTurn)
      const queued = waiting[0]

      if (!queued || sending.has(card.id)) {
        continue
      }

      const next = reply ?? queued
      const effective = titanDispatch({ state })
      const agent = inputAgent({
        card,
        worker: next.worker!,
        effective,
      })
      const account = inputAccount({
        card,
        agent,
        effective,
      })
      const { model } = agent
      const runs = mayRun({
        state,
        card,
        account,
        model,
      })

      if (!started || !runs) {
        heldBack.add(next.id)
      }

      const paused = !mayRun({
        state,
        card,
        account: null,
      })

      if (!runs && !paused) {
        quietlyTryAccount({
          account,
          model: model ?? card.settings?.model,
          titanId,
          task: card.id,
          inputs: [next.id],
        })
      }

      if (!reply && readyCardBatch({
        state,
        card,
        account,
      }) && mayStart({ reply: queued })) {
        sending.add(card.id)
        setImmediate(() => background({
          name: 'card.queue',
          context: {
            titanId,
            taskId: card.id,
          },
          run: () => deliverBatch({ card: card.id }),
        }))

        continue
      }

      if (!reply || !runs || !mayStart({ reply })) {
        continue
      }

      sending.add(card.id)
      // Reconcile can run while a writer is open; sends begin after that transaction commits.
      setImmediate(() => {
        const current = loadTitan({ titanId }).state.cards[card.id]
        const queued = current?.replies?.find(saved => saved.id === reply.id)

        if (!current || !queued || !waitingCardInput({ reply: queued })) {
          sending.delete(card.id)

          return
        }

        background({
          name: 'card.send',
          context: {
            titanId,
            taskId: card.id,
          },
          run: () => deliver({
            card: current,
            reply: queued,
          }),
        })
      })
    }

    started = true
  }

  return { reconcile }
}
