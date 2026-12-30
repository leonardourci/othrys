import { requireNotPaused, stoppedByLimit } from '#pauses/gate.ts'
import { accountOut } from '#accounts/account-waits.ts'
import { inform } from '#cli/command-notices.ts'
import { requireHandoffAvailable } from './handoff-checkout.ts'
import { taskLease } from '#routine-helper/leases.ts'
import { copySettling, requireCopyAvailable } from '#projects/copy-lease.ts'
import { startBlockers } from '#tasks/dependencies.ts'
import { noteOnce } from '#tasks/notes.ts'
import type { Blocker } from '#tasks/holds.ts'
import { startSettled } from '#accounts/account-room.ts'
import { dispatchTask, ruleCandidates, startCandidates, type DispatchChoice, type Override } from '#accounts/dispatch.ts'
import { modelIds, type ModelOption } from '#agents/provider.ts'
import { harnessAccounts } from '#accounts/account-choice.ts'
import { effectiveDispatch } from '#accounts/dispatch-config.ts'
import { randomUUID } from 'node:crypto'
import type { TitanState } from '#store/model.ts'
import type { Meta } from '#cli/command-meta.ts'
import { checkRevision, findCard } from '#tasks/push-rules.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { TitanError } from '#store/errors.ts'
import type { Card } from '#tasks/model.ts'
import { taskFolder } from '#projects/copy-create.ts'
import { harnessOf, HARNESSES, type Harness } from '#agents/providers.ts'
import { canonical } from '#store/paths.ts'
import { askHost } from '#app/server-state.ts'
import { loadTitan } from '#store/store.ts'
import { withWriter } from '#store/writer.ts'
import type { Output } from '#cli/cli-support.ts'
import { applyDecision } from '#store/decision.ts'
import { CONTINUE_STOPPED_WORK, previousSessionNote, taskPrompt } from './worker-brief.ts'
import { bringPackagesBack } from './packages-back.ts'
import { beginStart, isStarting } from './running-starts.ts'
import { taskTempEnvironment } from '#tasks/temp-folder.ts'
import { namedProjectCommand, startCommand } from './start-command.ts'
import { decideQueue } from './queue-decisions.ts'
import { sendReply } from '#messages/reply.ts'
import { startLimit, type TitanLimit } from '#titan/limit.ts'
import { flagGiven } from './cli.ts'

const VIAS = [
  'othrys',
  'command',
] as const
type Via = (typeof VIAS)[number]

export function startRoute({
  via,
  commandName,
  replacement,
  override,
  tools,
}: {
  via?: string
  commandName?: string
  replacement?: string
  override?: Override
  tools?: string[]
}): Via {
  const chosen = via ?? 'othrys'

  if (!(VIAS as readonly string[]).includes(chosen)) {
    throw new TitanError({
      message: `unknown start route: ${chosen}`,
      code: 'VALIDATION_ERROR',
      help: [`Use --via ${VIAS.join('|')}`],
    })
  }

  const how = chosen as Via

  if (commandName && how !== 'command') {
    throw new TitanError({
      message: '--command needs --via command',
      code: 'VALIDATION_ERROR',
    })
  }

  if (replacement && how !== 'othrys') {
    throw new TitanError({
      message: 'starting fresh from an outside session uses Othrys',
      code: 'VALIDATION_ERROR',
    })
  }

  if (override && how === 'command') {
    throw new TitanError({
      message: '--account, --model, --effort and --fast apply to an agent Othrys starts',
      code: 'VALIDATION_ERROR',
      help: ['Use --via othrys'],
    })
  }

  if (tools?.length && how !== 'othrys') {
    throw new TitanError({
      message: 'Tool grants require the othrys launch route',
      code: 'VALIDATION_ERROR',
    })
  }

  return how
}

export function startRecorded({
  state,
  id,
}: {
  state: TitanState
  id: string
}): boolean {
  return [
    `${id}:attach`,
    `${id}:started`,
  ].some(recorded => Object.hasOwn(
    state.eventIds,
    recorded,
  ))
}

function queuedRefusal({
  task,
  session,
}: {
  task: string
  session: string
}) {
  return new TitanError({
    message: `task ${task} is queued behind worker ${session}`,
    code: 'CONFLICT',
    help: [`Remove ${task} from the queue in the UI before giving it its own worker.`],
  })
}

