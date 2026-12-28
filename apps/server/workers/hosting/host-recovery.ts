import { agentText } from '#chat/comment-message.ts'
import { mayRun } from '#pauses/gate.ts'
import { dropOldLimitMarks } from '#pauses/taken-up.ts'
import { startupPhase } from '#diagnostics/startup.ts'
import { restoreSessionActivity } from '#workers/session-recovery.ts'
import { handoffPending, recoverHandoffs } from '#workers/handoff-checkout.ts'
import type { createCutTurns, CutTurn } from '#workers/cut-turns.ts'
import { writtenDown } from '#workers/lost-input.ts'
import { applyDecision } from '#store/decision.ts'
import { background } from '#app/background.ts'
import { log } from '#diagnostics/diagnostics.ts'
import type { Host, Live } from './host-types.ts'
import { loadTitan } from '#store/store.ts'
import type { Writer } from '#store/writer.ts'
import { decideSessionFacts, staleChildSessions } from '#workers/session-facts.ts'
import { titanDelivery, titanEvent, othrysRunsTitan } from '#titan/titan.ts'
import { undeliveredMessagesSince } from '#messages/chat-queue.ts'
import { othrysCommand } from '#messages/queue/state.ts'
import { COMPACTION_CUT_BY_RESTART, unfinishedAutomaticPass } from '#memory/automatic-inscribe.ts'
import { automaticCompactionPass } from '#memory/names.ts'
import { inscribeCompactCommand } from '#memory/inscribe-compact.ts'
import { heldByCompaction, receivedTexts } from '#messages/received.ts'
import { activeCompaction } from '#agents/compaction/state.ts'
import type { Compaction } from '#agents/compaction/model.ts'
import { sessionId } from '#workers/session-attachments.ts'
import { stoppedOnRequest } from '#workers/activity.ts'
import type { createTakeOver } from '#workers/take-over.ts'
import type { Card } from '#tasks/model.ts'
import type { TitanMessage } from '#titan/model.ts'
import { ownerActor } from '#titan/actors.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { operationEvent, type createTitanOperations, type createTitanOutage } from '#titan/operations.ts'
import type { createWakeQueue } from '#titan/wake-queue.ts'
import type { createRoutineHelper } from '#routine-helper/runner.ts'
import { liveTask, taskDone } from '#tasks/select.ts'
import type { upgradeQueue } from '#upgrade/queue.ts'
import { upgradeNoticesFor, upgradeNoticePosted } from '#changelog/last-start.ts'
import { titanNotice } from '#titan/settings-notice.ts'
import { clearTitanRestartNotice, restartNoticeForTitan, restartNoticeText } from '#upgrade/restart-notice.ts'
import type { trackChildren } from '#agents/children.ts'
import type { createCompactionControl } from '#agents/compaction/control.ts'
import { recordCompaction } from '#agents/compaction/record.ts'
import { keepProvenQuotaWaits } from '#accounts/quota-observation.ts'
import { closedTask, toolApplicationReady } from '#workers/host.ts'
import type { createHostedDelivery } from '#messages/hosted-delivery.ts'
import { waitingCardInput } from '#workers/model.ts'
import { decideReply } from '#messages/reply-rules.ts'
import { pendingSteering, steeringHeld } from '#messages/steering.ts'
import { closeSteering } from '#workers/stop-inputs.ts'
import { sweepTaskProcesses } from '#workers/task-runtime.ts'

