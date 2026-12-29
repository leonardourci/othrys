import { readEvents } from '#store/event-log.ts'
import { randomUUID } from 'node:crypto'
import { cardStatus } from '#tasks/card-status.ts'
import { withAsyncRegistryLock } from '#store/storage.ts'
import { abortTask } from '#workers/task-runtime.ts'
import { findCard } from '#tasks/push-rules.ts'
import type { Host, Live } from '#workers/hosting/host-types.ts'
import { loadTitan } from '#store/store.ts'
import type { TitanState } from '#store/model.ts'
import type { Writer } from '#store/writer.ts'
import { applyDecision } from '#store/decision.ts'
import { titanEvent } from '#titan/titan.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import type { Card } from '#tasks/model.ts'
import { mayRun, projectPause, runBlocker, scopeIncludes, stoppedByLimit, waitsForQuota, workToResume } from './gate.ts'
import { stoppedOnRequest } from '#workers/activity.ts'
import { changePause, recordPause } from './change.ts'
import { workTakenUp } from './taken-up.ts'
import { pendingSteering } from '#messages/steering.ts'
import { sendToAllowedAccount } from '#messages/reply.ts'
import { endAccountTry, quietlyTryAccount, quietTryDue, tryAccount } from '#accounts/account-waits.ts'
import { OTHRYS_ACTOR, ownerActor, triesAtOnce } from '#titan/actors.ts'
import { unreadSettings } from '#settings/file.ts'
import { titanNotice } from '#titan/settings-notice.ts'
import { titanAgent } from '#titan/agent-choice.ts'
import { effectiveDispatch } from '#accounts/dispatch-config.ts'
import { titanDelivery } from '#titan/titan.ts'
import { queuedTitanMessages } from '#messages/queue/state.ts'
import { heldByCompaction, titanInputDispatched, untakenInputs } from '#messages/received.ts'
import { leaveWorkToAccount, markQuotaWaiting } from '#accounts/quota-observation.ts'
import { accountWait } from '#accounts/quota-state.ts'
import { CONTINUE_STOPPED_WORK } from '#workers/worker-brief.ts'
import { createWakeLine, WAKE_ORDER } from '#workers/wake-line.ts'
import { taskLimit } from '#titan/limit.ts'
import { background } from '#app/background.ts'
import type { AgentRef } from '#workers/model.ts'

const RESUME_DETAIL_CHARS = 160
const UNREAD_SETTINGS_PAUSE_PREFIX = 'settings:'
const commandInput = ({ text }: { text: string }) => text.trimStart().startsWith('/')