function requireLiveTask({
  card,
  ref,
}: {
  card: Card
  ref: string
}): void {
  if (card.id === TITAN_CARD) {
    throw new TitanError({
      message: `task not found: ${ref}`,
      code: 'NOT_FOUND',
      help: ['Use othrys titan'],
    })
  }

  if (card.hidden) {
    inform({
      task: card.id,
      reason: 'Worker action requested on a hidden task',
      clear: `Review the visibility of task ${card.id} in the UI.`,
    })
  }
}

export function freeTask({
  state,
  ref,
}: {
  state: TitanState
  ref: string
}): Card {
  const card = findCard({
    state,
    ref,
  })

  requireLiveTask({
    card,
    ref,
  })

  if (card.queue) {
    throw queuedRefusal({
      task: card.id,
      session: card.queue.session,
    })
  }

  if (card.sessionIds?.length) {
    throw new TitanError({
      message: `task ${card.id} already has an attached agent: ${card.sessionIds.join(', ')}`,
      code: 'SESSION_CONFLICT',
      help: [`Detach the worker in the UI or reply with \`othrys send --task ${card.id} --about <kind> --text "<message>"\``],
    })
  }

  return card
}

// The harness catalogs the Titan's server reads; one it cannot read is left out, so its models are not checked.
async function hostedOffers({
  titanId,
  harnesses,
  limit,
}: {
  titanId: string
  harnesses: Harness[]
  limit: TitanLimit
}): Promise<Partial<Record<Harness, string[]>>> {
  const offers: Partial<Record<Harness, string[]>> = {}
  const effective = {
    ...effectiveDispatch(),
    limit,
  }
  const catalogs = [...new Set(harnesses)].flatMap(harness => {
    const names = harness === 'agent' ? [] : harnessAccounts({
      effective,
      harness,
    })

    return (names.length ? names : [undefined]).map(account => ({
      harness,
      account,
    }))
  })

  await Promise.all(catalogs.map(async ({
    harness,
    account,
  }) => {
    try {
      const { models } = await askHost({
        titanId,
        body: {
          action: 'models',
          harness,
          account,
        },
      }) as { models: ModelOption[] }
      offers[harness] = [
        ...offers[harness] ?? [],
        ...modelIds({ models }),
      ]
    } catch (error) {
      if (error instanceof TitanError && error.code === 'NOT_RUNNING') {
        throw error
      }
    }
  }))

  return offers
}

const START_FLAG_NAMES = {
  via: '--via',
  level: '--level',
  harness: '--harness',
  override: '--account, --model, --effort or --fast',
  once: '--once',
  tools: '--tool',
  folder: '--folder',
  inPlace: '--in-place',
  commandName: '--command',
}

type StartFlag = keyof typeof START_FLAG_NAMES

function unappliedFlags({ given }: { given: Record<StartFlag, unknown> }): string[] {
  return Object.entries(START_FLAG_NAMES)
    .filter(([name]) => flagGiven({ value: given[name as StartFlag] }))
    .map(([
      , flag,
    ]) => flag)
}

async function steerAttached({
  titanId,
  card,
  worker,
  prompt,
  unapplied,
  meta,
}: {
  titanId: string
  card: Card
  worker: string
  prompt?: string
  unapplied: string[]
  meta: Meta
}): Promise<Output> {
  const receipt = {
    task: card.id,
    worker,
    ...(unapplied.length ? {
      unapplied,
      reason: `worker ${worker} is already attached, so its start flags were not applied`,
    } : {}),
  }
  const help = [
    `Reply with \`othrys send --task ${card.id} --about <kind> --text "<message>"\``,
    'Detach the worker in the UI before starting a new one',
  ]

  if (!prompt) {
    return {
      ...receipt,
      launch: 'running',
      help,
    }
  }

  try {
    const sent = await sendReply({
      titanId,
      request: {
        card: card.id,
        expectedSession: worker,
        text: prompt,
        actor: meta.actor,
        reason: meta.reason,
        id: meta.id ? `${meta.id}:steer` : randomUUID(),
      },
    })

    return {
      ...receipt,
      launch: 'steered',
      delivery: sent.state,
      help,
    }
  } catch (error) {
    if (!(error instanceof TitanError) || error.code !== 'NO_ROUTE') {
      throw error
    }

    return {
      ...receipt,
      launch: 'running',
      delivery: 'not sent',
      blocker: error.message,
      help: [
        ...error.help,
        ...help,
      ],
    }
  }
}

