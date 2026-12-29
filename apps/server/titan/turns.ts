import { nightContext, NIGHT_CONTEXT_ENDED } from '#hypnos/hypnos.service.ts'
import { mayRun, runBlocker, waitsForQuota } from '#pauses/gate.ts'
import { endAccountTry, tryAccount } from '#accounts/account-waits.ts'
import { recordContext } from './file-context.ts'
import { projectsFor } from '#projects/read.ts'

import { createDigestContext } from './digest-context.ts'
import { mainAnswers, sessionCommand } from '#workers/session-seam.ts'
import { refreshLine } from './refresh-line.ts'
import { titanNotice } from './settings-notice.ts'
import { carryConversation } from '#agents/provider-switch.ts'
import { stopTitanInputs } from './stop-inputs.ts'
import type { ShownWithInput } from '#messages/update-queue.ts'
import type { MessageQueue } from '#messages/queue/message-queue.service.ts'
import { titanDeliveryId } from '#messages/received.ts'
import { pendingNotices } from './notices.ts'
import { heldForOwner, pendingWakeItems, wakeItemDue } from './wake-items.ts'
import { contextNoteBlock, turnNotes, contextReportStatus, isUpdate, type ContextNote } from './context-notes.ts'
import { agentChangeText } from './agent-change-text.ts'
import { agentLastUsed, agentSettings, choosesFirstAgent, sameAgent, titanCandidate, runsDifferently, startsFromSummary, withAccount } from './agent-choice.ts'
import { compactionContext } from '#chat/history.ts'
import { heldInscribeCompact, INSCRIBE_ASK, inscribeAskId, inscribeCompactCommand, inscribeOutcome } from '#memory/inscribe-compact.ts'
import { ownerInputWaiting } from '#memory/automatic-inscribe.ts'
import { automaticInscribeInput } from '#memory/names.ts'
import { failTitanInput, untakenByTitan } from '#messages/received.ts'
import { titanConfig } from './config.ts'
import { titanDigest } from './digest.ts'
import { memoryParts, titanMemory } from './digest-memory.ts'
import { titanEvent, reportActor } from './titan.ts'
import { TITAN_CARD } from './identity.ts'
import { taskMention } from '#chat/mentions.ts'
import type { TitanMessage } from './model.ts'
import type { createTitanOperations, createTitanOutage } from './operations.ts'
import type { createWakeQueue } from './wake-queue.ts'
import { currentWakeText, ownerWaitingText, REPLY_RULES, withoutClosingTags } from './wakes.ts'
import { ownerActor, triesAtOnce } from './actors.ts'
import { showTitan, titanHidden } from '#settings/store.ts'
import { log } from '#diagnostics/diagnostics.ts'
import { TITAN_COMMANDS } from '#cli/command-registry.ts'
import { applyDecision } from '#store/decision.ts'
import { titanAgentFolder } from '#store/home-migration.ts'
import type { Host, Live } from '#workers/hosting/host-types.ts'
import { loadTitan } from '#store/store.ts'
import type { TitanState } from '#store/model.ts'
import type { Writer } from '#store/writer.ts'
import { harvestTranscripts } from '#hooks/harvest.ts'
import { activeHelperBatches, pendingHelperBatches, helperLeases } from '#routine-helper/state.ts'
import { setupCheck, setupDigest } from '#setup/check.ts'
import { prepareTitanFolder } from '#setup/skills.ts'
import { background } from '#app/background.ts'
import { startupGrowthCheck } from '#memory/growth.ts'
import { TitanError } from '#store/errors.ts'
import type { Card } from '#tasks/model.ts'
import { decidePush } from '#tasks/push.ts'
import { restartCommand, upgradeCommand } from '#upgrade/model.ts'
import type { upgradeQueue } from '#upgrade/queue.ts'
import { moveNativeSession } from '#workers/session-move.ts'
import type { trackChildren } from '#agents/children.ts'
import { COMPACT_COMMAND, compactCommand } from '#agents/compaction/state.ts'
import type { CompactInput } from '#agents/compaction/model.ts'
import { firstSignInsRead } from '#accounts/first-agents.ts'
import { requireAccount, titanDispatch } from '#accounts/titan-dispatch.ts'
import { markQuotaWaiting } from '#accounts/quota-observation.ts'
import { accountEnvironment } from '#accounts/dispatch.ts'
import { effectiveDispatch, loginFolder } from '#accounts/dispatch-config.ts'
import { TITAN_TURN_POLL_MS, sameChosenSettings } from '#workers/host.ts'
import { decideSessionFacts } from '#workers/session-facts.ts'
import { decideAccountWarning } from './account-warning.ts'
import type { AgentRef, SessionObservation } from '#workers/model.ts'
import type { HostedSession, Provider } from '#agents/provider.ts'
import { providerIdOf } from '#agents/providers.ts'
import { sessionId, withoutInterrupted } from '#workers/session-attachments.ts'
import { copyTagged } from '#messages/tagged-updates.ts'

function conversationContext({
  titanId,
  state,
}: {
  titanId: string
  state: TitanState
}): string {
  const context = compactionContext({ state })

  return [
    context.summary,
    recordContext({ titanId }),
    'Read the recorded conversation after the saved summary before acting. Preserve message identities and order.',
  ].filter(Boolean).join('\n\n')
}

