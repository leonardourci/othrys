import { requireNotPaused, mayRun } from '#pauses/gate.ts'
import { createPauseControl } from '#pauses/runtime.ts'
import { watchAccountQuota } from '#accounts/account-waits.ts'
import { quotaNoticesPending, recordQuotaNotices } from '#accounts/quota-observation.ts'
import { workerTaskDir } from '#messages/worker-log.ts'
import { agentMark, ownStopsFolder } from '#workers/own-stops/folder.ts'
import { createReviewChecks } from '#deslop/review-checks.ts'
import { createJobEndChecks } from '#workers/job-ends.ts'
import { stopWorkerInputs, unreadOwnerSteering } from '#workers/stop-inputs.ts'
import { markMessagesStopped, stopTitanInputs } from '#titan/stop-inputs.ts'
import { titanChatQueue } from '#messages/chat-queue.ts'
import { othrysCommand } from '#messages/queue/state.ts'
import { upgradeCommand } from '#upgrade/model.ts'
import { background } from '#app/background.ts'
import { nativeIdle } from '#agents/native-session.ts'
import { toolInstructions, toolEnvironment } from '#agents/tools.ts'
import { taskLeasePresent } from '#routine-helper/leases.ts'
import { ranInReleasedCopy, reservingTaskCopy } from '#projects/copy-pool.ts'
import { log } from '#diagnostics/diagnostics.ts'
import { PROVIDERS, knownProvider } from '#agents/providers.ts'
import { activeCompaction } from '#agents/compaction/state.ts'
import { upgradeQueue } from '#upgrade/queue.ts'
import { requestRestart } from '#upgrade/restart.ts'
import { trackChildren } from '#agents/children.ts'
import { createProcessEnds } from '#agents/process-ends.ts'
import { watchAgent } from '#agents/agent-memory.ts'
import { pendingSteering, steeringHeld } from '#messages/steering.ts'
import { createHostedHelper } from '#routine-helper/hosted-helper.ts'
import { randomUUID } from 'node:crypto'
import { delimiter } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { claudeProvider, type QueryFn } from '#agents/claude.ts'
import { codexProvider, type SpawnCodex } from '#agents/codex.ts'
import { commandAgentOf, commandProvider } from '#agents/command-provider.ts'
import { piProvider, type SpawnPi } from '#agents/pi.ts'
import { providerAsksOthrys, type AgentProcess, type Provider } from '#agents/provider.ts'
import type { RunnerConnection } from '#runner/connection.ts'
import type { HeldSummary } from '#runner/frames.ts'
import { localRunner } from '#runner/local.ts'
import { createUsageTracker } from '#accounts/usage-tracker.ts'
import { terminalPresence, type Presence } from '#workers/presence.ts'
import { MAX_RESENDS } from '#messages/reply-retry.ts'
import { drainSpool } from '#hooks/ingest.ts'
import { harvestTranscripts } from '#hooks/harvest.ts'
import { captureTaskChat } from '#chat/task-chat.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { titanHidden } from '#settings/store.ts'
import { clip } from '#oracle/text.ts'
import { decidePush } from '#tasks/push.ts'
import { findCard } from '#tasks/push-rules.ts'
import { TITAN_ACTOR } from '#titan/actors.ts'
import { TitanError } from '#store/errors.ts'
import type { Card } from '#tasks/model.ts'
import { waitingCardInput, type AgentRef, type AgentSession, type Attention, type SessionObservation } from '#workers/model.ts'
import { decideSessionFacts } from '#workers/session-facts.ts'
import { liveTask } from '#tasks/select.ts'
import { taskTempEnvironment } from '#tasks/temp-folder.ts'
import { INTERRUPTED, sessionId, sessionTask } from '#workers/session-attachments.ts'
import { sessionFolder } from '#workers/session-folder.ts'
import { driverGuard } from '#computer/driver-guard.ts'
import { computerFor } from '#computer/running.ts'
import { titanFileGuard } from '#titan/file-guard.ts'
import { taskLimit } from '#titan/limit.ts'
import { readSettingsFile } from '#settings/file.ts'
import { polisBefore } from '#settings/poleis-move.ts'
import { loadTitan } from '#store/store.ts'
import { withWriter, type Writer } from '#store/writer.ts'
import { othrysHome } from '#store/storage.ts'
import type { Host, Live } from './host-types.ts'
import { bringPackagesBack } from '#workers/packages-back.ts'
import { WAKE_MS, BUSY_MS, IDLE_MS, UNCONFIRMED_QUOTE_CHARS, INHERITED, untrackedBranches, steeringAssignment, closedTask, closedByWorker, toolApplicationReady } from '#workers/host.ts'
import { createCatalogs } from '#accounts/model-catalog.ts'
import { createStallChecks } from '#titan/stalls.ts'
import type { ReminderScheduler } from '#tasks/reminder-scheduler.ts'
import { createWakeQueue } from '#titan/wake-queue.ts'
import { createCutTurns } from '#workers/cut-turns.ts'
import { createTakeOver } from '#workers/take-over.ts'
import { createHostRecovery } from './host-recovery.ts'
import { createLiveSessions, type LiveSessionScope } from '#workers/live-sessions.ts'
import { abortTitanTasks, registerTaskHost, taskChildren, taskToolCleanup, taskUsages, trackedTaskTools, type TaskSessionOwner, type ToolApplication } from '#workers/task-runtime.ts'
import { createCardInputs } from '#workers/card-input.ts'
import { stoppedOnRequest } from '#workers/activity.ts'
import { isStarting, stopStart } from '#workers/running-starts.ts'
import { createLiveSettings } from '#agents/live-settings.ts'
import { createTitanTurns } from '#titan/turns.ts'
import { heldByCompaction, untakenByTitan } from '#messages/received.ts'
import { heldInscribeCompact } from '#memory/inscribe-compact.ts'
import { createAutomaticInscribe } from '#memory/automatic-inscribe.ts'
import { createWorkerStarts } from '#workers/hosted-start.ts'
import { createHostedDelivery } from '#messages/hosted-delivery.ts'
import { createTitanOperations, createTitanOutage } from '#titan/operations.ts'
import { COMPACTION_DEADLINE_MS, createCompactionControl } from '#agents/compaction/control.ts'
import { createSteeringDelivery } from '#messages/steering-delivery.ts'
import { applyDecision } from '#store/decision.ts'
import { sessionCommand } from '#workers/session-seam.ts'
import { createMessageQueue, holdCardQueue, holdMessageQueue, leftTitanQueue, queuedTitanMessages, removeRefusedTitanMessage } from '#messages/queue/message-queue.service.ts'

export type { QueryFn } from '#agents/claude.ts'

const CLOSED_SESSION_READ_MS = 5000

// After a failed start Othrys tries again after each of these waits, then every last one, until a start works.
const RETRY_MS = [
  60_000,
  120_000,
  300_000,
  600_000,
]