function leaseOrWait({
  titanId,
  task,
}: {
  titanId: string
  task: string
}): { release: () => void } | { waiting: Output } {
  try {
    return {
      release: taskLease({
        titanId,
        task,
        actor: 'main',
      }),
    }
  } catch (error) {
    const otherTurn = error instanceof TitanError && error.code === 'TASK_LEASED' && !copySettling({
      titanId,
      task,
    })

    if (!otherTurn) {
      throw error
    }

    return {
      waiting: {
        task,
        launch: 'waiting',
        blocker: error.message,
        help: error.help,
      },
    }
  }
}

async function leaveQueue({
  titanId,
  card,
  meta,
}: {
  titanId: string
  card: Card
  meta: Meta
}): Promise<string | undefined> {
  const session = await withWriter({
    titanId,
    fn: ({ writer }) => {
      const queued = writer.state.cards[card.id]?.queue?.session

      if (!queued) {
        return undefined
      }

      applyDecision({
        writer,
        decision: decideQueue({
          state: writer.state,
          task: card.id,
          meta: {
            ...meta,
            id: meta.id ? `${meta.id}:unqueue` : undefined,
            ifRevision: undefined,
          },
        }),
      })

      return queued
    },
  })

  return session && `was queued behind worker ${session}; it now gets its own worker`
}

async function noteOpen({
  titanId,
  task,
  open,
  meta,
}: {
  titanId: string
  task: string
  open: Blocker[]
  meta: Meta
}): Promise<void> {
  if (!open.length) {
    return
  }

  await noteOnce({
    titanId,
    task,
    source: 'othrys:start',
    text: [
      'Started with these still open:',
      ...open.map(item => `- ${item.reason}. ${item.clear}`),
    ].join('\n'),
    meta,
  })
}

