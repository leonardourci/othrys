import { requireNotPaused } from '#pauses/gate.ts'
import { endAccountTry, tryAccount } from '#accounts/account-waits.ts'
import { nativeIdle } from '#agents/native-session.ts'
import { taskChildren, taskController } from './task-runtime.ts'
import { inform } from '#cli/command-notices.ts'
import { decideReply, moveWaitingInputs } from '#messages/reply-rules.ts'
import { requireHandoffAvailable } from './handoff-checkout.ts'
import { realpathSync } from 'node:fs'
import { BROWSER_TOOL, toolNames, writeTools } from '#agents/tools.ts'
import { requireCopyAvailable } from '#projects/copy-lease.ts'
import { transcriptPath } from '#agents/claude.ts'
import { accountEnvironment, dispatchRecord } from '#accounts/dispatch.ts'
import { isFolder } from '#store/folders.ts'
import { WORKER_COMMANDS } from './host.ts'
import { reportReminder } from '#messages/final-report.ts'
import type { AgentRef, AgentSession } from './model.ts'
import type { Presence } from './presence.ts'
import type { HostedSession, Provider } from '#agents/provider.ts'
import { mainAnswers, sessionCommand } from './session-seam.ts'
import { DEFAULT_PROVIDER, PROVIDERS, harnessOf, knownProvider } from '#agents/providers.ts'
import { sessionId, withoutInterrupted, replacedSessionEventId } from './session-attachments.ts'
import { decideSession } from './sessions.ts'
import { startAttached, startSignal } from './running-starts.ts'
import { freeTask } from './start.ts'
import { titanEvent } from '#titan/titan.ts'
import type { Card } from '#tasks/model.ts'
import { decidePush } from '#tasks/push.ts'
import { findCard } from '#tasks/push-rules.ts'
import { taskInstructions } from '#tasks/owner-ask.ts'
import { TitanError } from '#store/errors.ts'
import { applyDecision } from '#store/decision.ts'
import type { Host, Live } from '#workers/hosting/host-types.ts'
import { withWriter, type Writer } from '#store/writer.ts'
import { loadTitan } from '#store/store.ts'
import { createWorkerMemoryContext } from '#memory/worker-context.ts'
import { base } from '#cli/command-meta.ts'