// Every Titan this server runs answers whether one of its agents is mid-turn, so an upgrade restarts between turns.
const midTurnChecks = new Set<() => boolean>()

export const agentsMidTurn = () => [...midTurnChecks].some(check => check())

export function holdRestarts({ busy }: { busy(): boolean }) {
  midTurnChecks.add(busy)

  return () => {
    midTurnChecks.delete(busy)
  }
}

let idleRestart: PromiseWithResolvers<void> | undefined
let workerStartsPending = 0

function trackWorkerStart() {
  workerStartsPending++

  return () => {
    workerStartsPending--
  }
}

export function reserveIdleRestart() {
  if (idleRestart || workerStartsPending > 0 || agentsMidTurn()) {
    return undefined
  }

  const reserved = Promise.withResolvers<void>()
  idleRestart = reserved

  return () => {
    idleRestart = undefined
    reserved.resolve()
  }
}

const backgroundChecks = new Set<() => [string, string[]]>()

const workersWithBackground = () => Object.fromEntries([...backgroundChecks].map(check => check())
  .filter(([
    , tasks,
  ]) => tasks.length))

export function createHost({
  titanId,
  query,
  spawnCodex,
  spawnPi,
  runner,
  changed,
  streamed = () => {},
  usageChanged = () => {},
  queued = () => {},
  wakeDelay = WAKE_MS,
  wakeClock,
  stallCheckDelay,
  busyDelay = BUSY_MS,
  idleDelay = IDLE_MS,
  stopGrace,
  stallNow,
  compactionDelay = COMPACTION_DEADLINE_MS,
  retryDelays = RETRY_MS,
  helperBound,
  keepHelperOff,
  upgradeRoot,
  restart = requestRestart,
  presence = ({ session }) => terminalPresence({
    session,
    verifyProcess: true,
  }),
}: {
  titanId: string
  query?: QueryFn
  spawnCodex?: SpawnCodex
  spawnPi?: SpawnPi
  runner?(): Pick<RunnerConnection, 'open' | 'claim' | 'takeOver' | 'left'> | undefined
  presence?({ session }: { session: AgentSession }): Presence | Promise<Presence>
  changed(): void
  streamed?({
    session,
    text,
  }: {
    session: string
    text?: boolean
  }): void
  // A login's plan limits changed, so every session's usage view is rebuilt.
  usageChanged?(): void
  // Titan's queue of unread changes grew, or its check turn took or finished them.
  queued?(): void
  wakeDelay?: number
  wakeClock?: ReminderScheduler
  stallCheckDelay?: number
  busyDelay?: number
  idleDelay?: number
  stopGrace?: number
  stallNow?({ titanId }: { titanId: string }): number
  compactionDelay?: number
  retryDelays?: number[]
  helperBound?: number
  keepHelperOff?: boolean
  // The Othrys folder /upgrade pulls into, and how the server restarts after it; tests pass their own.
  upgradeRoot?: string
  restart?(): void | Promise<void>
}): Host {
  const providers = {
    [PROVIDERS.claude.provider]: claudeProvider({ query }),
    [PROVIDERS.codex.provider]: codexProvider({ spawnCodex }),
    [PROVIDERS.agent.provider]: commandProvider({ stopGrace }),
    [PROVIDERS.pi.provider]: piProvider({ spawnPi }),
  }
  const inServer = localRunner({ providers })
  const children = trackChildren({ titanId })
  const controller = new AbortController()
  const live = new Map<string, Live>()
  const processEnds = createProcessEnds()
  const toolRetries = new Map<string, NodeJS.Timeout>()
  const toolApplications = new Map<string, ToolApplication>()
  const stopTaskTools = taskToolCleanup({ titanId })

  const retryTools = ({
    task,
    application,
  }: {
    task: string
    application: ToolApplication
  }) => {
    clearTimeout(toolRetries.get(task))
    toolRetries.set(
      task,
      setTimeout(
        () => background({
          name: 'tool grant retry',
          run: () => {
            application.retryAt = 0

            return host.toolsChanged({ task })
          },
        }),
        Math.max(
          0,
          application.retryAt - Date.now(),
        ),
      ).unref(),
    )
  }

  const toolApplication = ({
    task,
    revision,
  }: {
    task: string
    revision: string
  }) => {
    let application = toolApplications.get(task)

    if (application?.revision !== revision) {
      application = {
        revision,
        attempted: false,
        attempts: 0,
        retryAt: 0,
      }
      toolApplications.set(
        task,
        application,
      )
    }

    return application
  }

  const canRetryTools = ({
    attempts,
    retryAt,
  }: {
    attempts: number
    retryAt: number
  }) =>
    attempts < retryDelays.length && retryAt <= Date.now()
  const stopsWithOthrys = ({ entry }: { entry: Live }) => !entry.session?.outlivesOthrys
  const midTurn = () => [...live.values()].some(entry => entry.activity === 'working' && stopsWithOthrys({ entry }))
  midTurnChecks.add(midTurn)
  const tasksWithBackgroundJobs = (): [string, string[]] => [
    titanId,
    [
      ...new Set([...live.values()].flatMap(entry => {
        const background = entry.session?.snapshot().work.background

        return entry.task !== TITAN_CARD && stopsWithOthrys({ entry }) && background?.knowledge === 'known' && background.tasks.length ? [entry.task] : []
      })),
    ],
  ]
  backgroundChecks.add(tasksWithBackgroundJobs)
  // Closed tasks whose agents were already stopped; their failed stops wait for a permanent release.
  const reaped = new Set<string>()
  const observedAssignments = new Map(Object.values(loadTitan({ titanId }).state.cards)
    .map(card => [
      card.id,
      steeringAssignment({
        card,
        state: loadTitan({ titanId }).state,
      }),
    ]))
  const usageTracker = createUsageTracker({
    titanId,
    streamed,
    usageChanged,
    usages: taskUsages({ titanId }),
  })

  let closed = false
  let recovered = false

  const titanSessionChanged = () => {
    if (!recovered) {
      return
    }

    background({
      name: 'automatic inscribe session change',
      run: automaticInscribe.reconcile,
    })
  }

  const closing = () => closed || idleRestart !== undefined || runner?.()?.left() === true
  const queuedTitan = new Set<string>()

  const write = async <T>({ fn }: { fn: ({ writer }: { writer: Writer }) => T }): Promise<T> => {
    const result = await withWriter({
      titanId,
      fn: ({ writer }) => {
        drainSpool({ writer })

        return fn({ writer })
      },
    })
    changed()

    return result
  }

  const folderOf = ({ card }: { card: Card & { agent: AgentRef } }): string => {
    const { cwd } = card.agent
    const folder = sessionFolder({ card })

    if (!folder) {
      const released = ranInReleasedCopy({ card })

      throw new TitanError({
        message: released ? `the agent's copy ${cwd} was released, so its session cannot continue` : `the agent's folder ${cwd ?? '(none)'} is gone, so its session cannot continue`,
        code: 'FOLDER_MISSING',
        help: [card.agent.host === 'othrys' ? `Detach the missing session and start a fresh worker from task ${card.id} in the UI` : `Replace the missing session from task ${card.id} in the UI, using a folder that exists`],
      })
    }

    return folder
  }

  const at = () => new Date().toISOString()
  const upgrades = upgradeQueue({
    root: upgradeRoot,
    state: () => loadTitan({ titanId }).state,
    record: async ({
      operation,
      eventId = randomUUID(),
    }) => {
      await write({
        fn: ({ writer }) => writer.append({
          event: {
            v: 1,
            id: eventId,
            seq: writer.state.seq + 1,
            cardId: TITAN_CARD,
            actor: 'othrys',
            at: at(),
            type: 'othrys.upgrade',
            data: operation,
          },
        }),
      })
      queued()

      // Only the restart stops Titan, of a /restart or of a built upgrade; the end recaps what waited.
      if (operation.state === 'restarting') {
        await startOperation({
          id: operation.id,
          kind: operation.steps.some(step => step.step !== 'restart') ? 'upgrade' : 'restart',
        })
      } else if (![
        'queued',
        'running',
        'waiting',
      ].includes(operation.state)) {
        endOperation({
          id: operation.id,
          error: operation.state === 'done' ? undefined : operation.error ?? `upgrade ${operation.state}`,
        })
      }
    },
    midTurn: agentsMidTurn,
    workersWithBackground,
    closing,
    restart,
    at,
  })

  const {
    stoppedFor,
    startOperation,
    endOperation,
    stoppedByOwner,
  } = createTitanOperations({
    titanId,
    queuedTitan,
    at,
    // Defined below; each is read only once an operation runs.
    note: ({ fn }) => note({ fn }),
    armWake: () => armWake(),
    host: () => host,
  })

  const compaction = createCompactionControl({
    titanId,
    compactionDelay,
    queuedTitan,
    closing,
    at,
    write,
    // Defined below; read when a held message is released.
    send: ({ ...input }) => send(input),
    host: () => host,
    statusChanged: async ({
      card,
      operation,
    }) => {
      if (card !== TITAN_CARD) {
        return
      }

      if (operation.state === 'running') {
        await startOperation({
          id: operation.id,
          kind: 'compaction',
        })
      }
    },
    // Titan is back once its compactions settle, including one that followed straight after.
    released: async ({ card }) => {
      if (card === TITAN_CARD) {
        messageQueue.releaseSoon()
      }

      const state = loadTitan({ titanId }).state
      const running = state.titanOperation
      const last = state.cards[TITAN_CARD]?.compaction?.operations.at(-1)

      const native = state.cards[TITAN_CARD]?.compaction?.operations
        .find(operation => operation.id === running?.id)

      if (card !== TITAN_CARD || running?.kind !== 'compaction' || !native || native.state === 'running') {
        return
      }

      await endOperation({
        id: running.id,
        error: !last || last.state === 'done' ? undefined : last.error ?? `compaction ${last.state}`,
      })
    },
  })
  const {
    compactChange,
    holdCompact,
    releaseCompact,
    syncCompactions,
  } = compaction
  const messageQueue = createMessageQueue({
    titanId,
    host: () => host,
    busy: () => closing() || queuedTitan.size > 0 || compaction.settling.has(TITAN_CARD),
    untaken: () => untakenByTitan({ live }),
    write,
  })

  const record = ({
    writer,
    agent,
    input,
    actor,
    eventId,
    details,
    cost,
  }: {
    writer: Writer
    agent: AgentRef
    input: SessionObservation
    actor: string
    eventId?: string
    details?: string
    cost?: number
  }) => {
    const session = writer.state.sessions?.[sessionId({ agent })]
    const card = sessionTask({
      state: writer.state,
      agent,
    })
    const finished = input.activity === 'finished' && card?.sessionActivity !== 'finished'

    applyDecision({
      writer,
      decision: decideSessionFacts({
        state: writer.state,
        session,
        task: card,
        fields: {
          agent: session?.agent ?? agent,
          ...input,
        },
        source: {
          adapter: 'othrys',
          objectId: agent.sessionId,
          observedAt: at(),
        },
        meta: {
          at: at(),
          actor,
          id: eventId,
          details,
        },
        cost,
      }),
    })

    if (finished && card) {
      harvestTranscripts({
        writer,
        cardIds: [card.id],
        at: at(),
      })

      if (card.id !== TITAN_CARD) {
        background({
          name: 'task chat',
          context: {
            titanId,
            taskId: card.id,
          },
          run: () => captureTaskChat({
            titanId,
            task: card.id,
            closed: () => closed,
          }),
        })
      }
    }
  }

  const hosted = ({
    writer,
    ref,
  }: {
    writer: Writer
    ref: string
  }): Card & { agent: AgentRef } => {
    const card = findCard({
      state: writer.state,
      ref,
    })

    if (card.agent?.host !== 'othrys') {
      throw new TitanError({
        message: `card ${card.id} has no agent that Othrys runs`,
        code: 'NO_ROUTE',
      })
    }

    return card as Card & { agent: AgentRef }
  }

  const showInterrupted = ({
    writer,
    task,
    note,
  }: {
    writer: Writer
    task: Card
    note: string
  }) => {
    const attention: Attention[] = [
      {
        kind: 'interrupted',
        key: INTERRUPTED,
        blocking: true,
        text: note,
      },
      ...task.attention.filter(a => a.key !== INTERRUPTED),
    ]
    applyDecision({
      writer,
      decision: decidePush({
        state: writer.state,
        key: task.key,
        input: { attention },
        meta: {
          at: at(),
          actor: 'othrys',
        },
      }),
    })
  }

  const interrupt = ({
    writer,
    agent,
    note,
    actor = 'othrys',
    resumeAttemptId,
  }: {
    writer: Writer
    agent: AgentRef
    note: string
    actor?: string
    resumeAttemptId?: string
  }) => {
    // A turn Othrys resumes is not reported as stopped; its card asks only when the resume is not sent or cannot reopen.
    const resuming = Boolean(resumeAttemptId)
    record({
      writer,
      agent,
      input: { activity: 'interrupted' },
      actor,
      eventId: resumeAttemptId,
    })
    const session = writer.state.sessions?.[sessionId({ agent })]
    let task: Card | undefined

    if (session?.id === writer.state.config?.titan.session) {
      task = writer.state.cards[TITAN_CARD]
    } else if (session?.taskId) {
      task = writer.state.cards[session.taskId]
    }

    if (task && !resuming) {
      showInterrupted({
        writer,
        task,
        note,
      })
    }
  }

  // A failed write is logged, not thrown: the agent keeps running and the next change records again.
  const note = async ({ fn }: { fn: ({ writer }: { writer: Writer }) => void }) => {
    try {
      await write({ fn })
    } catch (error) {
      log({
        level: 'error',
        operation: 'host.note',
        titanId,
        error,
      })
    }
  }

  const openFolder = ({
    task,
    folder,
  }: {
    task?: string
    folder?: string
  }): string => {
    const state = loadTitan({ titanId }).state
    const card = task ? state.cards[task] : undefined

    return card ? taskLimit({
      titanId,
      state,
      card,
      folder: folder ?? card.agent?.cwd,
    }).foreign?.folder ?? '' : ''
  }

  // Titan's own commands are recorded as its writes, so they never wake it; a worker's carry its task.
  const environment = ({
    titan = false,
    task,
    folder,
    steeringWorker,
  }: {
    titan?: boolean
    task?: string
    folder?: string
    steeringWorker?: string
  } = {}) => ({
    ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !INHERITED.test(name))),
    OTHRYS_HOME: othrysHome(),
    OTHRYS_TITAN: titanId,
    OTHRYS_HOSTED: titan ? 'titan' : 'worker',
    OTHRYS_OPEN_FOLDER: openFolder({
      task,
      folder,
    }),
    OTHRYS_POLIS: polisBefore({
      document: readSettingsFile().document,
      titanId,
    }),
    OTHRYS_AGENT: agentMark({ agent: task ?? titanId }),
    PATH: [
      ownStopsFolder(),
      process.env.PATH,
    ].filter(Boolean).join(delimiter),
    ...(titan ? {
      OTHRYS_ACTOR: TITAN_ACTOR,
    } : task ? {
      OTHRYS_ACTOR: `worker:${task}`,
      OTHRYS_TASK: task,
      OTHRYS_TASK_DIR: workerTaskDir({
        titanId,
        task,
      }),
      OTHRYS_WORKER_HOME: othrysHome(),
      OTHRYS_STEERING_WORKER: steeringWorker,
      ...untrackedBranches({ env: process.env }),
      ...taskTempEnvironment({ task }),
    } : {}),
  })

  const providerOf = ({
    provider,
    taskId,
    held,
  }: {
    provider: string
    // The task whose agent this opens, Titan's own included, for the agent's log lines.
    taskId?: string
    held?: HeldSummary
  }): Provider<AgentProcess> => {
    const known = knownProvider({ name: provider })

    if (!known) {
      throw new TitanError({
        message: `unsupported hosted provider: ${provider}`,
        code: 'VALIDATION_ERROR',
      })
    }

    const chosen = providers[known]

    // Every session the server opens, for Titan, a worker or the helper, logs how long its provider took to start it,
    // and its agent processes are listed with their memory under its ids.
    return {
      ...chosen,
      // eslint-disable-next-line othrys/object-params -- the provider owns open's options, which pass through whole.
      open: async options => {
        if (chosen.oneProcess && options.agent && !held) {
          await processEnds.earlierEnded({ session: sessionId({ agent: options.agent }) })
          options.signal.throwIfAborted()
        }

        const current = loadTitan({ titanId }).state
        requireNotPaused({
          state: current,
          card: taskId ? current.cards[taskId] : undefined,
        })
        const opening = performance.now()
        const ids: Parameters<typeof watchAgent>[0]['ids'] = {
          titanId,
          taskId,
        }
        const { spawned } = options
        const untracked = new AbortController()
        let ended: Promise<void> | undefined

        const track = ({ child }: { child: AgentProcess }) => {
          ended = new Promise(resolve => child.once(
            'exit',
            () => resolve(),
          ))

          if (chosen.oneProcess && options.agent) {
            processEnds.remember({
              session: sessionId({ agent: options.agent }),
              ended,
            })
          }

          watchAgent({
            child,
            ids,
          })

          const register = async () => {
            try {
              await spawned?.({ child })

              if (child.pid !== undefined && taskId) {
                const trackedChildren = taskId === TITAN_CARD ? children : taskChildren({
                  titanId,
                  task: taskId,
                })
                trackedChildren.associate({
                  pid: child.pid,
                  task: taskId,
                })
              }
            } catch (error) {
              // KEEP: Without a record nothing could stop this agent later, so it does not run.
              untracked.abort()
              log({
                level: 'error',
                operation: 'track agent process',
                titanId,
                taskId,
                error,
              })
            }
          }

          void register()
        }

        const toolOwner = taskId ? loadTitan({ titanId }).state.cards[taskId] : undefined
        const inheritsTools = options.capabilities === undefined
        const toolsRevision = inheritsTools ? toolOwner?.toolsRevision : undefined
        const capabilities = options.capabilities ?? toolOwner?.tools ?? []
        const main = providerAsksOthrys({
          provider: chosen,
          env: options.env,
        }) ? options.main : undefined
        const signal = AbortSignal.any([
          options.signal,
          untracked.signal,
        ])

        const open = async () => {
          const inRunner = runner?.()

          if (held && inRunner) {
            return inRunner.takeOver({
              held,
              main,
              signal,
              spawned: track,
            })
          }

          const { open } = inRunner ?? inServer
          const computer = computerFor({
            titanId,
            task: taskId,
          })

          return await open({
            provider: known,
            options: {
              ...options,
              capabilities,
              env: toolEnvironment({
                env: {
                  ...options.env,
                  ...computer?.env,
                },
                tools: capabilities,
                titanId,
                task: taskId,
              }),
              instructions: [
                options.instructions,
                taskId && toolInstructions({
                  tools: capabilities,
                }),
              ].filter(Boolean).join('\n\n'),
              toolHooks: [
                ...titanFileGuard({ titanId }),
                ...driverGuard(),
              ],
              mcpServer: computer?.server,
              commandAgent: known === PROVIDERS.agent.provider
                ? commandAgentOf({ env: options.env })
                : undefined,
              main,
              signal,
              spawned: track,
            },
          })
        }

        if (taskId && !held) {
          await bringPackagesBack({
            titanId,
            task: taskId,
            folder: options.cwd,
            env: options.env,
            signal,
          })
        }

        const session = await open()
        const latest = loadTitan({ titanId }).state

        if (!mayRun({
          state: latest,
          card: taskId ? latest.cards[taskId] : undefined,
          account: null,
        })) {
          session.close()
          requireNotPaused({
            state: latest,
            card: taskId ? latest.cards[taskId] : undefined,
          })
        }

        // KEEP: Whether a grant that still waits reached the session of an earlier Othrys is not known, so it is applied again.
        const toolsKnown = !held || toolOwner?.toolsApplied === toolsRevision
        session.toolsRevision = toolsKnown ? toolsRevision : undefined
        ids.sessionId = `${known}:${session.id}`

        if (chosen.oneProcess && ended) {
          processEnds.remember({
            session: ids.sessionId,
            ended,
          })
        }

        log({
          operation: 'session.open',
          ...ids,
          provider: known,
          ms: performance.now() - opening,
        })

        return session
      },
    }
  }

  // The helper's sessions open through the same wrapper, so they are logged and their memory listed too.
  const helperProviders = {
    [PROVIDERS.claude.provider]: providerOf({ provider: PROVIDERS.claude.provider }),
    [PROVIDERS.codex.provider]: providerOf({ provider: PROVIDERS.codex.provider }),
    [PROVIDERS.agent.provider]: providerOf({ provider: PROVIDERS.agent.provider }),
    [PROVIDERS.pi.provider]: providerOf({ provider: PROVIDERS.pi.provider }),
  }

  const {
    pendingSteeringIds,
    inboxNotice,
    unnotifiedSteering,
    markRead,
    ringSteering,
  } = createSteeringDelivery({
    titanId,
    at,
    write,
    note,
  })

  const sessionScope: LiveSessionScope = {
    titanId,
    idleDelay,
    live,
    closing,
    controller,
    children,
    streamed,
    titanSessionChanged,
    beginTools: ({ task }) => {
      const revision = loadTitan({ titanId }).state.cards[task]?.toolsRevision

      if (!revision) {
        return false
      }

      const application = toolApplication({
        task,
        revision,
      })

      if (!canRetryTools(application)) {
        return false
      }

      application.attempted = true
      application.attempts++

      return true
    },
    deferTools: ({
      task,
      failed,
    }) => {
      const application = toolApplications.get(task)

      if (!application) {
        return
      }

      application.attempted = false

      if (failed && application.attempts) {
        // beginTools counts an attempt only below the bound, so every attempt has its delay.
        const delay = retryDelays[application.attempts - 1]!
        application.retryAt = Date.now() + delay
        retryTools({
          task,
          application,
        })
      }
    },
    usageTracker,
    compaction,
    at,
    write,
    note,
    record,
    interrupt,
    folderOf,
    providerOf,
    environment,
    pendingSteeringIds,
    inboxNotice,
    markRead,
    ringSteering,
    // Defined below, once the delivery that opens sessions exists; each is read when a receipt arrives or a session ends.
    settleDirect: ({ ...input }) => settleDirect(input),
    directReply: ({ ...input }) => directReply(input),
    resumeStopped: ({ ...input }) => cutTurns.resumeStopped(input),
    turns: () => turns,
  }
  const {
    retire,
    open,
    resumeTools,
    action,
    thread,
    close: closeSessions,
  } = createLiveSessions({
    ...sessionScope,
    getOwner: () => taskOwner,
  })

  const { set } = createLiveSettings({
    models: ({
      harness,
      account,
    }) => catalogs.models({
      harness,
      account,
    }),
    live,
    write,
    hosted,
    retire,
  })

  const {
    directReply,
    settleDirect,
    send,
  } = createHostedDelivery({
    titanId,
    fenced: () => fenced(),
    live,
    at,
    write,
    note,
    hosted,
    folderOf,
    record,
    holdCompact,
    open,
    ringSteering,
    unnotifiedSteering,
  })

  const {
    back,
    takeRecap,
    startFailed,
    planRetry,
    close: stopRetry,
  } = createTitanOutage({
    titanId,
    retryDelays,
    closing,
    at,
    write,
    record,
    host: () => host,
  })

  const {
    helper,
    helperPending,
    helperOpen,
  } = createHostedHelper({
    titanId,
    providers: helperProviders,
    children,
    helperBound,
    keepHelperOff,
    changed,
    environment,
    // Defined below; each is read only when the helper runs.
    digest: ({ ...input }) => digest(input),
    armWake: () => armWake(),
    host: () => host,
  })

  const {
    mainTasks,
    readingNotes,
    wakeTasks,
    armWake,
    turnEnded,
    turnOutcome,
    startWakes,
    wake,
    queue,
    close: stopWake,
  } = createWakeQueue({
    titanId,
    wakeDelay,
    clock: wakeClock,
    settled: () => recovered && ![...live.values()].some(entry =>
      entry.opening || entry.stopping || entry.toolResume),
    live,
    queuedTitan,
    closing,
    queued,
    helper,
    helperPending,
    helperOpen,
    host: () => host,
  })

  const turns = createTitanTurns({
    titanId,
    live,
    queuedTitan,
    messageQueue,
    queueEmptied: titanSessionChanged,
    closing,
    restartGivenUp: () => idleRestart?.promise,
    changed,
    queued,
    controller,
    children,
    upgrades,
    at,
    write,
    note,
    record,
    stoppedFor,
    helperPending,
    providerOf,
    environment,
    open,
    retire,
    back,
    takeRecap,
    startFailed,
    mainTasks,
    readingNotes,
    wakeTasks,
    turnEnded,
    turnOutcome,
    armWake,
    models: ({
      harness,
      account,
      refresh,
    }) => catalogs.models({
      harness,
      account,
      refresh,
    }),
    holdInput: async ({ input }) => await compactChange({
      card: TITAN_CARD,
      change: {
        kind: 'held',
        input: {
          ...input,
          at: at(),
        },
      },
    }),
  })
  const {
    digest,
    titan,
  } = turns
  const automaticInscribe = createAutomaticInscribe({
    titanId,
    live,
    queuedTitan,
    readings: taskUsages({ titanId }),
    closing: () => closing() || !fenced(),
    at,
    write,
    titan,
    changed,
  })

  // A stall or an ended wait makes no event, so it is polled.
  const stalls = createStallChecks({
    titanId,
    stallCheckDelay,
    busyDelay,
    now: stallNow && (() => stallNow({ titanId })),
    live,
    closing,
    armWake,
  })
  const jobEnds = createJobEndChecks({
    titanId,
    stallCheckDelay,
    live,
    closing,
    send,
  })
  const reviewChecks = createReviewChecks({
    titanId,
    stallCheckDelay,
    live,
    closing,
    changed,
  })
  const catalogs = createCatalogs({
    titanId,
    providers,
    liveSession: ({ key }) => live.get(key)?.session,
    closing,
    environment: () => environment(),
    saveCatalog: async ({
      card,
      key,
      commands,
    }) => await compactChange({
      card,
      change: {
        kind: 'catalog',
        key,
        commands,
      },
    }),
  })

  const {
    start,
    continueInOthrys,
    starting,
  } = createWorkerStarts({
    titanId,
    live,
    closing,
    trackStart: trackWorkerStart,
    at,
    write,
    changed,
    presence,
    providerOf,
    environment,
    open,
    folderOf,
  })

  const cutTurns = createCutTurns({
    titanId,
    live,
    write,
    note,
    interrupt,
    send,
    host: () => host,
  })

  const takenOver = createTakeOver({
    titanId,
    live,
    runner,
    open,
    stopAgain: ({ entry }) => interruptEntry({ entry }),
  })

  const {
    recover,
    fenced,
  } = createHostRecovery({
    ...cutTurns,
    takenOver,
    directReply,
    titanId,
    live,
    children,
    upgrades,
    at,
    write,
    note,
    endOperation,
    send,
    helper,
    releaseCompact,
    planRetry,
    startWakes,
    host: () => host,
  })

  // The agent's turn stops at once; the inputs it had not taken are cancelled by the provider's receipts.
  const interruptEntry = async ({ entry }: { entry: Live }) => {
    entry.stopping = true

    try {
      await sessionCommand({
        entry,
        command: {
          kind: 'interrupt',
          cancelQueued: true,
        },
      })
    } catch (error) {
      entry.stopping = false

      throw error
    }
  }

  const turnRunning = ({ entry }: { entry?: Live }) => Boolean(entry?.session
    && (entry.activity === 'working' || entry.session.snapshot().work.runningTurns.length))

  const markTitanInterrupted = async () => {
    await write({
      fn: ({ writer }) => {
        const card = writer.state.cards[TITAN_CARD]

        if (card?.agent?.host === 'othrys') {
          record({
            writer,
            agent: card.agent,
            input: { activity: 'interrupted' },
            actor: 'othrys',
          })

          return
        }

        applyDecision({
          writer,
          decision: decidePush({
            state: writer.state,
            key: TITAN_CARD,
            input: { activity: 'interrupted' },
            meta: {
              at: at(),
              actor: 'othrys',
            },
          }),
        })
      },
    })
  }

  const stopHeldInputs = async () => {
    stoppedByOwner()
    turns.cancel()
    await note({
      fn: ({ writer }) => {
        stopTitanInputs({
          writer,
          ids: (writer.state.titanMessages ?? [])
            .filter(message => !othrysCommand({ text: message.text }))
            .map(message => message.id),
          at: at(),
        })
        holdMessageQueue({
          writer,
          reason: 'stopped',
          at: at(),
        })
      },
    })
    await markTitanInterrupted()
  }

  const stopTitan = async () => {
    const state = loadTitan({ titanId }).state
    const card = state.cards[TITAN_CARD]

    if (activeCompaction({ card })) {
      await stopHeldInputs()

      return host.compact({ card: TITAN_CARD })
    }

    const upgrade = upgrades.stop()

    if (upgrade === 'restarting') {
      return { stopped: 'none: Othrys is restarting after the upgrade and comes back in a few seconds' }
    }

    if (upgrade) {
      await stopHeldInputs()

      return { stopped: 'upgrade' }
    }

    const entry = card?.agent?.host === 'othrys' ? live.get(sessionId({ agent: card.agent })) : undefined
    const running = turnRunning({ entry })

    const held = heldByCompaction({ state })

    if (!running && !queuedTitan.size && !entry?.input.pending() && !held.size) {
      return { stopped: 'none: Titan is not working on a turn' }
    }

    // Messages already in the agent's hands are settled by its own receipts, not here.
    const cleared = entry?.input.clear() ?? []

    for (const { id = '' } of cleared) {
      entry?.carried.delete(id)
      entry?.untaken.delete(id)
    }

    turns.cancel()
    await note({
      fn: ({ writer }) => {
        stopTitanInputs({
          writer,
          ids: [
            ...queuedTitan,
            ...heldByCompaction({ state: writer.state }),
            ...cleared.flatMap(item => [
              item.id ?? '',
              ...item.carried ?? [],
            ]),
          ],
          at: at(),
        })
        holdMessageQueue({
          writer,
          reason: 'stopped',
          at: at(),
        })
      },
    })
    await markTitanInterrupted()

    if (!entry?.session) {
      return { stopped: 'titan' }
    }

    if (running) {
      await interruptEntry({ entry })
    } else {
      entry.activity = 'interrupted'
    }

    return { stopped: 'titan' }
  }

  const stopWorker = async ({
    ref,
    actor,
  }: {
    ref: string
    actor?: string
  }): Promise<{ stopped: string }> => {
    const card = findCard({
      state: loadTitan({ titanId }).state,
      ref,
    })

    const starts = isStarting({ task: card.id })
    const queued = card.replies
      ?.filter(reply => waitingCardInput({ reply }) && !reply.worker?.afterTurn) ?? []

    if (!starts && !queued.length && card.agent?.host !== 'othrys') {
      throw new TitanError({
        code: 'NO_ROUTE',
        message: 'Othrys does not run this task’s agent',
      })
    }

    const session = card.agent && sessionId({ agent: card.agent })
    const entry = session ? live.get(session) : undefined
    const handed = new Set([...entry?.delivered.values() ?? []].flat())
    const unread = unreadOwnerSteering({ card }).map(message => message.id)
      .filter(id => !handed.has(id))
    const opens = entry?.opening !== undefined && entry.activity === 'working'
    const running = opens || turnRunning({ entry })
    const who = actor === TITAN_ACTOR ? 'Titan' : 'The owner'

    if (!starts && !running && !unread.length && !entry?.input.pending() && !queued.length) {
      return { stopped: 'none: this task’s agent is not working on a turn' }
    }

    for (const reply of queued) {
      directReply({
        card: card.id,
        inputId: reply.id,
        state: 'failed',
        detail: 'stopped',
      })
    }

    const cleared = entry?.input.clear() ?? []
    const clearedSteering = cleared.flatMap(item => item.steeringIds ?? [])

    await write({
      fn: ({ writer }) => {
        stopWorkerInputs({
          writer,
          card: writer.state.cards[card.id]!,
          ids: [
            ...unread,
            ...clearedSteering,
          ],
          at: at(),
        })
        holdCardQueue({
          writer,
          card: card.id,
          reason: 'stopped',
          at: at(),
        })

        if (running || cleared.length) {
          interrupt({
            writer,
            agent: card.agent!,
            note: `${who} stopped this agent`,
            actor,
          })
        }
      },
    })

    if (starts) {
      await stopStart({ task: card.id })
      const { agent } = loadTitan({ titanId }).state.cards[card.id]!
      const began = agent && sessionId({ agent })

      // KEEP: The agent got its message just before the stop reached the start, so its turn is stopped like any other.
      if (began && began !== session && live.has(began)) {
        return await stopWorker({
          ref,
          actor,
        })
      }

      await write({
        fn: ({ writer }) => showInterrupted({
          writer,
          task: writer.state.cards[card.id]!,
          note: `${who} stopped this start before the agent got anything. Start it again, or send the message again, when you want it to go on.`,
        }),
      })
    }

    if (!session || !entry) {
      return { stopped: card.id }
    }

    for (const id of clearedSteering) {
      entry.steering.delete(id)
    }

    for (const item of cleared) {
      const pending = item.id && entry.pendingDirect.get(item.id)

      if (pending && item.id) {
        directReply({
          card: pending.card,
          inputId: item.id,
          state: 'failed',
          detail: 'stopped',
        })
        entry.pendingDirect.delete(item.id)
      }
    }

    if (!entry.session) {
      retire({
        key: session,
        entry,
      })
    } else if (running) {
      await interruptEntry({ entry })
    } else {
      entry.activity = 'interrupted'
    }

    return { stopped: card.id }
  }

  const pauseControl = createPauseControl({
    titanId,
    live,
    queuedTitan,
    write,
    host: () => host,
    stopHelper: () => helper.pause(),
    trackedTools: () => trackedTaskTools({ titanId }),
    interrupt,
  })
  const unwatchQuota = watchAccountQuota({ changed })

  const cardInputs = createCardInputs({
    titanId,
    live,
    host: () => host,
    closing,
  })

  let wasHidden = titanHidden({ titanId })

  const host: Host = {
    pause: pauseControl.pause,
    settingsChanged: () => {
      background({
        name: 'settings pause',
        run: pauseControl.followSettings,
      })
      const hidden = titanHidden({ titanId })

      if (hidden === wasHidden) {
        return
      }

      wasHidden = hidden

      if (!hidden) {
        turns.releaseHidden()
        armWake()

        return
      }

      for (const [
        key,
        entry,
      ] of live) {
        if (entry.task !== TITAN_CARD) {
          continue
        }

        entry.stale = true
        const settled = entry.activity !== 'working' && !entry.input.pending({ includes: () => true })
          && entry.session && nativeIdle({ work: entry.session.snapshot().work })

        if (settled) {
          retire({
            key,
            entry,
          })
        }
      }
    },
    diagnostics: () => ({
      helper: {
        ...helper.inspect(),
        enabled: helperOpen({ state: loadTitan({ titanId }).state }),
      },
      sessions: [...live].map(([
        sessionId,
        entry,
      ]) => ({
        sessionId,
        taskId: entry.task,
        attached: entry.session !== undefined,
        stale: entry.stale,
        generation: entry.generation,
        leased: taskLeasePresent({
          titanId,
          task: entry.task,
        }),
        work: entry.session?.snapshot().work,
        inputs: [...entry.pendingDirect].map(([
          id,
          input,
        ]) => ({
          id,
          taskId: input.card,
          taken: input.taken,
        })),
      })),
    }),
    catalogCommands: catalogs.commands,
    toolsChanged: ({ task }) => {
      if (!fenced()) {
        return
      }

      const state = loadTitan({ titanId }).state
      const card = state.cards[task]

      if (!mayRun({
        state,
        card,
      }) || !card?.agent || !card.toolsRevision || !toolApplicationReady({
        state,
        card,
      })) {
        toolApplications.delete(task)

        return
      }

      const application = toolApplication({
        task: card.id,
        revision: card.toolsRevision,
      })

      if (application.attempted || !canRetryTools(application)) {
        return
      }

      application.attempted = true
      const entry = live.get(sessionId({ agent: card.agent }))
      const text = toolInstructions({
        tools: card.tools ?? [],
      })

      if (entry) {
        const scheduled = entry.toolsRevision === card.toolsRevision
        const loaded = entry.session?.toolsRevision === card.toolsRevision

        if (scheduled || loaded) {
          return
        }

        entry.toolsRevision = card.toolsRevision
        entry.stale = true
        entry.toolResume = text
        const settled = entry.activity === 'finished' && !entry.input.pending({ includes: () => true })
          && entry.session && nativeIdle({ work: entry.session.snapshot().work })

        if (!settled) {
          return
        }

        retire({
          key: sessionId({ agent: card.agent }),
          entry,
        })
      }

      // The grant stays pending and retries on the host's delays, so a failed reopen is reported, not thrown.
      try {
        resumeTools({
          task,
          text,
        })
      } catch (error) {
        log({
          level: 'warn',
          operation: 'tools.apply',
          titanId,
          taskId: task,
          error,
        })

        return error as Error
      }
    },
    models: catalogs.models,
    titanId,
    titan,

    compact: async ({
      card: ref,
    }) => {
      const card = findCard({
        state: loadTitan({ titanId }).state,
        ref,
      })
      const operation = activeCompaction({ card })

      if (!operation) {
        return { stopped: 'none: no compaction is running' }
      }

      const entry = card.agent && live.get(sessionId({ agent: card.agent }))

      if (!entry?.session) {
        throw new TitanError({
          code: 'NO_ROUTE',
          message: 'The compact session is unavailable',
        })
      }

      await interruptEntry({ entry })

      return { stopped: 'compaction' }
    },
    upgrade: async ({
      id,
      now,
    }) => {
      const operation = now ? upgrades.sendNow({ id }) : await upgrades.request({ id })

      return { operation }
    },
    stop: async ({
      card: ref = TITAN_CARD,
      cancel,
      actor,
    } = {}) => {
      if (cancel) {
        const ownerMessage = loadTitan({ titanId }).state.titanMessages
          ?.find(message => message.id === cancel && message.toOwner && !message.stopped)

        if (ownerMessage) {
          await write({
            fn: ({ writer }) => markMessagesStopped({
              writer,
              messages: [cancel],
              at: at(),
            }),
          })

          return { cancelled: cancel }
        }

        const refusedRemoved = await write({
          fn: ({ writer }) => removeRefusedTitanMessage({
            writer,
            message: cancel,
            at: at(),
          }),
        })

        if (refusedRemoved) {
          return { cancelled: cancel }
        }

        const current = loadTitan({ titanId }).state

        if (leftTitanQueue({
          state: current,
          message: cancel,
        })) {
          throw new TitanError({
            code: 'CONFLICT',
            message: 'This message was already sent to Titan',
          })
        }

        if (queuedTitanMessages({ state: current }).some(message => message.id === cancel)) {
          await write({
            fn: ({ writer }) => markMessagesStopped({
              writer,
              messages: [cancel],
              at: at(),
              removed: true,
            }),
          })

          return { cancelled: cancel }
        }

        const listed = titanChatQueue({ state: current }).compactInputs
          .some(input => input.id === cancel && !upgradeCommand({ text: input.text }))

        if (!listed) {
          throw new TitanError({
            code: 'NO_ROUTE',
            message: 'This message is no longer queued for Titan',
          })
        }

        await write({
          fn: ({ writer }) => stopTitanInputs({
            writer,
            ids: [cancel],
            at: at(),
          }),
        })

        return { cancelled: cancel }
      }

      return ref === TITAN_CARD ? await stopTitan() : await stopWorker({
        ref,
        actor,
      })
    },
    usageViews: usageTracker.usageViews,
    usage: usageTracker.usage,
    refreshUsage: usageTracker.refreshUsage,
    start,

    continue: continueInOthrys,

    send,

    set,

    unconfirmed: ({
      card,
      reply,
      text,
    }) => {
      stalls.unconfirmedReplies.set(
        `unconfirmed:${card}:${reply}`,
        {
          card,
          kind: 'not confirmed',
          detail: `the message "${clip({
            text,
            size: UNCONFIRMED_QUOTE_CHARS,
          })}" never showed up in the worker's session after ${MAX_RESENDS} resends`,
        },
      )
    },

    wake,

    queue,

    action,

    thread,

    release: async ({
      task,
      permanent,
    }) => {
      const entries = [...live].filter(([
        , entry,
      ]) => entry.task === task)

      if (starting({ task }) || entries.some(([
        , entry,
      ]) => entry.session === undefined)) {
        return { busy: 'starting' }
      }

      if (!permanent && entries.some(([
        , entry,
      ]) => entry.activity === 'working')) {
        return { busy: 'mid-turn' }
      }

      // A message delivered but not yet taken would be lost with the session.
      const waiting = ({ entry }: { entry: Live }) => entry.pendingDirect.size > 0
        || (entry.session?.snapshot().work.unsettledInputs.length ?? 0) > 0

      if (!permanent && entries.some(([
        , entry,
      ]) => waiting({ entry }))) {
        return { busy: 'taking a message' }
      }

      for (const [
        key,
        entry,
      ] of entries) {
        retire({
          key,
          entry,
          permanent,
        })
      }

      if (permanent) {
        await children.stop({ task })

        if (task !== TITAN_CARD) {
          await taskChildren({
            titanId,
            task,
          }).stop({ task })
        }
      }

      return { released: entries.length }
    },

    reconcile: async ({ state }) => {
      if (!closing() && fenced()) {
        if (quotaNoticesPending({ state: loadTitan({ titanId }).state })) {
          await write({ fn: recordQuotaNotices })
        }

        helper.pause()
        await pauseControl.enforce()
        await pauseControl.resumeQuota()
      }

      if (!closing() && fenced()) {
        cardInputs.reconcile({ state })
        messageQueue.reconcile({ state: loadTitan({ titanId }).state })
      }

      const paused = !mayRun({
        state,
        account: null,
      })

      if (!paused) {
        await syncCompactions({ state })
      }

      if (closing()) {
        return
      }

      state = loadTitan({ titanId }).state

      if (heldInscribeCompact({ state })) {
        releaseCompact({ card: TITAN_CARD })
      }

      titanSessionChanged()

      for (const card of Object.values(state.cards)) {
        const application = toolApplications.get(card.id)
        const attempted = application !== undefined && application.revision === card.toolsRevision
          && (application.attempted || !canRetryTools(application))

        if (fenced() && mayRun({
          state,
          card,
        }) && !attempted && toolApplicationReady({
          state,
          card,
        })) {
          background({
            name: 'tool grant application',
            run: () => host.toolsChanged({ task: card.id }),
          })
        }
      }

      const owned = new Set([
        ...children.tasks(),
        ...trackedTaskTools({ titanId }),
      ])

      for (const card of Object.values(state.cards)) {
        if (card.id === TITAN_CARD || !closedTask({ card })) {
          reaped.delete(card.id)
          continue
        }

        // A later reply reopens a closed task's worker; the end of that turn reaps it again.
        if (reaped.has(card.id)) {
          continue
        }

        const entries = [...live].filter(([
          , entry,
        ]) => entry.task === card.id)

        // A worker that declares its own task done finishes that turn; its end reaps the worker.
        if (closedByWorker({ card }) && entries.some(([
          , entry,
        ]) => entry.activity === 'working')) {
          continue
        }

        for (const [
          key,
          entry,
        ] of entries) {
          retire({
            key,
            entry,
            permanent: true,
          })
        }

        reaped.add(card.id)

        if (owned.has(card.id)) {
          background({
            name: 'closed agent cleanup',
            run: async () => {
              await children.stop({ task: card.id })
              await taskChildren({
                titanId,
                task: card.id,
              }).stop({ task: card.id })
            },
          })
        }
      }

      for (const card of Object.values(state.cards)) {
        const assignment = steeringAssignment({
          card,
          state,
        })
        const previous = observedAssignments.get(card.id)
        observedAssignments.set(
          card.id,
          assignment,
        )

        if (!previous || previous === assignment || !liveTask({ card })
          || card.id === TITAN_CARD || card.agent?.host !== 'othrys' || steeringHeld({ card })
          || stoppedOnRequest({ card }) || !mayRun({
          state,
          card,
        })) {
          continue
        }

        const oldest = pendingSteering({ card })[0]

        if (!oldest) {
          continue
        }

        try {
          await send({
            card: card.id,
            text: '',
            actor: 'othrys',
            steering: oldest.id,
          })
        } catch (error) {
          log({
            level: 'error',
            operation: 'inbox resume',
            titanId,
            taskId: card.id,
            correlationId: oldest.id,
            error,
          })
        }
      }
    },

    recover: async () => {
      try {
        await pauseControl.holdForSettings()
        await recover()
        await pauseControl.followSettings()
      } finally {
        recovered = true
        armWake()
      }
    },

    stopTools: async () => {
      await children.stopAll()
      await stopTaskTools()
    },

    close: async () => {
      closed = true
      automaticInscribe.close()
      unwatchQuota()
      usageTracker.close()
      midTurnChecks.delete(midTurn)
      backgroundChecks.delete(tasksWithBackgroundJobs)
      helper.close()
      stopWake()
      stopRetry()

      for (const timer of toolRetries.values()) {
        clearTimeout(timer)
      }

      stalls.close()
      jobEnds.close()
      reviewChecks.close()
      abortTitanTasks({ titanId })
      controller.abort()

      compaction.close()

      const entries = [...live.values()]
      closeSessions()
      withdrawTaskHost()
      await Promise.race([
        Promise.all(entries.map(entry => entry.consumed)),
        delay(
          CLOSED_SESSION_READ_MS,
          undefined,
          { ref: false },
        ),
      ])
      await children.close()
    },
  }

  const taskOwner: TaskSessionOwner = {
    ...sessionScope,
    retire,
    resumeTools,
    requireMovable({ task }) {
      const entry = [...live.values()].find(entry => entry.task === task)
      const opening = starting({ task }) || reservingTaskCopy({
        titanId,
        task,
      })
        || entry && !entry.session

      if (opening) {
        throw new TitanError({
          code: 'CONFLICT',
          message: `Task ${task} is starting; retry its move after startup settles`,
        })
      }
    },
    suspendTask({ card }) {
      clearTimeout(toolRetries.get(card.id))
      toolRetries.delete(card.id)
      const tools = toolApplications.get(card.id)
      toolApplications.delete(card.id)

      return {
        tools,
        compaction: compaction.suspendTask({ card }),
      }
    },
    adoptTask({
      card,
      handoff,
    }) {
      if (handoff.tools) {
        toolApplications.set(
          card.id,
          handoff.tools,
        )

        if (handoff.tools.retryAt) {
          retryTools({
            task: card.id,
            application: handoff.tools,
          })
        }
      }

      compaction.adoptTask({
        card,
        handoff: handoff.compaction,
      })
    },
  }
  const withdrawTaskHost = registerTaskHost({ owner: taskOwner })

  return host
}