// Startup recovery after the server stopped: what each owner left running is ended, resumed or woken, in this order.
export function createHostRecovery({
  titanId,
  live,
  children,
  upgrades,
  at,
  write,
  note,
  closeCutTurn,
  resumeCutTurn,
  takenOver,
  directReply,
  endOperation,
  send,
  helper,
  releaseCompact,
  planRetry,
  startWakes,
  host,
}: {
  titanId: string
  live: Map<string, Live>
  children: ReturnType<typeof trackChildren>
  upgrades: ReturnType<typeof upgradeQueue>
  at(): string
  write<T>({ fn }: { fn: ({ writer }: { writer: Writer }) => T }): Promise<T>
  note({ fn }: { fn: ({ writer }: { writer: Writer }) => void }): Promise<void>
  takenOver: ReturnType<typeof createTakeOver>
  directReply: ReturnType<typeof createHostedDelivery>['directReply']
  endOperation: ReturnType<typeof createTitanOperations>['endOperation']
  send: ReturnType<typeof createHostedDelivery>['send']
  helper: ReturnType<typeof createRoutineHelper>
  releaseCompact: ReturnType<typeof createCompactionControl>['releaseCompact']
  planRetry: ReturnType<typeof createTitanOutage>['planRetry']
  startWakes: ReturnType<typeof createWakeQueue>['startWakes']
  host(): Host
} & Pick<ReturnType<typeof createCutTurns>, 'closeCutTurn' | 'resumeCutTurn'>) {
  let fenced = true

  const withdrawLegacyAgentChange = async ({ recapAfter }: { recapAfter?: number }) => {
    const state = loadTitan({ titanId }).state
    const change = state.titanAgentChange

    if (!change) {
      return
    }

    const changeAfter = (state.eventIds[change.id] ?? 1) - 1
    const carriedByRecap = ({ message }: { message: TitanMessage }) => recapAfter !== undefined
      && (state.eventIds[message.id] ?? 0) > recapAfter
    const held = undeliveredMessagesSince({
      state,
      after: changeAfter,
    }).filter(message => ownerActor({ actor: message.actor }) && !carriedByRecap({ message }))
    await write({
      fn: ({ writer }) => applyDecision({
        writer,
        decision: titanEvent({
          state: writer.state,
          cardId: TITAN_CARD,
          meta: {
            at: at(),
            actor: 'othrys',
          },
          change: {
            type: 'titan.agent-change',
            data: {
              ...change,
              state: 'cancelled',
            },
          },
        }),
      }),
    })

    for (const message of held) {
      background({
        name: 'Titan held message',
        run: () => host().titan({
          id: message.id,
          text: titanDelivery({ message }),
          actor: message.actor,
        }),
      })
    }
  }

  const recoverRestartNotice = async () => {
    const notice = restartNoticeForTitan({ titanId })

    if (!notice) {
      return
    }

    let delivered = true

    for (const task of notice.tasks) {
      const card = loadTitan({ titanId }).state.cards[task]

      if (!card || !liveTask({ card }) || closedTask({ card }) || card.agent?.host !== 'othrys'
        || live.has(sessionId({ agent: card.agent }))) {
        continue
      }

      try {
        await send({
          card: task,
          text: restartNoticeText({ at: notice.at }),
          actor: 'othrys',
          inputId: `upgrade-restart:${notice.at}:${task}`,
        })
      } catch (error) {
        delivered = false
        log({
          level: 'error',
          operation: 'restart notice',
          error,
          titanId,
          taskId: task,
        })
      }
    }

    if (delivered) {
      clearTitanRestartNotice({
        titanId,
        at: notice.at,
      })
    }
  }

  // KEEP: A reply still queued for an Othrys-hosted card went the Othrys route; a card send not yet handed to a session stays queued for its own reconcile.
  const unsettledReplies = ({ card }: { card: Card }) => {
    const { agent } = card

    if (agent?.host !== 'othrys') {
      return []
    }

    const session = sessionId({ agent })
    const held = new Set([
      ...(card.steering ?? []).flatMap(message => message.reply ? [message.reply] : []),
      ...(card.compaction?.inputs ?? []).map(input => input.id),
    ])

    const unsettled = (card.replies ?? [])
      .filter(reply => reply.state === 'queued' && !held.has(reply.id) && !waitingCardInput({ reply }))
      .map(({
        id,
        worker,
        text,
      }) => ({
        id,
        text,
        // KEEP: Only a record that names this session shows that the message was on its way to it.
        onItsWay: worker?.session === session,
        handedAt: worker?.session === session ? worker.handedAt : undefined,
        heldByRunner: takenOver.has({
          session,
          input: id,
        }),
      }))
    const sent = unsettled.flatMap(({
      id,
      text,
      handedAt,
      heldByRunner,
    }) => heldByRunner === undefined && handedAt && text ? [
      {
        id,
        text: agentText({ text }),
        at: handedAt,
      },
    ] : [])
    const arrived = writtenDown({
      agent,
      sent,
      confirmed: [
        ...(card.replies ?? []).map(({
          text,
          received,
        }) => ({
          text: text && agentText({ text }),
          at: received,
        })),
        ...(card.steering ?? []).map(({
          text,
          ack,
        }) => ({
          text,
          at: ack?.at,
        })),
      ].flatMap(({
        text,
        at,
      }) => text && at ? [
        {
          text,
          at,
        },
      ] : []),
    })

    return unsettled.map(({
      id,
      onItsWay,
      handedAt,
      heldByRunner,
    }) => {
      const checked = arrived !== undefined && sent.some(message => message.id === id)
      const written = checked ? arrived.has(id) : undefined
      const reached = heldByRunner ?? written

      return {
        id,
        reached,
        written,
        handedAt,
        lost: reached === false && onItsWay && !stoppedOnRequest({ card }),
      }
    })
  }

  // KEEP: The last Othrys saved these as sent, but stopped before Titan's agent got them.
  const handOverAgain = async ({
    through,
    messagesInResume,
  }: {
    through: number
    messagesInResume: string[]
  }) => {
    const state = loadTitan({ titanId }).state
    const agent = state.cards[TITAN_CARD]?.agent

    if (agent && agent.host !== 'othrys') {
      return
    }

    const held = heldByCompaction({ state })
    const unconfirmed = (state.titanMessages ?? []).filter(message => {
      const settled = message.received || message.stopped || message.failure
        || message.queued || message.quotaWaiting || held.has(message.id)
        || othrysCommand(message) || inscribeCompactCommand(message)
      const arrivedLater = (state.eventIds[message.id] ?? Infinity) > through

      const named = messagesInResume.includes(message.id)

      return message.awaitsReceipt && !settled && !arrivedLater && !named
    })

    if (!unconfirmed.length) {
      return
    }

    const heldByRunner = ({ message }: { message: TitanMessage }) => agent && takenOver.has({
      session: sessionId({ agent }),
      input: message.id,
    })
    const unanswered = unconfirmed.filter(message => !heldByRunner({ message }))
    const written = agent && writtenDown({
      agent,
      sent: unanswered.filter(message => heldByRunner({ message }) === undefined),
      confirmed: receivedTexts({ messages: state.titanMessages }),
    })
    const arrived = unanswered.filter(({ id }) => written?.has(id))
    // KEEP: No turn with this message was cut, so one that nobody can tell about most likely never left Othrys.
    const missing = unanswered.filter(message => !arrived.includes(message))

    await write({
      fn: ({ writer }) => {
        const settle = ({ change }: { change: Parameters<typeof titanEvent>[0]['change'] }) => applyDecision({
          writer,
          decision: titanEvent({
            state: writer.state,
            cardId: TITAN_CARD,
            meta: {
              at: at(),
              actor: 'othrys',
            },
            change,
          }),
        })

        for (const { id } of arrived) {
          settle({
            change: {
              type: 'titan.received',
              data: {
                message: id,
                at: at(),
              },
            },
          })
        }

        for (const { id } of missing) {
          settle({
            change: {
              type: 'titan.input',
              data: {
                message: id,
                state: 'retrying',
              },
            },
          })
        }
      },
    })

    for (const message of missing) {
      background({
        name: 'Titan message handed over again',
        run: () => host().titan({
          id: message.id,
          text: titanDelivery({ message }),
          actor: message.actor,
        }),
      })
    }
  }

  const postUpgradeNotices = async () => {
    for (const notice of upgradeNoticesFor({ titanId })) {
      await titanNotice({
        titanId,
        id: notice.id,
        at: at(),
        text: notice.text,
        multiline: true,
      })
      upgradeNoticePosted({
        titanId,
        id: notice.id,
      })
    }
  }

  const recover: Host['recover'] = async () => {
    const found = loadTitan({ titanId }).state
    // KEEP: What came after a stop of Titan began reaches it with the recap of that stop.
    const beforeAnyStop = found.titanOperation?.seq ?? found.seq
    await write({
      fn: ({ writer }) => {
        keepProvenQuotaWaits({ writer })
        dropOldLimitMarks({ writer })

        if (writer.state.wakeItemsVersion === 1) {
          return
        }

        applyDecision({
          writer,
          decision: titanEvent({
            state: writer.state,
            cardId: TITAN_CARD,
            meta: {
              actor: 'migration',
              at: at(),
            },
            change: {
              type: 'titan.wakes-migrated',
              data: {},
            },
          }),
        })
      },
    })
    await takenOver.takeOver()
    await restoreSessionActivity({
      titanId,
      live,
    })
    // A session whose earlier processes could not be stopped is left interrupted rather than run twice.
    fenced = false
    fenced = await children.sweep()
    fenced = await sweepTaskProcesses({
      titanId,
      state: loadTitan({ titanId }).state,
    }) && fenced
    await upgrades.recover()

    try {
      await postUpgradeNotices()
    } catch (error) {
      log({
        level: 'error',
        operation: 'upgrade notice',
        error,
        titanId,
      })
    }

    if (fenced) {
      await recoverHandoffs({ titanId })
    }

    // No stop outlives the server: an upgrade or restart the step above did not end, or a compaction of Titan
    // the stop cut, ends here, and Titan gets the recap and its queue.
    const automaticPass = unfinishedAutomaticPass({ titanId })
    const sessionStillRunsPass = automaticPass !== undefined && live.has(automaticPass.session)
      && !takenOver.neverStarted({ session: automaticPass.session })
    const survivingPass = sessionStillRunsPass ? automaticPass.id : undefined
    await note({
      fn: ({ writer }) => {
        for (const pass of writer.state.historyMilestones ?? []) {
          if (pass.state === 'started' && pass.id !== survivingPass
            && (pass.kind === 'inscribe' || pass.blocking === false)) {
            applyDecision({
              writer,
              decision: operationEvent({
                state: writer.state,
                meta: {
                  at: at(),
                  actor: 'othrys',
                },
                operation: {
                  id: pass.id,
                  kind: pass.kind,
                  through: pass.through,
                  historySince: pass.historySince,
                  parent: pass.parent,
                  blocking: pass.blocking,
                  state: 'failed',
                  error: `Othrys restarted during ${pass.kind}`,
                },
              }),
            })
          }
        }
      },
    })

    const {
      titanOperation: cut,
      cards,
    } = loadTitan({ titanId }).state
    const compacting = activeCompaction({ card: cards[TITAN_CARD] })
    // KEEP: An automatic compaction that never reached the runner's agent is cut too; nothing else would end it.
    const compactionCut = ({ operation }: { operation: Compaction }) => !live.has(operation.session)
      || (automaticCompactionPass({ id: operation.id }) !== undefined
        && takenOver.neverStarted({ session: operation.session }))
    const compactsOn = cut?.kind === 'compaction' && compacting !== undefined
      && !compactionCut({ operation: compacting })

    if (cut && !compactsOn) {
      endOperation({
        id: cut.id,
        error: `Othrys restarted during the ${cut.kind}`,
      })
    }

    await withdrawLegacyAgentChange({ recapAfter: cut?.seq })

    const cutTurns: CutTurn[] = []
    const cutCompactions = new Set<string>()
    await write({
      fn: ({ writer }) => {
        for (const card of Object.values(writer.state.cards)) {
          const operation = card.compaction?.operations.findLast(operation => operation.state === 'running')

          if (operation && compactionCut({ operation })) {
            if (operation.trigger === 'manual') {
              cutCompactions.add(operation.session)
            }

            recordCompaction({
              writer,
              card: card.id,
              at: at(),
              change: {
                kind: 'status',
                operation: {
                  ...operation,
                  state: 'failed',
                  endedAt: at(),
                  error: COMPACTION_CUT_BY_RESTART,
                },
              },
            })
          }
        }

        for (const session of Object.values(writer.state.sessions ?? {})) {
          const wasWorking = (session.sessionActivity ?? session.activity) === 'working'

          const task = session.taskId ? writer.state.cards[session.taskId] : undefined
          const lost = task ? unsettledReplies({ card: task }).filter(reply => reply.lost) : []
          const startsNow = lost.length > 0
          const beganWithLost = lost.some(({ handedAt }) => handedAt !== undefined
            && session.turnStartedAt !== undefined && handedAt <= session.turnStartedAt)
          const goesOn = live.has(session.id)
            && (startsNow || !takenOver.neverStarted({ session: session.id }))

          if (session.agent.host !== 'othrys' || goesOn || !wasWorking) {
            continue
          }

          const waiting = live.get(session.id)

          if (waiting) {
            waiting.activity = 'interrupted'
          }

          const cut = closeCutTurn({
            writer,
            session,
            cause: 'restart',
            resumable: fenced && !cutCompactions.has(session.id) && !beganWithLost,
          })

          if (cut) {
            cutTurns.push(cut)
          }
        }

        for (const child of staleChildSessions({ state: writer.state })) {
          applyDecision({
            writer,
            decision: decideSessionFacts({
              state: writer.state,
              session: child,
              fields: {
                agent: child.agent,
                activity: 'ended',
              },
              meta: {
                at: at(),
                actor: 'othrys',
              },
            }),
          })
        }
      },
    })

    // The phase starts now, so the startup summary counts a resume that runs in the background.
    const prepareResume = ({ cut }: { cut: CutTurn }) => {
      const resumed = startupPhase({
        name: 'session.resume',
        titanId,
        taskId: cut.task,
      })

      return () => resumeCutTurn({ cut }).finally(() => resumed())
    }

    const titanTurn = cutTurns.find(cut => cut.task === TITAN_CARD)

    // Startup never waits on Titan reopening; it resumes on its own and a failure stays on its card.
    if (titanTurn) {
      background({
        name: 'Titan resume',
        context: {
          titanId,
          taskId: TITAN_CARD,
          correlationId: titanTurn.resumeAttemptId,
        },
        run: prepareResume({ cut: titanTurn }),
      })
    }

    for (const cut of cutTurns.filter(cut => cut !== titanTurn)) {
      const resume = prepareResume({ cut })
      await resume()
    }

    try {
      await recoverRestartNotice()
    } catch (error) {
      log({
        level: 'error',
        operation: 'restart notice recovery',
        error,
        titanId,
      })
    }

    for (const card of Object.values(loadTitan({ titanId }).state.cards)) {
      if (card.id !== TITAN_CARD && card.agent?.host === 'othrys' && taskDone({ card })
        && pendingSteering({ card }).length) {
        await note({
          fn: ({ writer }) => {
            const current = writer.state.cards[card.id]

            if (!current || !taskDone({ card: current })) {
              return
            }

            closeSteering({
              writer,
              card: current,
              messages: pendingSteering({ card: current }),
              at: at(),
            })
          },
        })
        continue
      }

      if (!mayRun({
        state: loadTitan({ titanId }).state,
        card,
      }) || card.id === TITAN_CARD || !liveTask({ card }) || card.agent?.host !== 'othrys' || steeringHeld({ card })
        || stoppedOnRequest({ card })
        || handoffPending({
          titanId,
          task: card.id,
        })) {
        continue
      }

      const next = pendingSteering({ card })[0]

      if (!next) {
        continue
      }

      try {
        await send({
          card: card.id,
          text: '',
          actor: 'othrys',
          steering: next.id,
        })
      } catch (error) {
        log({
          level: 'error',
          operation: 'inbox resume',
          error,
          titanId,
          taskId: card.id,
          correlationId: next.id,
        })
      }
    }

    const neverHanded: {
      card: string
      inputId: string
    }[] = []
    const arrived: typeof neverHanded = []

    // KEEP: When neither the runner nor the transcript can tell whether a message arrived, Othrys never sends it again by itself.
    await note({
      fn: ({ writer }) => {
        for (const card of Object.values(writer.state.cards)) {
          for (const {
            id,
            reached,
            written,
            lost,
          } of unsettledReplies({ card })) {
            if (lost) {
              neverHanded.push({
                card: card.id,
                inputId: id,
              })
            }

            if (written) {
              arrived.push({
                card: card.id,
                inputId: id,
              })
            }

            if (lost || reached) {
              continue
            }

            applyDecision({
              writer,
              decision: decideReply({
                state: writer.state,
                ref: card.id,
                data: {
                  reply: id,
                  state: 'delivery_unknown',
                  route: 'othrys',
                  detail: 'Othrys restarted before the agent confirmed this message; send it again if it did not arrive',
                },
                meta: {
                  at: at(),
                  actor: 'othrys',
                  id: `unconfirmed:${id}`,
                },
              }),
            })
          }
        }
      },
    })

    for (const reply of arrived) {
      await directReply({
        ...reply,
        state: 'delivered',
        received: at(),
      })
    }

    for (const reply of neverHanded) {
      await directReply({
        ...reply,
        state: 'failed',
        backInLine: true,
        detail: 'Othrys restarted before it handed this message over; nothing was delivered',
      })
    }

    await handOverAgain({
      through: beforeAnyStop,
      messagesInResume: titanTurn?.messagesInResume ?? [],
    })

    await helper.recover()

    const helperRecords = loadTitan({ titanId }).state.helper

    if (helperRecords && !helperRecords.carried) {
      await write({
        fn: ({ writer }) => applyDecision({
          writer,
          decision: titanEvent({
            state: writer.state,
            cardId: TITAN_CARD,
            meta: {
              at: at(),
              actor: 'othrys',
              id: 'titan.updates-carried',
            },
            change: {
              type: 'titan.updates-carried',
              data: {},
            },
          }),
        }),
      })
    }

    for (const card of Object.values(loadTitan({ titanId }).state.cards)) {
      if (card.compaction?.inputs.length) {
        releaseCompact({ card: card.id })
      }
    }

    const pendingTools = loadTitan({ titanId }).state

    for (const card of Object.values(pendingTools.cards)) {
      if (fenced && toolApplicationReady({
        state: pendingTools,
        card,
      })) {
        host().toolsChanged({ task: card.id })
      }
    }

    // Changes made while the server was stopped wake Titan once it is back.
    const state = loadTitan({ titanId }).state

    if (othrysRunsTitan({ state })) {
      if (state.titanStatus?.state === 'down') {
        planRetry()
      }
    }

    startWakes()
  }

  return {
    recover,
    fenced: () => fenced,
  }
}