export function createPauseControl({
  titanId,
  live,
  queuedTitan,
  write,
  host,
  stopHelper,
  trackedTools,
  interrupt,
}: {
  titanId: string
  live: Map<string, Live>
  queuedTitan: Set<string>
  write<T>({ fn }: { fn: ({ writer }: { writer: Writer }) => T }): Promise<T>
  host(): Host
  stopHelper(): void
  trackedTools(): Set<string>
  interrupt({
    writer,
    agent,
    note,
  }: {
    writer: Writer
    agent: AgentRef
    note: string
  }): void
}) {
  const pausedStops = new Set<string>()
  const quotaResumes = new Set<string>()
  const quotaInputs = new Set<string>()
  const wakeLine = createWakeLine({
    retry: () => background({
      name: 'quota.resume',
      context: { titanId },
      run: () => host().reconcile({ state: loadTitan({ titanId }).state }),
    }),
  })

  const workFor = ({
    card,
    processes,
  }: {
    card: Card
    processes: Set<string>
  }) => {
    const entries = [...live.values()].filter(entry => entry.task === card.id)
    const background = entries.flatMap(entry => {
      const work = entry.session?.snapshot().work.background

      return work?.knowledge === 'known' ? work.tasks.map(job => `${job.type} (${job.id})`) : []
    })
    const active = entries.some(entry => entry.activity === 'working')
    const orphanedTools = !entries.length && processes.has(card.id)

    return active || background.length || orphanedTools ? {
      task: card.id,
      jobs: [
        ...background,
        ...entries.flatMap(entry => [...entry.toolNames.values()]),
      ],
    } : undefined
  }

  const enforceNow = async () => {
    const state = loadTitan({ titanId }).state
    const processes = trackedTools()

    for (const card of Object.values(state.cards)) {
      const pause = runBlocker({
        state,
        card,
      })
      const hasSession = [...live.values()].some(entry => entry.task === card.id)
      const tracked = hasSession || processes.has(card.id)
      const onlyItsAccountIsOut = pause?.account !== undefined && !stoppedByLimit({ card })

      if (!pause || onlyItsAccountIsOut || !tracked || pausedStops.has(card.id)) {
        continue
      }

      pausedStops.add(card.id)

      try {
        const work = workFor({
          card,
          processes,
        })

        if (work && card.interruptedWork?.id !== pause.id) {
          await write({
            fn: ({ writer }) => applyDecision({
              writer,
              decision: titanEvent({
                state: writer.state,
                cardId: card.id,
                meta: {
                  at: new Date().toISOString(),
                  actor: 'othrys',
                  id: `${pause.id}:interrupted:${card.id}`,
                },
                change: {
                  type: 'task.pause-interrupted',
                  data: {
                    pause: pause.id,
                    jobs: work.jobs,
                  },
                },
              }),
            }),
          })
        }

        const current = loadTitan({ titanId }).state

        if (mayRun({
          state: current,
          card: current.cards[card.id],
        })) {
          continue
        }

        if (card.id === TITAN_CARD && pause.account) {
          await write({
            fn: ({ writer }) => markQuotaWaiting({
              writer,
              inputs: [...live.values()].filter(entry => entry.task === TITAN_CARD)
                .flatMap(entry => untakenInputs({ entry })),
            }),
          })
        }

        abortTask({ task: card.id })
        await host().release({
          task: card.id,
          permanent: true,
        })
      } finally {
        pausedStops.delete(card.id)
      }
    }
  }

  const wakeOrder = ({
    state,
    card,
  }: {
    state: TitanState
    card: Card
  }) => {
    if (pendingSteering({ card }).some(message => triesAtOnce({ actor: message.source }))) {
      return WAKE_ORDER.asked
    }

    const { accounts = Object.keys(effectiveDispatch().accounts) } = taskLimit({
      titanId,
      state,
      card,
      folder: card.agent?.cwd,
    })
    const hasAnother = accounts.some(name => name !== card.agent?.account)

    return hasAnother ? WAKE_ORDER.rest : WAKE_ORDER.onlyAccount
  }

  const reportNotRestarted = async ({
    card,
    error,
  }: {
    card: Card
    error: unknown
  }): Promise<string> => {
    const reason = error instanceof Error ? error.message : String(error)
    endAccountTry({
      account: card.agent?.account,
      titanId,
      task: card.id,
    })
    await write({
      fn: ({ writer }) => {
        if (card.agent) {
          interrupt({
            writer,
            agent: card.agent,
            note: `Could not go on with the stopped work: ${reason}. Send a message to try again.`,
          })
        }
      },
    })

    return `${card.id} (${reason})`
  }

  const resumeWorkers = async ({
    input,
    quotaOnly = false,
  }: {
    input?: string
    quotaOnly?: boolean
  }) => {
    const restarted: string[] = []
    const notRestarted: string[] = []

    const interrupted = Object.values(loadTitan({ titanId }).state.cards)
      .filter(card => card.id !== TITAN_CARD && card.interruptedWork)

    for (const { id } of interrupted) {
      const state = loadTitan({ titanId }).state
      const card = state.cards[id]!
      const work = card.interruptedWork
      const running = [...live.values()].some(entry => entry.task === card.id && entry.activity === 'working')
      const key = `${work?.id}:${card.id}`
      const paused = !mayRun({
        state,
        card,
        account: null,
      })
      const skipsQuotaResume = quotaOnly && (running || !stoppedByLimit({ card }))

      if (!work || paused || skipsQuotaResume) {
        continue
      }

      const refused = quotaOnly && accountWait({
        waits: state.accountWaits,
        account: card.agent?.account,
        model: card.settings?.model,
      }) !== undefined
      const inputId = `${work.id}:pause-resume:${card.id}${refused ? `:${Date.now()}` : ''}`

      const mayWake = () => wakeLine.mayWake({
        id: key,
        order: wakeOrder({
          state,
          card,
        }),
      })

      if (refused) {
        quotaResumes.delete(key)
        const account = card.agent?.account
        const continues = workToResume({ card }) !== undefined
        const due = continues && account !== undefined && quietTryDue({ account })
        const trying = due && mayWake() && tryAccount({
          account,
          model: card.settings?.model,
          titanId,
          task: card.id,
          inputs: [inputId],
        })

        if (!trying) {
          continue
        }
      } else if (quotaOnly && quotaResumes.has(key)) {
        continue
      }

      const blocker = refused ? undefined : runBlocker({
        state,
        card,
      })

      if (blocker) {
        await write({
          fn: ({ writer }) => leaveWorkToAccount({
            writer,
            card: writer.state.cards[card.id]!,
            id: blocker.id,
          }),
        })

        continue
      }

      const queued = card.replies?.some(reply => reply.worker && reply.state === 'queued')
      const steering = stoppedOnRequest({ card }) ? undefined : pendingSteering({ card })[0]

      if (!workToResume({ card })) {
        await write({
          fn: ({ writer }) => workTakenUp({
            writer,
            card: card.id,
            pause: work.id,
          }),
        })

        if (!queued && !steering) {
          continue
        }
      }

      if (card.id !== input && !queued) {
        if (quotaOnly && !refused && !mayWake()) {
          continue
        }

        if (quotaOnly) {
          quotaResumes.add(key)
        }

        try {
          const moved = await sendToAllowedAccount({
            titanId,
            request: {
              card: card.id,
              text: CONTINUE_STOPPED_WORK,
              id: inputId,
            },
            meta: {
              actor: 'othrys',
              at: new Date().toISOString(),
            },
          })

          if (!moved) {
            await host().send({
              card: card.id,
              actor: 'othrys',
              text: steering ? '' : CONTINUE_STOPPED_WORK,
              steering: steering?.id,
              inputId,
            })
          }
        } catch (error) {
          notRestarted.push(await reportNotRestarted({
            card,
            error,
          }))

          continue
        }
      }

      restarted.push(card.id)
    }

    return {
      restarted,
      notRestarted,
    }
  }

  const pauseNow = async ({
    scope,
    resume,
    meta,
    ask,
    message,
    sourceTitan = titanId,
    input,
    ifPaused,
    automaticSettingsResume = false,
  }: Parameters<Host['pause']>[0] & {
    automaticSettingsResume?: boolean
  }): ReturnType<Host['pause']> => {
    const state = loadTitan({ titanId }).state

    let currentPause = state.pause

    if ('task' in scope) {
      const card = findCard({
        state,
        ref: scope.task,
      })
      scope = { task: card.id }
      currentPause = card.pause
    }

    if (ifPaused !== undefined && currentPause?.id !== ifPaused) {
      return { event: 'none: pause changed' }
    }

    if (meta.id && state.eventIds[meta.id] !== undefined) {
      return { event: 'none: duplicate' }
    }

    meta = {
      ...meta,
      id: meta.id ?? randomUUID(),
    }

    const inScope = ({ card }: { card: Card }) => scopeIncludes({
      scope,
      card,
    })
    const processes = trackedTools()
    const stopped = Object.values(state.cards).flatMap(card => {
      if (!inScope({ card }) || card.agent?.host !== 'othrys') {
        return []
      }

      const work = workFor({
        card,
        processes,
      })

      return work ? [work] : []
    })
    await write({
      fn: ({ writer }) => (automaticSettingsResume ? recordPause : changePause)({
        writer,
        scope,
        resume,
        meta,
        ask,
        message,
        sourceState: loadTitan({ titanId: sourceTitan }).state,
        stopped: resume ? [] : stopped,
      }),
    })

    if (!resume) {
      stopHelper()

      const affected = Object.values(state.cards).filter(card => inScope({ card }))

      for (const card of affected) {
        abortTask({ task: card.id })
      }

      await Promise.all(affected.map(card => host().release({
        task: card.id,
        permanent: true,
      })))

      return { paused: scope }
    }

    let previousPause = state.pause

    if ('task' in scope) {
      previousPause = state.cards[scope.task]?.pause
    } else if ('project' in scope) {
      previousPause = projectPause({
        pauses: state.projectPauses,
        project: scope.project,
      })
    }

    const pauseId = previousPause?.id
    let triesTitan = false
    const triedAccounts = new Set<string>()

    if (ownerActor({ actor: meta.actor }) && !meta.actor.startsWith('agent:')) {
      const cards = Object.values(loadTitan({ titanId }).state.cards)
        .filter(card => inScope({ card }))

      for (const card of cards) {
        if (!mayRun({
          state: loadTitan({ titanId }).state,
          card,
          account: null,
        })) {
          continue
        }

        const queued = card.replies?.find(reply => reply.worker && reply.state === 'queued')
        const steering = stoppedOnRequest({ card }) ? undefined : pendingSteering({ card })[0]
        const work = workToResume({ card })

        if (card.id !== TITAN_CARD && !work && !queued && !steering) {
          continue
        }

        const retry = queued?.id ?? steering?.id ?? `${work?.id}:pause-resume:${card.id}`
        const candidate = card.id === TITAN_CARD ? titanAgent({ state }) : undefined
        const account = candidate?.account ?? card.agent?.account
        const trying = account !== undefined && !triedAccounts.has(account) && tryAccount({
          account,
          model: candidate?.model ?? card.settings?.model,
          titanId,
          task: card.id,
          inputs: [card.id === TITAN_CARD ? `${meta.id}:resume-summary` : retry],
        })

        if (trying) {
          triedAccounts.add(account)
        }

        if (card.id === TITAN_CARD && trying) {
          triesTitan = true
        }
      }
    }

    const after = pauseId ? state.eventIds[pauseId] : undefined
    const changes = after === undefined ? [] : readEvents({
      titanId,
      after,
      types: [
        'task.worker-line',
        'task.created',
        'task.edited',
        'card.outcome',
        'card.linked',
        'card.replied',
      ],
    })
    const changed = [...new Set(changes.map(event => event.cardId))]
      .flatMap(id => {
        const card = state.cards[id]

        if (!card || !inScope({ card }) || card.id === TITAN_CARD) {
          return []
        }

        const latest = card.workerLog?.latest
        const status = cardStatus({
          card,
          cards: state.cards,
          sessions: state.sessions,
        })
        const detail = latest ? `${latest.code}: ${latest.text.slice(
          0,
          RESUME_DETAIL_CHARS,
        )}` : status.text

        return [`- ${card.title}: ${detail}`]
      })
    const recap = changed.length ? `Changes recorded while paused:\n${changed.join('\n')}` : 'No task changes were recorded while paused.'
    const {
      restarted,
      notRestarted,
    } = await resumeWorkers({ input })
    const workers = restarted.length ? restarted.join(', ') : 'none'
    const failures = notRestarted.length ? ` Not restarted: ${notRestarted.join(', ')}.` : ''
    const summary = `Work resumed. Restarted workers: ${workers}.${failures}\n${recap}`

    const workersTouched = restarted.length > 0 || notRestarted.length > 0
    const titanStopped = state.pause || state.cards[TITAN_CARD]?.interruptedWork
    const notifyTitan = input !== TITAN_CARD && mayRun({ state: loadTitan({ titanId }).state })
      && (titanStopped || workersTouched || triesTitan)

    if (notifyTitan) {
      await host().titan({
        id: `${meta.id}:resume-summary`,
        actor: 'othrys',
        text: `<othrys-wake>${summary}</othrys-wake>`,
      })
    }

    return {
      resumed: scope,
      restarted,
      summary,
    }
  }

  const pause: Host['pause'] = ({ ...input }) => withAsyncRegistryLock({ fn: () => pauseNow(input) })
  const enforce = () => withAsyncRegistryLock({ fn: enforceNow })

  const holdForSettings = () => withAsyncRegistryLock({
    fn: async () => {
      const unread = unreadSettings()
      const {
        pause,
        sessions = {},
      } = loadTitan({ titanId }).state
      const stoppedByOwner = pause && !pause.id.startsWith(UNREAD_SETTINGS_PAUSE_PREFIX)

      if (!unread || pause?.reason === unread) {
        return
      }

      const at = new Date().toISOString()
      const id = `${UNREAD_SETTINGS_PAUSE_PREFIX}${at}`

      if (stoppedByOwner) {
        await titanNotice({
          titanId,
          id: `${id}:reason`,
          at,
          text: unread,
          multiline: true,
        })

        return
      }

      const cut = Object.values(sessions).filter(session => session.agent.host === 'othrys'
        && (session.sessionActivity ?? session.activity) === 'working')
      await write({
        fn: ({ writer }) => recordPause({
          writer,
          scope: { titan: true },
          resume: false,
          meta: {
            id,
            at,
            actor: OTHRYS_ACTOR,
            reason: unread,
          },
          stopped: cut.flatMap(({ taskId }) => taskId ? [
            {
              task: taskId,
              jobs: [],
            },
          ] : []),
        }),
      })
      await titanNotice({
        titanId,
        id: `${id}:reason`,
        at,
        text: unread,
        multiline: true,
      })
    },
  })

  const followSettings = () => withAsyncRegistryLock({
    fn: async () => {
      const { pause } = loadTitan({ titanId }).state

      if (!pause?.id.startsWith(UNREAD_SETTINGS_PAUSE_PREFIX) || unreadSettings()) {
        return
      }

      await pauseNow({
        scope: { titan: true },
        resume: true,
        meta: {
          id: `${pause.id}:resume`,
          at: new Date().toISOString(),
          actor: OTHRYS_ACTOR,
        },
        automaticSettingsResume: true,
      })
    },
  })

  return {
    pause,
    enforce,
    holdForSettings,
    followSettings,
    resumeQuota: async () => {
      await resumeWorkers({ quotaOnly: true })
      const state = loadTitan({ titanId }).state
      const titan = state.cards[TITAN_CARD]
      const candidate = titanAgent({ state })
      const work = titan?.interruptedWork
      const interrupted = stoppedByLimit({ card: titan })
      const held = heldByCompaction({ state })
      const ownerQueueOrder = queuedTitanMessages({ state }).map(message => message.id)
      const pending = (state.titanMessages ?? []).filter(message => waitsForQuota({ message })
        && !held.has(message.id) && !quotaInputs.has(message.id))
        .toSorted((
          a,
          b,
        ) => ownerQueueOrder.indexOf(a.id) - ownerQueueOrder.indexOf(b.id))
      const paused = !mayRun({
        state,
        card: titan,
        account: null,
      })

      if (paused || !pending.length && !interrupted) {
        return
      }

      const refused = accountWait({
        waits: state.accountWaits,
        account: candidate.account,
        model: candidate.model,
      }) !== undefined
      const resumeId = `${work?.id}:pause-resume:${TITAN_CARD}${refused ? `:${Date.now()}` : ''}`

      if (refused) {
        const busy = queuedTitan.size > 0 || [...live.values()]
          .some(entry => entry.task === TITAN_CARD && entry.activity === 'working')
        const trying = !busy && quietlyTryAccount({
          account: candidate.account,
          model: candidate.model,
          titanId,
          task: TITAN_CARD,
          inputs: [
            resumeId,
            ...pending.map(message => message.id),
          ],
        })

        if (!trying) {
          return
        }

        quotaResumes.delete(work?.id ?? '')
      }

      if (pending.length) {
        const claimed = await write({
          fn: ({ writer }) => {
            const running = [...live.values()].some(entry => entry.task === TITAN_CARD && entry.activity === 'working')

            if (queuedTitan.size || running || !mayRun({
              state: loadTitan({ titanId }).state,
              card: writer.state.cards[TITAN_CARD],
              account: candidate.account,
              model: candidate.model,
            })) {
              return []
            }

            return pending.flatMap(message => {
              const current = writer.state.titanMessages?.find(saved => saved.id === message.id)

              if (!current || !waitsForQuota({ message: current })
                || quotaInputs.has(current.id) || current.attempt !== message.attempt) {
                return []
              }

              if (titanInputDispatched({
                state: writer.state,
                message: current,
              })) {
                applyDecision({
                  writer,
                  decision: titanEvent({
                    state: writer.state,
                    cardId: TITAN_CARD,
                    meta: {
                      actor: 'othrys',
                      at: new Date().toISOString(),
                    },
                    change: {
                      type: 'titan.input',
                      data: {
                        message: current.id,
                        state: 'retrying',
                      },
                    },
                  }),
                })
              }

              quotaInputs.add(current.id)

              return [current]
            })
          },
        })
        const batches: typeof claimed[] = []

        for (const message of claimed) {
          const previous = batches.at(-1)
          const command = commandInput({ text: message.text })
          const previousCommand = previous && commandInput({ text: previous[0]!.text })

          if (previous && !command && !previousCommand) {
            previous.push(message)
          } else {
            batches.push([message])
          }
        }

        try {
          for (const batch of batches) {
            const first = batch[0]!
            await host().titan({
              id: first.id,
              actor: first.actor,
              text: batch.map(message => titanDelivery({ message })).join('\n\n'),
              carried: batch.slice(1).map(message => message.id),
            })
          }
        } finally {
          for (const message of claimed) {
            quotaInputs.delete(message.id)
          }
        }

        return
      }

      if (work && interrupted && !quotaResumes.has(work.id)) {
        quotaResumes.add(work.id)
        await host().titan({
          id: resumeId,
          actor: 'othrys',
          text: 'Read the current state and continue the work that was waiting.',
        })
      }
    },
  }
}