// Titan's turns: admitting and starting one, the context its session opens with, and what Titan's live session does as a turn starts, finishes or ends.
interface ReadReport {
  session: string
  at: string
}

export function createTitanTurns({
  titanId,
  live,
  queuedTitan,
  messageQueue,
  queueEmptied,
  closing,
  restartGivenUp,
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
  readingNotes:contextPresented,
  wakeTasks,
  turnEnded,
  turnOutcome,
  armWake,
  models,
  holdInput,
}: {
  titanId: string
  live: Map<string, Live>
  queuedTitan: Set<string>
  messageQueue: MessageQueue
  queueEmptied(): void
  closing(): boolean
  restartGivenUp(): Promise<void> | undefined
  changed(): void
  queued(): void
  controller: AbortController
  children: ReturnType<typeof trackChildren>
  upgrades: ReturnType<typeof upgradeQueue>
  at(): string
  write<T>({ fn }: { fn: ({ writer }: { writer: Writer }) => T }): Promise<T>
  note({ fn }: { fn: ({ writer }: { writer: Writer }) => void }): void
  record({
    writer,
    agent,
    input,
    actor,
    eventId,
  }: {
    writer: Writer
    agent: AgentRef
    input: SessionObservation
    actor: string
    eventId?: string
  }): void
  stoppedFor: ReturnType<typeof createTitanOperations>['stoppedFor']
  helperPending(): boolean
  providerOf({
    provider,
    taskId,
  }: {
    provider: string
    taskId?: string
  }): Provider
  environment({ titan }: { titan?: boolean }): NodeJS.ProcessEnv
  open({
    card,
    session,
  }: {
    card: Card & { agent: AgentRef }
    session?: HostedSession
  }): Live
  retire({
    key,
    entry,
  }: {
    key: string
    entry: Live
  }): void
  back: ReturnType<typeof createTitanOutage>['back']
  takeRecap: ReturnType<typeof createTitanOutage>['takeRecap']
  startFailed: ReturnType<typeof createTitanOutage>['startFailed']
  readingNotes: Set<string>
  mainTasks: ReturnType<typeof createWakeQueue>['mainTasks']
  wakeTasks: ReturnType<typeof createWakeQueue>['wakeTasks']
  turnEnded: ReturnType<typeof createWakeQueue>['turnEnded']
  turnOutcome: ReturnType<typeof createWakeQueue>['turnOutcome']
  armWake: ReturnType<typeof createWakeQueue>['armWake']
  models: Host['models']
  holdInput({ input }: { input: Omit<CompactInput, 'at'> }): Promise<void>
}) {
  let titanTurn = Promise.resolve()
  let wakeTurn = Promise.resolve()
  let waitingWakes = 0
  // Inputs in the chain: one may still be opening Titan's session before its turn counts as working.
  let entering = 0

  const titanBusy = () => {
    const agent = loadTitan({ titanId }).state.cards[TITAN_CARD]?.agent

    return entering > 0 || Boolean(agent && live.get(sessionId({ agent }))?.activity === 'working')
  }

  // No deadline: a turn has none, and like the wait inside the chain this one ends only when the turn does or Othrys stops.
  const turnEnd = async () => {
    while (!closing() && titanBusy()) {
      await new Promise(resolve => setTimeout(
        resolve,
        TITAN_TURN_POLL_MS,
      ))
    }
  }

  const readContextNote = ({
    note,
    state,
  }: {
    note: ContextNote
    state: TitanState
  }) => {
    if (note.report) {
      const status = contextReportStatus({
        note,
        state,
      })

      if (status === 'helper handling') {
        return
      }

      if (note.task && status !== 'handled') {
        mainTasks.add(note.task)
      }
    }

    contextPresented.add(note.id)
  }

  const reportsRead = new Map<string, ReadReport>()
  const reportsInTurn = new Map<string, ReadReport>()

  const reportsStillInContext = ({
    state,
    session,
  }: {
    state: TitanState
    session: string
  }): Set<string> => {
    const operations = state.cards[TITAN_CARD]?.compaction?.operations ?? []
    const compactions = operations.filter(operation => operation.state === 'done')
      .map(operation => operation.endedAt ?? operation.startedAt)

    return new Set([...reportsRead].filter(([
      , report,
    ]) => report.session === session && compactions.every(compacted => compacted < report.at))
      .map(([id]) => id))
  }

  const helperBatchesPresented = new Set<string>()
  const titanInstructions = () =>
    `You are Titan for Othrys Titan "${titanId}". Your contract is AGENTS.md in your current folder; follow it. Use othrys with --titan ${titanId}; OTHRYS_ACTOR=titan is already set. Projects are folders; your current folder holds only your contract.`

  const digest = async ({
    previousDigest,
    checkpointed = false,
    onlyTasks,
  }: {
    previousDigest?: string
    checkpointed?: boolean
    onlyTasks?: string[]
  } = {}) => {
    const state = loadTitan({ titanId }).state
    const memory = titanMemory({
      titanId,
      state,
      onlyOwner: onlyTasks !== undefined,
    })
    const parts = memoryParts({ memory })
    parts.set(
      'hypnos',
      nightContext({ titanId }),
    )

    if (onlyTasks) {
      return titanDigest({
        records: recordContext({ titanId }),
        titanId,
        state,
        memory: parts,
        removedParts: new Map([
          [
            'hypnos',
            NIGHT_CONTEXT_ENDED,
          ],
        ]),
        onlyTasks,
        previousDigest,
        checkpointed,
      })
    }

    const items = setupCheck({
      titanId,
      readable: projectsFor({ state }),
    })

    return titanDigest({
      records: recordContext({ titanId }),
      previousDigest,
      checkpointed,
      titanId,
      state,
      memory: parts,
      removedParts: new Map([
        [
          'hypnos',
          NIGHT_CONTEXT_ENDED,
        ],
      ]),
      setup: setupDigest({ items }),
    })
  }

  // Titan runs Othrys's own CLI without asking; every other prompt waits in Titan's chat.
  const titanSession = ({
    agent,
    switched = false,
  }: {
    agent?: AgentRef
    switched?: boolean
  }) => {
    const opensNewSession = agent === undefined
    let contextSent = false

    return {
      instructions: titanInstructions(),
      allow: TITAN_COMMANDS,
      toolScope: 'titan' as const,
      main: mainAnswers({
        context: createDigestContext({
          agent: () => agent ?? loadTitan({ titanId }).state.cards[TITAN_CARD]?.agent,
          render: async ({
            previousDigest,
            compacted,
            snapshot,
          }) => {
            const state = loadTitan({ titanId }).state
            const startsSession = !snapshot && (opensNewSession || switched) && !contextSent
            const conversation = opensNewSession && startsSession ? conversationContext({
              titanId,
              state,
            }) : ''

            if (!snapshot) {
              contextSent = true
            }

            const memory = await digest({
              previousDigest,
              checkpointed: true,
            })

            if (!compacted && !startsSession && !snapshot) {
              return memory
            }

            const refresh = refreshLine({ titanId })
            const context = conversation
              ? `Conversation context:\n${withoutClosingTags({ text: conversation })}\n${refresh}`
              : refresh

            return memory.replace(
              /<\/othrys-digest>$/,
              closingTag => `\n${context}\n${closingTag}`,
            )
          },
        }),
      }),
    }
  }

  let stopGeneration = 0
  let opening: AbortController | undefined

  // A turn that a Stop overtook never reaches the agent, so the owner's messages it carried read as stopped.
  const stoppedBefore = ({
    id,
    carried,
  }: {
    id: string
    carried: readonly string[]
  }) => {
    note({
      fn: ({ writer }) => stopTitanInputs({
        writer,
        ids: [
          id,
          ...carried,
        ],
        at: at(),
      }),
    })

    return { state: 'cancelled' as const }
  }

  const waitsForInscribe = ({
    id,
    text,
  }: {
    id: string
    text: string
  }) => {
    const state = loadTitan({ titanId }).state
    const held = heldInscribeCompact({ state })

    if (held && held.id !== id) {
      const inputs = state.cards[TITAN_CARD]?.compaction?.inputs ?? []
      const inputIndex = inputs.findIndex(input => input.id === id)
      const heldIndex = inputs.findIndex(input => input.id === held.id)

      return inputIndex < 0 || inputIndex > heldIndex
    }

    const agent = state.cards[TITAN_CARD]?.agent
    const othrysRunsTitan = !agent || agent.host === 'othrys'

    return inscribeCompactCommand({ text }) && othrysRunsTitan && inscribeOutcome({
      state,
      message: id,
      untaken: untakenByTitan({ live }),
    }).state === 'running'
  }

  const askToInscribe = ({ id }: { id: string }) => {
    const state = loadTitan({ titanId }).state
    const command = state.titanMessages?.find(message => message.id === id) ?? { id }

    background({
      name: 'inscribe ask',
      run: () => titan({
        id: inscribeAskId({ message: command }),
        actor: 'othrys',
        text: INSCRIBE_ASK,
      }),
    })
  }

  const heldWhileHidden = new Map<string, Parameters<Host['titan']>[0]>()

  const releaseHidden = () => {
    const held = [...heldWhileHidden.values()]
    heldWhileHidden.clear()

    for (const input of held) {
      background({
        name: 'Titan input held while hidden',
        run: () => titan(input),
      })
    }
  }

  const titan: Host['titan'] = async ({
    text,
    original,
    actor,
    id,
    release = false,
    selected,
    carried = [],
    resumeSummary,
    wake = false,
  }) => {
    const automatic = actor === 'othrys' && automaticInscribeInput({ id })

    if (!mayRun({
      state: loadTitan({ titanId }).state,
      account: null,
    })) {
      return { state: 'paused' }
    }

    if (reportActor({ actor })) {
      changed()

      return Promise.resolve({ state: 'queued' })
    }

    if (ownerActor({ actor }) && restartCommand({ text })) {
      await upgrades.restart({ id })
      queued()

      return { state: 'queued' }
    }

    if (ownerActor({ actor }) && upgradeCommand({ text })) {
      await upgrades.request({ id })
      queued()

      return { state: 'queued' }
    }

    if (titanHidden({ titanId })) {
      if (!ownerActor({ actor })) {
        heldWhileHidden.set(
          id,
          {
            text,
            original,
            actor,
            id,
            release,
            selected,
            carried,
          },
        )

        return { state: 'queued' }
      }

      await showTitan({
        titanId,
        meta: {
          actor,
          at: at(),
        },
      })
    }

    if (loadTitan({ titanId }).state.titanMessages?.find(message => message.id === id)?.stopped) {
      return { state: 'cancelled' }
    }

    if (automatic && (titanBusy() || queuedTitan.size > 0
      || ownerInputWaiting({ state: loadTitan({ titanId }).state }))) {
      messageQueue.releaseSoon()

      return { state: 'queued' }
    }

    if (ownerActor({ actor }) && !release && waitsForInscribe({
      id,
      text,
    })) {
      const held = loadTitan({ titanId }).state.cards[TITAN_CARD]?.compaction?.inputs ?? []

      if (!held.some(input => input.id === id)) {
        await holdInput({
          input: {
            id,
            text,
            original,
            actor,
            route: 'titan',
            carried,
            agent: selected,
          },
        })
      }

      if (heldInscribeCompact({ state: loadTitan({ titanId }).state })?.id === id) {
        askToInscribe({ id })
      }

      return { state: 'queued' }
    }

    if (ownerActor({ actor }) && inscribeCompactCommand({ text })) {
      const outcome = inscribeOutcome({
        state: loadTitan({ titanId }).state,
        message: id,
        untaken: untakenByTitan({ live }),
      })

      if (outcome.state === 'failed') {
        await write({
          fn: ({ writer }) => failTitanInput({
            writer,
            input: id,
            error: outcome.error,
            at: at(),
          }),
        })

        return { state: 'failed' }
      }

      if (outcome.state === 'running') {
        throw new TitanError({
          message: 'Titan must be hosted by Othrys to run /inscribe-compact',
          code: 'VALIDATION_ERROR',
        })
      }

      return await titan({
        text: COMPACT_COMMAND,
        original: original ?? text,
        actor,
        id,
        release,
        selected,
        carried,
      })
    }

    // While a restart, an upgrade or a compaction stops Titan, everything for it waits in its queue; the recap when it ends tells Titan.
    if (stoppedFor({ id })) {
      queued()

      return Promise.resolve({ state: 'queued' })
    }

    const queuedState = loadTitan({ titanId }).state

    const chooseAgent = () => {
      const { state } = loadTitan({ titanId })

      return withAccount({
        state,
        agent: selected ?? titanCandidate({
          state,
          dispatch: effectiveDispatch().dispatch,
        }),
      })
    }

    const waitsForSignIns = !selected && choosesFirstAgent({ state: queuedState })

    if (!waitsForSignIns) {
      // KEEP: a message that no account can take is refused here, while its sender still waits for the answer.
      chooseAgent()
    }

    const message = queuedState.titanMessages?.find(message => message.id === id) ?? { id }
    const deliveryId = titanDeliveryId({
      message,
      release,
    })

    if (queuedTitan.has(id)) {
      return Promise.resolve({ state: 'queued' })
    }

    const generation = stopGeneration
    queuedTitan.add(id)

    const run = async () => {
      if (waitsForSignIns) {
        await firstSignInsRead()
      }

      const chosenAgent = chooseAgent()

      if (closing()) {
        return { state: 'queued' }
      }

      let state = loadTitan({ titanId }).state

      const pendingWake = pendingWakeItems({state}).some(note => wakeItemDue({note}))
        || pendingNotices({ state }).length > 0

      if (wake && !pendingWake && !helperPending()) {
        return {state:'cancelled'}
      }

      const inputs = [
        id,
        ...carried,
      ]
      const bringsNewMessage = state.titanMessages?.some(message => inputs.includes(message.id)
        && triesAtOnce({ actor: message.actor }) && !waitsForQuota({ message }))

      if (bringsNewMessage) {
        tryAccount({
          account: chosenAgent.account,
          model: chosenAgent.model,
          titanId,
          task: TITAN_CARD,
          inputs,
        })
        state = loadTitan({ titanId }).state
      }

      const blocked = runBlocker({
        state,
        account: chosenAgent.account,
        model: chosenAgent.model,
        inputs,
      })

      if (blocked) {
        if (blocked.account) {
          await write({
            fn: ({ writer }) => markQuotaWaiting({
              writer,
              inputs,
            }),
          })
        }

        return { state: 'paused' }
      }

      if (generation !== stopGeneration) {
        return stoppedBefore({
          id,
          carried,
        })
      }

      if (stoppedFor({ id })) {
        return { state: 'queued' }
      }

      // Removed from the queue while it waited in the chain.
      if (state.titanMessages?.find(message => message.id === id)?.stopped) {
        return { state: 'cancelled' }
      }

      const resumedTurn = /^resume:(\d+)$/.exec(id)
      const session = state.sessions?.[state.config?.titan.session ?? '']
      const finishedThrough = session?.turnFinishedSeq ?? 0

      if (actor === 'othrys' && resumedTurn && finishedThrough >= Number(resumedTurn[1])) {
        return { state: 'cancelled' }
      }

      const config = titanConfig({
        state,
        id: titanId,
      })

      if (automatic && ownerInputWaiting({ state })) {
        messageQueue.releaseSoon()

        return { state: 'queued' }
      }

      if (deliveryId in state.eventIds) {
        return { state: 'queued' }
      }

      const ownerFirst = actor === 'othrys' ? await messageQueue.forWake({ state }) : undefined

      if (ownerFirst === 'yield' && wake) {
        armWake()
        messageQueue.releaseSoon()

        return { state: 'queued' }
      }

      const ownerBatch = typeof ownerFirst === 'object' ? ownerFirst : undefined
      const handed = [
        ...inputs,
        ...ownerBatch?.carried ?? [],
      ]

      const previous = state.cards[TITAN_CARD]
      const used = startsFromSummary({ state }) ? undefined : agentLastUsed({ state })
      const settingsChanged = used && await runsDifferently({
        previous: used,
        next: chosenAgent,
        models: () => models({
          harness: chosenAgent.harness,
          account: chosenAgent.account,
        }),
      })

      if (generation !== stopGeneration) {
        return stoppedBefore({
          id,
          carried,
        })
      }

      const requestedAgent = { ...chosenAgent }

      if (used && !settingsChanged) {
        requestedAgent.model = used.model
        requestedAgent.effort = used.effort
      } else if (used?.harness === chosenAgent.harness && used.account !== chosenAgent.account) {
        requestedAgent.model = chosenAgent.model ?? used.model
        requestedAgent.effort = chosenAgent.effort ?? used.effort
      }

      const automaticYields = automatic && ownerInputWaiting({
        state: loadTitan({ titanId }).state,
      })

      if (automaticYields) {
        messageQueue.releaseSoon()

        return { state: 'queued' }
      }

      await write({
        fn: ({ writer }) => {
          if (previous?.agent?.host === 'othrys') {
            record({
              writer,
              agent: previous.agent,
              input: { activity: 'working' },
              actor,
              eventId: resumedTurn ? `${id}:turn` : undefined,
            })
          } else {
            applyDecision({
              writer,
              decision: decidePush({
                state: writer.state,
                key: TITAN_CARD,
                input: { activity: 'working' },
                meta: {
                  at: at(),
                  actor,
                },
              }),
            })
          }

          for (const message of writer.state.titanMessages ?? []) {
            if (message.quotaWaiting && handed.includes(message.id)) {
              applyDecision({
                writer,
                decision: titanEvent({
                  state: writer.state,
                  cardId: TITAN_CARD,
                  meta: {
                    at: at(),
                    actor: 'othrys',
                  },
                  change: {
                    type: 'titan.input',
                    data: {
                      message: message.id,
                      state: 'sent',
                    },
                  },
                }),
              })
            }
          }
        },
      })
      let prepared: HostedSession | undefined

      try {
        if (previous?.agent && previous.agent.host !== 'othrys') {
          throw new TitanError({
            message: 'This Titan already has an outside agent. Continue it in its own harness.',
            code: 'NO_ROUTE',
          })
        }

        const candidate = requestedAgent
        const {
          name: main,
          account,
        } = requireAccount({
          effective: titanDispatch({ state }),
          harness: candidate.harness,
          prefer: candidate.account,
        })
        const provider = providerIdOf({ harness: candidate.harness })
        const dispatch = account && main ? {
          account: main,
          provider: account.provider,
          folder: loginFolder({ account }),
        } : undefined
        const settings = agentSettings({ agent: candidate })
        const cwd = titanAgentFolder({ titanId })
        prepareTitanFolder({ folder: cwd })
        let card = previous
        const previousAgent = card?.agent
        const running = previousAgent && live.get(sessionId({ agent: previousAgent }))
        // A person's message joins Titan's running turn when the same session takes it; Othrys's own wakes wait for the turn to end.
        const sameSession = previousAgent?.provider === provider
          && previousAgent.account === main
          && sameChosenSettings({
            current: card?.settings,
            chosen: settings,
          })
        const stopping = Boolean(running && running.stopping)
        const joinsTurn = actor !== 'othrys' && sameSession && !stopping

        while (!joinsTurn && previousAgent && running?.activity === 'working'
          && live.get(sessionId({ agent: previousAgent })) === running && !closing()) {
          await new Promise(resolve => setTimeout(
            resolve,
            TITAN_TURN_POLL_MS,
          ))
        }

        if (closing()) {
          throw new Error('Othrys is stopping')
        }

        if (generation !== stopGeneration) {
          return stoppedBefore({
            id,
            carried,
          })
        }

        state = loadTitan({ titanId }).state
        card = state.cards[TITAN_CARD]
        const resumable = card?.agent?.provider === provider
          && !startsFromSummary({ state }) ? card.agent : undefined
        let agent = resumable

        if (resumable && resumable.account !== main) {
          agent = dispatch ? moveNativeSession({
            agent: resumable,
            account: dispatch.account,
            folder: dispatch.folder,
          }) : undefined
        }

        const switchFrom = card?.agent
        const switched = switchFrom && dispatch && switchFrom.provider !== provider
          && !startsFromSummary({ state })
          ? carryConversation({
            agent: switchFrom,
            cwd,
            folder: dispatch.folder,
            to: candidate.harness,
          }) : undefined

        if (switched?.carried && dispatch) {
          agent = {
            provider,
            sessionId: switched.session,
            cwd,
            transcriptPath: switched.path,
            host: 'othrys',
            resume: true,
            account: dispatch.account,
            loginFolder: dispatch.folder,
          }
        }

        const changedSettings = !sameChosenSettings({
          current: card?.settings,
          chosen: settings,
        })

        if (running && previousAgent
          && (!agent || changedSettings || previousAgent.account !== main)) {
          retire({
            key: sessionId({ agent: previousAgent }),
            entry: running,
          })
        }

        if (!agent) {
          background({
            name: 'startup growth',
            run: () => startupGrowthCheck({ titanId }),
          })
        }

        if (!agent || !live.has(sessionId({ agent }))) {
          const attempt = new AbortController()
          opening = attempt
          prepared = await providerOf({
            provider,
            taskId: TITAN_CARD,
          }).open({
            cwd,
            agent,
            settings,
            ...titanSession({
              agent,
              switched: switched?.carried,
            }),
            env: agent?.loginFolder ? accountEnvironment({
              account: {
                provider: candidate.harness,
                folder: agent.loginFolder,
              },
              env: environment({ titan: true }),
            }) : dispatch ? accountEnvironment({
              account: {
                provider: dispatch.provider,
                folder: dispatch.folder,
              },
              env: environment({ titan: true }),
            }) : environment({ titan: true }),
            signal: AbortSignal.any([
              controller.signal,
              attempt.signal,
            ]),
            spawned: children.spawned,
          })
          opening = undefined
        }

        if (generation !== stopGeneration) {
          prepared?.close()

          return stoppedBefore({
            id,
            carried,
          })
        }

        const ref: AgentRef = agent ?? {
          provider,
          sessionId: prepared!.id,
          cwd,
          host: 'othrys',
          ...(prepared?.path ? { transcriptPath: prepared.path } : {}),
          ...(dispatch ? {
            account: dispatch.account,
            loginFolder: dispatch.folder,
          } : {}),
        }
        const claimed = await write({
          fn: ({ writer }) => {
            const meta = {
              at: at(),
              actor,
            }

            if (previousAgent && (!agent || switched?.carried)) {
              harvestTranscripts({
                writer,
                cardIds: [TITAN_CARD],
                at: meta.at,
              })
            }

            applyDecision({
              writer,
              decision: decidePush({
                state: writer.state,
                key: TITAN_CARD,
                input: {
                  attention: withoutInterrupted({
                    attention: writer.state.cards[TITAN_CARD]?.attention ?? [],
                  }),
                },
                meta,
              }),
            })
            const titanCard = writer.state.cards[TITAN_CARD]
            const ranBefore = titanCard?.agent?.account
            applyDecision({
              writer,
              decision: decideSessionFacts({
                state: writer.state,
                session: writer.state.sessions?.[sessionId({ agent: ref })],
                fields: {
                  agent: ref,
                  title: 'Titan',
                  settings,
                  activity: 'working',
                  attention: [],
                },
                source: {
                  adapter: 'othrys',
                  objectId: ref.sessionId,
                  observedAt: at(),
                },
                meta,
              }),
            })
            const warning = decideAccountWarning({
              state: writer.state,
              titanId,
              running: ref.account,
              ranBefore,
              deliveryId,
              at: meta.at,
            })

            if (warning) {
              applyDecision({
                writer,
                decision: warning,
              })
            }

            const current = titanConfig({
              state: writer.state,
              id: titanId,
            })
            const session = sessionId({ agent: ref })
            // The configuration changes only when Titan's session does; otherwise a small event marks the turn.
            const delivery = titanEvent({
              state: writer.state,
              meta: {
                ...meta,
                id: deliveryId,
              },
              cardId: TITAN_CARD,
              change: writer.state.config?.titan.session === session ? {
                type: 'titan.delivered',
                data: { session },
              } : {
                type: 'titan.configured',
                data: {
                  ...current,
                  titan: {
                    ...current.titan,
                    session,
                  },
                },
              },
            })

            applyDecision({
              writer,
              decision: delivery,
            })

            const lastSaved = writer.state.titanAgent

            if (!lastSaved || !sameAgent({
              left: lastSaved,
              right: requestedAgent,
            })) {
              applyDecision({
                writer,
                decision: titanEvent({
                  state: writer.state,
                  cardId: TITAN_CARD,
                  meta,
                  change: {
                    type: 'titan.agent-used',
                    data: requestedAgent,
                  },
                }),
              })

              const changed = lastSaved && agentChangeText({
                before: lastSaved,
                after: requestedAgent,
                accounts: effectiveDispatch().accounts,
              })

              if (changed) {
                applyDecision({
                  writer,
                  decision: titanEvent({
                    state: writer.state,
                    cardId: TITAN_CARD,
                    meta: {
                      at: meta.at,
                      actor: 'othrys',
                    },
                    change: {
                      type: 'titan.message',
                      data: {
                        action: 'send',
                        kind: 'divider',
                        text: changed,
                        titan: current.titan.id,
                      },
                    },
                  }),
                })
              }
            }

            return writer.state.cards[TITAN_CARD] as Card & { agent: AgentRef }
          },
        })
        const entry = open({
          card: claimed,
          session: prepared,
        })
        prepared = undefined

        if (switched?.carried && switched.skipped.length) {
          log({
            operation: 'titan.carry-skipped',
            titanId,
            sessionId: sessionId({ agent: ref }),
            status: switched.skipped.join(', '),
          })
        }

        if (switched && !switched.carried) {
          await titanNotice({
            titanId,
            id: `switch:${id}`,
            at: at(),
            text: `Could not carry the previous agent's conversation: ${switched.reason}. Starting fresh with available context.`,
          })
        }

        const down = loadTitan({ titanId }).state.titanStatus

        if (down?.state === 'down') {
          await back({
            down,
            turn: id,
            titan: config.titan.id,
          })
        }

        const recap = takeRecap({ id })
        const inputText = [
          ownerBatch?.text,
          recap?.text ?? (wake ? currentWakeText({
            state: loadTitan({ titanId }).state,
            titanId,
          }) : text),
        ].filter(Boolean).join('\n\n')

        const helperState = loadTitan({ titanId }).state
        const compacting = compactCommand({ text })
        const pendingBatches = compacting ? [] : pendingHelperBatches({ state: helperState })
        let helperText = ''
        const presentedTasks = pendingBatches.flatMap(batch => batch.tasks)

        if (activeHelperBatches({ state: helperState }).length) {
          helperText = `\n<othrys-wake>${withoutClosingTags({ text: helperLeases({ state: helperState }).join('\n') })}</othrys-wake>`
        }

        if (pendingBatches.length) {
          const tasks = [...new Set(pendingBatches.flatMap(batch => batch.tasks))]
            .map(task => taskMention({
              id: task,
              title: helperState.cards[task]?.title ?? task,
            }))
          const errors = [...new Set(pendingBatches.map(batch => batch.error ?? 'interrupted'))]

          for (const batch of pendingBatches) {
            helperBatchesPresented.add(batch.id)
          }

          const handedBack = pendingBatches.length === 1 ? 'a batch' : `${pendingBatches.length} batches`
          const notice = `The routine helper handed back ${handedBack} for ${tasks.join(', ')}: ${errors.join('; ')}`
          helperText += `\n<othrys-wake>${withoutClosingTags({ text: notice })}. These tasks are yours now: check their current state before acting, because earlier actions may have completed.</othrys-wake>`
        }

        const continuingTurn = joinsTurn && running?.activity === 'working'
        const contextState = loadTitan({ titanId }).state
        const pendingNotes = (contextState.contextNotes ?? []).filter(note => {
          const legacyHelperOutcome = !note.report && note.task !== undefined
            && note.id.endsWith(`:${note.task}`) && note.text.startsWith('Routine helper, ')

          const card = contextState.cards[note.task ?? '']
          const available = !card || !card.hidden && mayRun({
            state:contextState,
            card,
            account:null,
          })

          return available && !legacyHelperOutcome && (ownerActor({actor}) || !heldForOwner({
            state:contextState,
            note,
          }))
        })
        const joinedNotes = pendingNotes.filter(note =>
          note.helper && !note.shown && isUpdate({ note }))
        const turnPending = continuingTurn ? joinedNotes : pendingNotes
        const notes = compacting ? [] : turnPending
        const session = sessionId({ agent: claimed.agent })
        const given = turnNotes({
          notes,
          state: contextState,
          read: reportsStillInContext({
            state: contextState,
            session,
          }),
        })
        const context = contextNoteBlock({
          given,
          records: recordContext({ titanId }),
          state: contextState,
        })
        const {
          updates,
          context: asides,
          routine,
        } = given

        for (const id of given.inFull) {
          reportsInTurn.set(
            id,
            {
              session,
              at: at(),
            },
          )
        }

        const shownNotes = [
          ...updates,
          ...asides.filter(note => !isUpdate({ note })),
          ...routine,
        ]

        for (const note of shownNotes) {
          readContextNote({
            note,
            state: contextState,
          })
        }

        if (updates.some(note => !note.presented)) {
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
                  type: 'titan.presented',
                  data: { ids: updates.map(note => note.id) },
                },
              }),
            }),
          })
        }

        const replyRules = updates.some(note => note.helper) && !inputText.includes(REPLY_RULES)
          ? `<othrys-wake>${REPLY_RULES}</othrys-wake>` : ''

        const waitingOnOwner = ownerActor({ actor }) ? ownerWaitingText({ state: contextState }) : ''

        if (closing()) {
          throw new Error('Othrys is stopping')
        }

        entry.activity = 'working'

        for (const task of [
          ...wakeTasks.get(id) ?? [],
          ...presentedTasks,
        ]) {
          mainTasks.add(task)
        }

        if (generation !== stopGeneration) {
          return stoppedBefore({
            id,
            carried,
          })
        }

        const listed = [
          ...recap?.carried ?? carried,
          ...ownerBatch?.carried ?? [],
        ]
        entry.carried.set(
          id,
          listed,
        )
        entry.untaken.add(id)
        sessionCommand({
          entry,
          command: {
            kind: 'send',
            input: {
              text: compacting ? text : [
                context,
                waitingOnOwner && `<othrys-context>${waitingOnOwner}</othrys-context>`,
                replyRules,
                resumeSummary ? `<othrys-wake>${resumeSummary}</othrys-wake>` : undefined,
                inputText + helperText,
              ].filter(Boolean).join('\n'),
              original: original ?? text,
              id,
              agent: requestedAgent,
              carried: listed,
              shown: {
                notes: shownNotes.map(note => note.id),
                batches: pendingBatches.map(batch => batch.id),
              },
            },
          },
        })

        return { state: 'queued' }
      } catch (error) {
        prepared?.close()

        if (closing()) {
          return { state: 'failed' }
        }

        endAccountTry({
          account: chosenAgent.account,
          titanId,
          task: TITAN_CARD,
        })

        if (generation !== stopGeneration) {
          return stoppedBefore({
            id,
            carried,
          })
        }

        return await startFailed({
          error,
          previous,
          id,
          actor,
          titan: config.titan.id,
        })
      }
    }

    const enter = () => {
      const previous = titanTurn
      entering += 1
      titanTurn = (async () => {
        try {
          await previous
          await restartGivenUp()
          await run()
        } catch (error) {
          log({
            level: 'error',
            operation: 'titan.turn',
            titanId,
            correlationId: id,
            error,
          })
        } finally {
          entering -= 1
          queuedTitan.delete(id)

          if (!queuedTitan.size) {
            messageQueue.releaseSoon()
            queueEmptied()
          }
        }
      })()
    }

    // An Othrys wake waits for the running turn outside the chain, so owner messages sent meanwhile still join that turn.
    if (actor === 'othrys' && (waitingWakes > 0 || titanBusy())) {
      waitingWakes += 1
      const previous = wakeTurn
      wakeTurn = (async () => {
        await previous

        try {
          await turnEnd()
        } catch (error) {
          log({
            level: 'error',
            operation: 'titan.wake-wait',
            titanId,
            correlationId: id,
            error,
          })
        }

        waitingWakes -= 1
        enter()
      })()
    } else {
      enter()
    }

    return Promise.resolve({ state: 'queued' })
  }

  const startedByOwner = ({ answers }: { answers: string[] }) => {
    const messages = loadTitan({ titanId }).state.titanMessages ?? []
    const opener = ({ message }: { message: TitanMessage }) =>
      answers.includes(message.id)
    const ownerMessage = ({ message }: { message: TitanMessage }) =>
      ownerActor({ actor: message.actor })

    return messages.some(message => opener({ message })
    && ownerMessage({ message }))
  }

  const turnFinished = ({
    entry,
    answering,
  }: {
    entry: Live
    answering: string[]
  }) => {
    const texts = entry.replies.texts()
    note({
      fn: ({ writer }) => copyTagged({
        writer,
        texts,
        asks: answering,
        at: at(),
        turn: entry.session?.snapshot().outcome?.turn,
      }),
    })
  }

  const recordTurnEnd = ({
    writer,
    card,
    activity,
  }: {
    writer: Writer
    card: Card
    activity: string
  }) => {
    if (card.id === TITAN_CARD && activity === 'finished') {
      const session = card.agent && live.get(sessionId({ agent: card.agent }))?.session
      const outcome = session?.snapshot().outcome
      const failed = !!outcome && outcome.status !== 'completed'

      if (outcome) {
        turnOutcome({
          turn: outcome.turn,
          failed: outcome.status === 'failed',
        })
      }

      for (const note of writer.state.contextNotes ?? []) {
        if (note.report && contextReportStatus({
          note,
          state: writer.state,
        }) === 'helper handling') {
          contextPresented.delete(note.id)
        }
      }

      if (!failed) {
        for (const [
          id,
          report,
        ] of reportsInTurn) {
          reportsRead.set(
            id,
            report,
          )
        }
      }

      reportsInTurn.clear()

      if (contextPresented.size > 0) {
        const seenOnce = new Set((writer.state.contextNotes ?? [])
          .flatMap(note => contextPresented.has(note.id) && note.deliveries === 1 ? [note.id] : []))
        applyDecision({
          writer,
          decision: titanEvent({
            state: writer.state,
            cardId: TITAN_CARD,
            meta: {
              at: at(),
              actor: 'othrys',
            },
            change: {
              type: 'titan.context-delivered',
              data: {
                through: 0,
                ids: [...contextPresented],
                ...(failed ? { failed } : {}),
              },
            },
          }),
        })
        contextPresented.clear()

        for (const note of writer.state.contextNotes ?? []) {
          const countsAsMissed = !note.checkOnce && !note.quotaAccount
          const missedNow = note.deliveries === 2 && seenOnce.has(note.id)

          if (note.task && countsAsMissed && missedNow) {
            log({
              level: 'warn',
              operation: 'titan.update-missed',
              titanId,
              taskId: note.task,
            })
          }
        }
      }

      const batches = [...helperBatchesPresented]

      if (outcome?.status === 'completed' && batches.length) {
        applyDecision({
          writer,
          decision: titanEvent({
            state: writer.state,
            cardId: TITAN_CARD,
            meta: {
              at: at(),
              actor: 'othrys',
            },
            change: {
              type: 'titan.helper-acknowledged',
              data: { batches },
            },
          }),
        })
      }

      helperBatchesPresented.clear()
    }
  }

  const stillShown = ({
    notes,
    batches,
  }: ShownWithInput) => {
    for (const id of notes) {
      contextPresented.add(id)
    }

    for (const id of batches) {
      helperBatchesPresented.add(id)
    }
  }

  const recordInterruptedSessionEnd = () => background({
    name: 'Titan session end',
    run: async () => {
      const ids = [...contextPresented]
      contextPresented.clear()
      reportsInTurn.clear()

      if (ids.length) {
        turnOutcome({ failed: true })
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
                type: 'titan.context-delivered',
                data: {
                  through: 0,
                  ids,
                  failed: true,
                },
              },
            }),
          }),
        })
      }

      armWake()
      messageQueue.releaseSoon()
    },
  })

  return {
    cancel: () => {
      stopGeneration += 1
      opening?.abort()
      opening = undefined
    },
    digest,
    titanSession,
    titan,
    releaseHidden,
    stillShown,
    startedByOwner,
    turnFinished,
    activityChanged: turnEnded,
    recordTurnEnd,
    turnRecorded: armWake,
    sessionEnded: recordInterruptedSessionEnd,
  }
}