// Starting a worker in Othrys, and continuing an outside Claude Code or Codex session in Othrys.
export function createWorkerStarts({
  titanId,
  live,
  closing,
  trackStart,
  at,
  write,
  changed,
  presence,
  providerOf,
  environment,
  open,
  folderOf,
}: {
  titanId: string
  live: Map<string, Live>
  closing(): boolean
  trackStart(): () => void
  at(): string
  write<T>({ fn }: { fn: ({ writer }: { writer: Writer }) => T }): Promise<T>
  changed(): void
  presence({ session }: { session: AgentSession }): Presence | Promise<Presence>
  providerOf({
    provider,
    taskId,
  }: {
    provider: string
    taskId?: string
  }): Provider
  environment({
    task,
    folder,
    steeringWorker,
  }: {
    task?: string
    folder?: string
    steeringWorker?: string
  }): NodeJS.ProcessEnv
  open({
    card,
    session,
  }: {
    card: Card & { agent: AgentRef }
    session?: HostedSession
  }): Live
  folderOf({ card }: { card: Card & { agent: AgentRef } }): string
}) {
  const starting = new Set<string>()

  const outsideSession = ({
    writer,
    card,
  }: {
    writer: Writer
    card: Card
  }): AgentSession => {
    const agent = card.agent

    if (!agent || !knownProvider({ name: agent.provider })
      || agent.host || agent.agentId) {
      throw new TitanError({
        message: 'Continue in Othrys needs an outside Claude Code or Codex session attached to a task',
        code: 'NO_ROUTE',
      })
    }

    if (card.hidden) {
      inform({
        task: card.id,
        reason: 'Outside session continued on a hidden task',
        clear: `Review the visibility of task ${card.id} in the UI.`,
      })
    }

    const session = writer.state.sessions?.[sessionId({ agent })]

    if (!session || session.taskId !== card.id) {
      throw new TitanError({
        message: 'the session is no longer attached to this task',
        code: 'SESSION_CONFLICT',
      })
    }

    return session
  }

  const noticeOutsidePresence = ({ current }: { current: Presence }) => {
    if (current.state === 'unknown') {
      throw new TitanError({
        message: `cannot confirm the outside session has ended: ${current.detail}`,
        code: 'SESSION_RUNNING',
        help: ['End the outside session, then try Continue in Othrys again'],
      })
    }

    if (current.state === 'present') {
      inform({
        reason: 'Outside session is still present; continuing its saved conversation in Othrys',
        clear: 'Read the task.log session records for both the outside session and its Othrys worker',
      })
    }
  }

  const presenceIdentity = ({ session }: { session: AgentSession }) => JSON.stringify([
    session.id,
    session.terminal,
    session.activity,
    session.sessionActivity,
    session.lastSeen,
  ])

  const probeSession = async ({ session }: { session?: AgentSession }) => {
    if (!session || session.agent.host) {
      return undefined
    }

    const identity = presenceIdentity({ session })
    const current = await presence({ session })

    return ({ session }: { session: AgentSession }) => {
      if (presenceIdentity({ session }) !== identity) {
        throw new TitanError({
          message: 'the session changed while checking its process; retry the action',
          code: 'SESSION_CONFLICT',
        })
      }

      return current
    }
  }

  const startTarget = ({
    writer,
    ref,
    replacement,
    inputId,
    checkedPresence,
  }: {
    writer: Writer
    ref: string
    replacement?: string
    inputId?: string
    checkedPresence?: Awaited<ReturnType<typeof probeSession>>
  }): Card => {
    const target = findCard({
      state: writer.state,
      ref,
    })
    requireHandoffAvailable({
      titanId,
      task: target.id,
    })

    requireCopyAvailable({
      titanId,
      task: target.id,
    })

    if (!replacement) {
      return freeTask({
        state: writer.state,
        ref,
      })
    }

    const card = findCard({
      state: writer.state,
      ref,
    })

    if (card.agent?.host === 'othrys') {
      const queued = !inputId || card.replies?.some(reply => reply.id === inputId && reply.state === 'queued' && reply.worker)
      const current = sessionId({ agent: card.agent })
      const running = live.get(current)
      const busy = running && (running.activity === 'working' || !running.session
        || !nativeIdle({ work: running.session.snapshot().work }))

      if (!queued || current !== replacement || busy) {
        throw new TitanError({
          message: 'The worker changed or is still working',
          code: 'SESSION_CONFLICT',
        })
      }

      return card
    }

    const previous = outsideSession({
      writer,
      card,
    })

    if (previous.id !== replacement) {
      throw new TitanError({
        message: 'the task has a different session now; reopen its card before starting fresh',
        code: 'SESSION_CONFLICT',
      })
    }

    if (!checkedPresence) {
      throw new TitanError({
        message: 'the session changed; retry the start',
        code: 'SESSION_CONFLICT',
      })
    }

    noticeOutsidePresence({ current: checkedPresence({ session: previous }) })

    return card
  }

  const start: Host['start'] = async ({
    task,
    prompt,
    folder,
    settings,
    id,
    actor,
    reason,
    replacement,
    inputId,
    dispatch,
    tools,
  }) => {
    let checkedPresence = await probeSession({
      session: replacement ? loadTitan({ titanId }).state.sessions?.[replacement] : undefined,
    })
    const {
      target,
      duplicate,
    } = await write({
      fn: ({ writer }) => {
        const target = findCard({
          state: writer.state,
          ref: task,
        })
        const duplicate = `${id}:attach` in writer.state.eventIds

        if (!duplicate) {
          startTarget({
            writer,
            ref: task,
            replacement,
            inputId,
            checkedPresence,
          })
        }

        return {
          target,
          duplicate,
        }
      },
    })

    requireNotPaused({
      state: loadTitan({ titanId }).state,
      card: target,
    })

    if (duplicate) {
      return {
        task: target.id,
        event: 'none: duplicate',
        help: ['This start was already recorded; nothing was started again'],
      }
    }

    if (starting.has(target.id)) {
      throw new TitanError({
        message: `task ${target.id} is already starting`,
        code: 'TASK_STARTING',
        help: [`Read tasks/${target.id}/task.log once its session opens`],
      })
    }

    const requestedFolder = folder ?? target.folder

    if (!requestedFolder || !isFolder({ path: requestedFolder })) {
      throw new TitanError({
        message: requestedFolder ? `folder not found: ${requestedFolder}` : 'choose the folder the agent works in',
        code: 'VALIDATION_ERROR',
        help: ['Pass --folder <absolute path>'],
      })
    }

    const cwd = realpathSync(requestedFolder)
    const toolsRevision = target.toolsRevision

    const {
      provider: requested,
      ...options
    } = settings
    const provider = requested ?? DEFAULT_PROVIDER
    settings = options

    if (closing()) {
      throw new Error('Othrys is stopping')
    }

    const firstInput = inputId ?? `${id}:launch-input`
    const stopped = startSignal({ task: target.id })
    starting.add(target.id)
    const finishStart = trackStart()
    tryAccount({
      account: dispatch?.account,
      model: settings.model,
      titanId,
      task: target.id,
      inputs: [firstInput],
    })
    let session: HostedSession | undefined
    let entry: Live | undefined

    try {
      const prepared = await providerOf({
        provider,
        taskId: target.id,
      }).open({
        cwd,
        capabilities: tools ? toolNames({
          names: [
            ...(target.tools ?? []).filter(name => name === BROWSER_TOOL),
            ...tools,
          ],
        }) : undefined,
        settings,
        allow: WORKER_COMMANDS,
        main: mainAnswers({
          context: createWorkerMemoryContext({
            titanId,
            task: target.id,
            prompt,
          }),
          turnEnd: () => reportReminder({
            task: target.id,
            entry,
          }),
        }),
        env: dispatch ? accountEnvironment({
          account: {
            provider: dispatch.provider,
            folder: dispatch.folder,
          },
          env: environment({
            task: target.id,
            folder: cwd,
            steeringWorker: `${id}:attach`,
          }),
        }) : environment({
          task: target.id,
          folder: cwd,
          steeringWorker: `${id}:attach`,
        }),
        signal: AbortSignal.any([
          taskController({
            titanId,
            task: target.id,
          }).signal,
          stopped,
        ]),
        spawned: taskChildren({
          titanId,
          task: target.id,
        }).spawned,
      })
      session = prepared

      if (closing()) {
        throw new Error('Othrys is stopping')
      }

      const transaction = tools ? {
        id: `${id}:claim`,
        digest: JSON.stringify({
          task,
          tools,
          actor,
        }),
      } : undefined

      const claim = ({ writer }: { writer: Writer }) => {
        stopped.throwIfAborted()
        requireNotPaused({
          state: writer.state,
          card: writer.state.cards[target.id],
        })
        const card = findCard({
          state: writer.state,
          ref: task,
        })

        if (`${id}:attach` in writer.state.eventIds) {
          return {
            task: card.id,
            duplicate: true,
          }
        }

        if (card.toolsRevision !== toolsRevision) {
          throw new TitanError({
            message: 'the task tools changed while its agent was starting; retry the start',
            code: 'CONFLICT',
          })
        }

        startTarget({
          writer,
          ref: task,
          replacement,
          inputId,
          checkedPresence,
        })

        if ((folder ?? card.folder) !== requestedFolder) {
          throw new TitanError({
            message: 'the task folder changed while its agent was starting; retry the start',
            code: 'CONFLICT',
          })
        }

        if (!isFolder({ path: cwd })) {
          throw new TitanError({
            message: `folder not found: ${cwd}`,
            code: 'VALIDATION_ERROR',
            help: ['Pass --folder <absolute path>'],
          })
        }

        const meta = {
          at: at(),
          actor,
          ...(reason ? { reason } : {}),
        }

        const agent: AgentRef = {
          provider,
          sessionId: prepared.id,
          cwd,
          ...(prepared.path ? { transcriptPath: prepared.path } : {}),
          host: 'othrys',
          ...(dispatch ? {
            account: dispatch.account,
            loginFolder: dispatch.folder,
          } : {}),
        }
        const sessionKey = sessionId({ agent })

        if (writer.state.sessions?.[sessionKey]) {
          return {
            task: card.id,
            duplicate: true,
            existing: sessionKey,
          }
        }

        startAttached({ task: card.id })

        if (replacement) {
          applyDecision({
            writer,
            decision: decideSession({
              state: writer.state,
              ref: replacement,
              task: null,
              meta: {
                ...meta,
                id: replacedSessionEventId({ start: id }),
              },
            }),
          })
        }

        const attention = withoutInterrupted({ attention: card.attention })
        const input = {
          ...(cwd !== card.folder ? { folder: cwd } : {}),
          ...(attention.length !== card.attention.length ? { attention } : {}),
        }

        if (Object.keys(input).length) {
          applyDecision({
            writer,
            decision: decidePush({
              state: writer.state,
              key: card.key,
              input,
              meta: {
                ...meta,
                id: `${id}:folder`,
              },
            }),
          })
        }

        applyDecision({
          writer,
          decision: {
            event: {
              ...base({
                state: writer.state,
                cardId: card.id,
                meta: {
                  ...meta,
                  id: `${id}:attach`,
                },
              }),
              type: 'task.session',
              data: {
                session: sessionKey,
                ...(replacement ? { replaces: replacement } : {}),
                before: null,
                after: card.id,
                started: {
                  agent,
                  settings,
                },
                working: true,
                brief: taskInstructions({ card }),
              },
            },
          },
        })

        if (tools) {
          writeTools({
            writer,
            task: card.id,
            grant: tools,
            meta: {
              ...meta,
              id: `${id}:tools`,
            },
          })
          prepared.toolsRevision = writer.state.cards[card.id]?.toolsRevision
        }

        if (dispatch) {
          applyDecision({
            writer,
            decision: titanEvent({
              state: writer.state,
              meta: {
                ...meta,
                id: `${id}:dispatch`,
              },
              cardId: card.id,
              change: {
                type: 'task.launched',
                data: {
                  via: 'othrys',
                  at: meta.at,
                  folder: cwd,
                  harness: dispatch.provider,
                  dispatch: dispatch.reason,
                  record: dispatchRecord({ choice: dispatch }),
                  ...(dispatch.override ? { override: dispatch.override } : {}),
                },
              },
            }),
          })
        }

        if (transaction) {
          writer.append({
            event: {
              ...base({
                state: writer.state,
                meta: {
                  ...meta,
                  id: transaction.id,
                },
                cardId: '$all',
              }),
              type: 'apply.recorded',
              data: { digest: transaction.digest },
            },
            effects: false,
          })
        }

        if (inputId) {
          const queued = card.replies?.find(reply => reply.id === inputId && reply.worker
            && reply.state === 'queued')

          if (!queued?.worker) {
            throw new TitanError({
              message: 'The starting message is missing',
              code: 'CONFLICT',
            })
          }

          applyDecision({
            writer,
            decision: decideReply({
              state: writer.state,
              ref: card.id,
              data: {
                reply: inputId,
                state: 'queued',
                route: 'othrys',
                worker: {
                  agent: queued.worker.agent,
                  once: queued.worker.once,
                  session: sessionKey,
                },
              },
              meta,
            }),
          })
        }

        if (replacement && !inputId && dispatch) {
          moveWaitingInputs({
            writer,
            card: card.id,
            agent: {
              harness: dispatch.provider,
              account: dispatch.account,
            },
            once: dispatch.once,
            meta,
          })
        }

        // The receipt is saved in the log, so it names the card rather than copying it.
        return {
          task: card.id,
          duplicate: false,
        }
      }

      checkedPresence = await probeSession({
        session: replacement ? loadTitan({ titanId }).state.sessions?.[replacement] : undefined,
      })
      const claimed = transaction ? await withWriter({
        titanId,
        transaction,
        fn: claim,
      }) as ReturnType<typeof claim> : await write({ fn: claim })

      if (tools) {
        changed()
      }

      if (claimed.duplicate) {
        session.close()

        if ('existing' in claimed && claimed.existing) {
          return {
            task: claimed.task,
            launch: 'pending',
            session: claimed.existing,
            information: 'The provider returned an existing session. Othrys kept its current worker unchanged.',
            help: ['Retry the same start request to open a fresh worker, or read task.log session records to see the existing session'],
          }
        }

        return {
          task: claimed.task,
          event: 'none: duplicate',
          help: ['This start was already recorded; nothing was started again'],
        }
      }

      const started = loadTitan({ titanId }).state.cards[claimed.task] as Card & { agent: AgentRef }
      entry = open({
        card: started,
        session,
      })
      entry.activity = 'working'
      entry.sentAt = Date.now()

      if (inputId) {
        entry.pendingDirect.set(
          inputId,
          {
            card: started.id,
            taken: false,
          },
        )
      }

      sessionCommand({
        entry,
        command: {
          kind: 'send',
          input: {
            id: firstInput,
            text: prompt,
          },
        },
      })

      return {
        task: started.id,
        agent: {
          harness: harnessOf({ provider }),
          session: started.agent.sessionId,
          folder: started.agent.cwd,
          host: 'othrys',
        },
        help: [`Run \`othrys send --task ${started.id} --about <kind> --text <text>\` to continue; the Othrys server runs the agent`],
      }
    } catch (error) {
      session?.close()
      endAccountTry({
        account: dispatch?.account,
        titanId,
        task: target.id,
      })
      throw error
    } finally {
      finishStart()
      starting.delete(target.id)
    }
  }

  const continueInOthrys: Host['continue'] = async ({
    task,
    id,
    actor,
    reason,
    check,
  }) => {
    const state = loadTitan({ titanId }).state
    const before = findCard({
      state,
      ref: task,
    })
    const checkedPresence = await probeSession({
      session: before.agent ? state.sessions?.[sessionId({ agent: before.agent })] : undefined,
    })

    return await write({
      fn: ({ writer }) => {
        const card = findCard({
          state: writer.state,
          ref: task,
        })

        requireNotPaused({
          state: writer.state,
          card,
        })

        if (!check && `${id}:continue` in writer.state.eventIds) {
          return {
            task: card.id,
            event: 'none: duplicate',
          }
        }

        const session = outsideSession({
          writer,
          card,
        })
        const agent = session.agent

        if (!checkedPresence) {
          throw new TitanError({
            message: 'the session changed; retry the continuation',
            code: 'SESSION_CONFLICT',
          })
        }

        const current = checkedPresence({ session })

        if (check) {
          return {
            task: card.id,
            canContinue: current.state !== 'unknown',
            folderMissing: !agent.cwd || !isFolder({ path: agent.cwd }),
            ...current,
          }
        }

        noticeOutsidePresence({ current })

        const cwd = folderOf({
          card: {
            ...card,
            agent,
          },
        })
        const meta = {
          at: at(),
          actor,
          ...(reason ? { reason } : {}),
        }
        applyDecision({
          writer,
          decision: decidePush({
            state: writer.state,
            key: card.key,
            input: {
              agent: {
                ...agent,
                host: 'othrys',
                resume: true,
                ...(agent.provider === PROVIDERS.claude.provider && !agent.transcriptPath ? {
                  transcriptPath: transcriptPath({
                    cwd,
                    session: agent.sessionId,
                  }),
                } : {}),
              },
              terminal: {},
              activity: 'finished',
              source: {
                adapter: 'othrys',
                objectId: agent.sessionId,
                observedAt: at(),
              },
              attention: card.attention.filter(a => !a.key.startsWith('hook:')),
            },
            meta: {
              ...meta,
              id: `${id}:continue`,
            },
          }),
        })

        return {
          task: card.id,
          agent: {
            harness: harnessOf({ provider: agent.provider }),
            session: agent.sessionId,
            folder: agent.cwd,
            host: 'othrys',
          },
          help: [`Send a message with \`othrys send --task ${card.id} --about <kind> --text <text>\` to resume the session in Othrys`],
        }
      },
    })
  }

  return {
    start,
    continueInOthrys,
    starting: ({ task }: { task: string }) => starting.has(task),
  }
}