export async function startTask({
  titanId,
  task,
  via,
  level,
  ask,
  harness,
  override,
  once,
  tools,
  prompt,
  folder: given,
  inPlace,
  replacement,
  inputId,
  commandName,
  meta,
}: {
  titanId: string
  task: string
  replacement?: string
  inputId?: string
  commandName?: string
  via?: string
  level?: string
  ask?: string
  harness?: string
  override?: Override
  once?: boolean
  tools?: string[]
  prompt?: string
  folder?: string
  inPlace?: boolean
  meta: Meta
}): Promise<Output> {
  const how = startRoute({
    via,
    commandName,
    replacement,
    override,
    tools,
  })
  const state = loadTitan({ titanId }).state
  const card = findCard({
    state,
    ref: task,
  })

  requireNotPaused({
    state,
    card,
  })
  const choosesAgent = Boolean(level || harness || override?.account || override?.model)
  const idle = stoppedByLimit({ card }) || (card.sessionActivity ?? card.activity) !== 'working'
  const spent = card.agent?.account
  const mayLeave = how === 'othrys' && choosesAgent && idle && !replacement && override?.account !== spent
  const leavesSpentAccount = mayLeave && spent !== undefined && accountOut({
    account: spent,
    model: override?.model ?? card.settings?.model,
  })

  requireHandoffAvailable({
    titanId,
    task: card.id,
  })

  requireCopyAvailable({
    titanId,
    task: card.id,
  })

  if (meta.id && startRecorded({
    state,
    id: meta.id,
  })) {
    return {
      task: card.id,
      event: 'none: duplicate',
      help: ['This start was already recorded; nothing was started again'],
    }
  }

  const worker = card.sessionIds?.[0]

  if (worker && leavesSpentAccount) {
    replacement = worker
    given ??= card.folder

    const provider = override?.account && effectiveDispatch().accounts[override.account]?.provider
    const movesOnlyAccount = !level && provider === harnessOf({ provider: card.agent!.provider })

    if (movesOnlyAccount) {
      override = {
        model: card.settings?.model,
        effort: card.settings?.effort,
        ...override,
      }
    }

    prompt = [
      previousSessionNote({
        titanId,
        card,
      }),
      prompt,
    ].filter(Boolean).join('\n\n')
  }

  if (worker && !replacement) {
    requireLiveTask({
      card,
      ref: task,
    })
    checkRevision({
      card,
      ifRevision: meta.ifRevision,
    })

    return steerAttached({
      titanId,
      card,
      worker,
      prompt: prompt ?? (stoppedByLimit({ card }) ? CONTINUE_STOPPED_WORK : undefined),
      unapplied: unappliedFlags({
        given: {
          via,
          level,
          harness,
          override,
          once,
          tools,
          folder: given,
          inPlace,
          commandName,
        },
      }),
      meta,
    })
  }

  const leased = leaseOrWait({
    titanId,
    task: card.id,
  })

  if ('waiting' in leased) {
    return leased.waiting
  }

  const release = leased.release
  const startsAlready = isStarting({ task: card.id })
  const start = beginStart({ task: card.id })

  try {
    const guided = async ({
      started,
      unqueued,
    }: {
      started: Output
      unqueued?: string
    }): Promise<Output> => {
      const current = loadTitan({ titanId }).state
      const open = startBlockers({
        state: current,
        card: findCard({
          state: current,
          ref: card.id,
        }),
      })

      await noteOpen({
        titanId,
        task: card.id,
        open,
        meta,
      })

      return {
        ...started,
        ...(open.length ? { open } : {}),
        ...(unqueued ? { unqueued } : {}),
      }
    }

    checkRevision({
      card,
      ifRevision: meta.ifRevision,
    })

    let dispatch: DispatchChoice | undefined

    if (how !== 'command') {
      const { dispatch: effective } = effectiveDispatch()
      const list = harness ? startCandidates({
        dispatch: effective,
        level,
        harness,
        override,
      }) ?? []
        : override?.model ? HARNESSES.map(harness => ({
          harness,
          model: override.model,
        }))
          : ruleCandidates({
            dispatch: effective,
            level,
          }) ?? []

      const named = list.filter(c => (!harness || c.harness === harness)
        && (override?.model || c.model))
      const limit = startLimit({
        replacement,
        titanId,
        state: loadTitan({ titanId }).state,
        card,
        folder: canonical({ path: given }),
      })

      const offers = await hostedOffers({
        titanId,
        harnesses: named.map(c => c.harness),
        limit,
      })

      dispatch = await dispatchTask({
        limit,
        once,
        level,
        ask,
        harness,
        override,
        offers,
        task: card.id,
      })
    }

    const agent = dispatch?.candidate
    requireNotPaused({
      state: loadTitan({ titanId }).state,
      card,
    })

    const command = how === 'command' || !agent
    const selectedCommand = commandName
      ? namedProjectCommand({
        state,
        card,
        name: commandName,
      }) : undefined
    const ownsFolder = commandName
      ? selectedCommand?.bringsOwnFolder : Boolean(state.config?.commandOwnsFolder)
    const ownFolder = command && ownsFolder
    start.signal.throwIfAborted()
    const unqueued = await leaveQueue({
      titanId,
      card,
      meta,
    })

    const folder = replacement ? given
      : await taskFolder({
        titanId,
        task,
        folder: given,
        inPlace,
        ownFolder,
        meta,
      })

    start.signal.throwIfAborted()

    if (command) {
      if (startsAlready) {
        throw new TitanError({
          message: `task ${card.id} is already starting`,
          code: 'TASK_STARTING',
          help: ['Wait for the first start, or stop it'],
        })
      }

      if (folder) {
        await bringPackagesBack({
          titanId,
          task: card.id,
          folder,
          env: {
            ...process.env,
            ...taskTempEnvironment({ task: card.id }),
          },
          signal: start.signal,
        })
      }

      // KEEP: What a command of the project starts is not Othrys's to stop.
      start.end()

      return await guided({
        started: await startCommand({
          titanId,
          role: 'worker',
          task,
          prompt,
          folder,
          harness,
          commandName,
          meta,
        }),
        unqueued,
      })
    }

    const launchFolder = canonical({ path: folder })
    const started = await askHost({
      titanId,
      body: {
        action: 'start',
        inputId,
        dispatch,
        tools,
        task: card.id,
        ...(replacement ? { replacement } : {}),
        prompt: await taskPrompt({
          titanId,
          card,
          prompt,
          replacing: replacement,
        }),
        ...(launchFolder ? { folder: launchFolder } : {}),
        id: meta.id ?? randomUUID(),
        actor: meta.actor,
        ...(meta.reason ? { reason: meta.reason } : {}),
      },
    }) as Output

    return await guided({
      started: {
        ...started,
        level: dispatch?.level,
        why: dispatch?.reason,
        warnings: dispatch?.warnings,
      },
      unqueued,
    })
  } catch (error) {
    start.signal.throwIfAborted()

    if (error instanceof TitanError && error.code === 'TASK_STARTING') {
      return {
        task: card.id,
        launch: 'pending',
        blocker: error.message,
        help: error.help,
      }
    }

    throw error
  } finally {
    startSettled({ task: card.id })
    release()
    start.end()
  }
}
