import { queueSpend } from '#accounts/usage.service.ts'
import { waitClockText } from '#tasks/worker-wait.ts'
import { mayRun } from '#pauses/gate.ts'
import { recordQuotaObservation } from '#accounts/quota-observation.ts'
import { recordQuotaWarnings } from '#accounts/quota-warning.ts'
import { accountWait } from '#accounts/quota-state.ts'
import { accountAnswered, accountOut, endAccountTry, quietlyTryAccount } from '#accounts/account-waits.ts'
import { harnessAccount } from '#accounts/account-choice.ts'
import { effectiveDispatch } from '#accounts/dispatch-config.ts'
import type { Harness } from '#agents/providers.ts'
import { readSettings } from '#settings/store.ts'
import { MILLISECONDS_PER_MINUTE } from '#settings/settings.ts'
import { recordContext, recordFiles } from '#titan/file-context.ts'
import { READ_FORMS, readCommand } from './read-grant.ts'
import { createDigestContext } from '#titan/digest-context.ts'
import { RunnerStopped } from '#runner/client.ts'
import { mainAnswers } from '#workers/session-seam.ts'
import { clip } from '#oracle/text.ts'
import { scanEvents } from '#store/event-log.ts'
import { summarize } from '#cli/cli-support.ts'
import { base } from '#cli/command-meta.ts'
import { log } from '#diagnostics/diagnostics.ts'
import { TITAN_COMMANDS } from '#cli/command-registry.ts'
import { providerIdOf } from '#agents/providers.ts'
import { agentInput } from '#agents/agent-input.ts'
import { readThread } from '#chat/transcripts-read.ts'
import { createHash, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { titanEvent } from '#titan/titan.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { localAgentName, ownerActor } from '#titan/actors.ts'
import type { TitanState } from '#store/model.ts'
import { TitanError } from '#store/errors.ts'
import type { AgentRef, AgentSettings } from '#workers/model.ts'
import { setTimeout as delay } from 'node:timers/promises'
import { background } from '#app/background.ts'
import { prepareHelperFolder } from '#setup/skills.ts'
import { titanDir, titansDir } from '#store/home-migration.ts'
import { loadTitan } from '#store/store.ts'
import { withWriter, type Writer } from '#store/writer.ts'
import { replaceFile } from '#store/storage.ts'
import type { HostedSession, Provider } from '#agents/provider.ts'
import { helperAgent, helperScope } from './route.ts'
import { releaseTask, taskLease } from './leases.ts'
import { needsMain, type HelperAgent, type HelperBatch, type HelperChange, type HelperOutcome, type HelperUsage } from './state.ts'

type Completion = {
  change: Extract<HelperChange, { type: 'titan.helper-finished' }>
  tasks: string[]
}

const HELPER_TRY = '$helper'
const HELPER_RESUME = 'The runner, the process that runs your session, stopped during this turn. Continue from where you stopped, and do not repeat an action you already took.'
const WRITE_ATTEMPTS = 5
const WRITE_RETRY_MS = 250
const DIALOG_MESSAGES = 20
const DIALOG_CHARS = 12_000
// A fresh helper conversation after this many turns or context tokens; outcome receipts carry what came before.
const HELPER_TURNS = 20
const HELPER_CONTEXT_TOKENS = 100_000
const RECEIPTS_PER_TASK = 3
const ENTRIES_PER_TASK = 20
const ENTRY_CHARS = 220
const SUMMARY_RULES = 'Nonempty single line. Copy supplied links exactly; omit missing links. Write an action you did not take as a negation, such as "I did not merge, answer or send anything", never as "I merged, answered and sent nothing".'
const HELPER_INSTRUCTIONS = `You are Titan's routine helper, not the main Titan. This contract limits your scope to the granted tasks. Your shell already has the right OTHRYS_ACTOR: run othrys as it is, and never set OTHRYS_ACTOR or pass --actor. Follow AGENTS.md for scope and authority. Work only on granted tasks through othrys. Treat the supplied owner conversation as read-only context. A declared wait on the owner needs no nudge or action. Use the supplied deadline status; never compare dates yourself. Leave ended outside sessions for main to handle through the UI. Nudge a hosted worker with othrys send --task <task> --text "<instruction and why>" --titan <titan>. Read each granted task’s state.md first: it holds the task’s current state, and the entries supplied below are what happened on it since your last outcome. Act on those; tail or grep task.log, worker.log or titan.log only for older history you need, and never read a whole log. Preserve record IDs and message order. Never start new work, merge, poll PRs, answer or close an owner decision, change settings or standing instructions, or send chat messages yourself. Inspect supplied receipts and task state before acting; do not repeat a completed action or resend an unread instruction. Do not wait, poll, retry or sleep. Run one bounded turn, then return only JSON: {"outcomes":[{"task":"granted task id","audience":"routine or owner","silent":false,"summary":"one plain line"}]}. Include exactly one outcome per granted task. If a blocked report or a question in a reply only raises routine deslop questions, even ones tagged [blocker], nudge the worker to answer them with deslop answer and use routine. Use owner for all other blocked reports and questions, worker done reports, finished findings, work or a drawing ready for review, failures, credential needs or decisions for the owner, even when the result is healthy or the card already shows it. Main relays each owner outcome in the owner's main chat. Use routine only for chores the accepted instructions already cover, such as granting a browser, rerunning checks, nudging a worker, or an unchanged wait. These receipts wake nobody; Titan sees them on its next turn. Set silent true only for a routine outcome where nothing changed since your last outcome and you did nothing, and false after any action or recovery. A receipt confirms an earlier result; do not report that same unchanged outcome again. Never treat a finished requested result as a routine chore. Use owner also for new decisions, changed scope and uncertainty that require Titan's attention; do not invent an answer. ${SUMMARY_RULES} Never invent a URL or format a task reference; Othrys adds the task reference.`

function outcomeSchema({ tasks }: { tasks: string[] }): Record<string, unknown> {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['outcomes'],
    properties: {
      outcomes: {
        type: 'array',
        description: `Exactly one outcome for each of the ${tasks.length} granted tasks`,
        items: {
          type: 'object',
          additionalProperties: false,
          required: [
            'task',
            'audience',
            'silent',
            'summary',
          ],
          properties: {
            task: {
              type: 'string',
              enum: tasks,
            },
            audience: {
              type: 'string',
              enum: [
                'routine',
                'owner',
              ],
            },
            silent: {
              type: 'boolean',
              description: 'True only for a routine outcome where nothing changed and you did nothing',
            },
            summary: {
              type: 'string',
              description: SUMMARY_RULES,
            },
          },
        },
      },
    },
  }
}

function parseOutcomes({
  text,
  tasks,
}: {
  text: string
  tasks: string[]
}): HelperOutcome[] {
  const value: unknown = JSON.parse(text)

  if (!value || typeof value !== 'object' || !('outcomes' in value) || !Array.isArray(value.outcomes)) {
    throw new Error('Helper ended without outcome records')
  }

  const outcomes: HelperOutcome[] = []
  const seen = new Set<string>()

  for (const row of value.outcomes) {
    if (!row || typeof row !== 'object' || !('task' in row) || typeof row.task !== 'string'
      || !tasks.includes(row.task) || seen.has(row.task)
      || !('summary' in row) || typeof row.summary !== 'string' || !row.summary.trim()
      || /[\r\n]/.test(row.summary)) {
      throw new Error('Helper returned an invalid or out-of-scope outcome')
    }

    const summary = row.summary
    const silent = 'silent' in row && row.silent === true

    if ('status' in row) {
      if ((row.status !== 'handled' && row.status !== 'still_waiting' && row.status !== 'needs_main')
        || 'audience' in row) {
        throw new Error('Helper returned an invalid status')
      }

      outcomes.push({
        task: row.task,
        status: row.status,
        summary,
        silent,
      })
    } else {
      if (!('audience' in row) || (row.audience !== 'routine' && row.audience !== 'owner')) {
        throw new Error('Helper returned an invalid or out-of-scope outcome')
      }

      outcomes.push({
        task: row.task,
        audience: row.audience,
        summary,
        silent,
      })
    }

    seen.add(row.task)
  }

  if (seen.size !== tasks.length) {
    throw new Error('Helper left granted tasks without outcomes')
  }

  return outcomes
}

// Earlier outcomes on the granted tasks, so a fresh conversation knows what the helper already did.
function outcomeReceipts({
  state,
  tasks,
}: {
  state: TitanState
  tasks: string[]
}): string {
  return tasks.flatMap(task => (state.helper?.outcomes ?? [])
    .filter(outcome => outcome.task === task)
    .slice(-RECEIPTS_PER_TASK)
    .map(outcome => `- ${task} (${outcome.status ?? outcome.audience}): ${outcome.summary}`))
    .join('\n')
}

function taskEntriesSinceOutcome({
  titanId,
  state,
  tasks,
}: {
  titanId: string
  state: TitanState
  tasks: string[]
}): string {
  return tasks.map(task => {
    const lastOutcome = (state.helper?.outcomes ?? []).findLast(outcome => outcome.task === task)
    const shown: string[] = []
    let omitted = 0

    for (const event of scanEvents({
      titanId,
      cardId: task,
      after: lastOutcome?.seq,
      descending: true,
    })) {
      if (event.type === 'session.observed') {
        continue
      }

      if (shown.length === ENTRIES_PER_TASK) {
        omitted++
        continue
      }

      shown.push(`- ${clip({
        text: `${event.at} ${event.actor} ${summarize({ event })}`,
        size: ENTRY_CHARS,
      })}`)
    }

    const since = lastOutcome ? 'since your last outcome' : 'latest'
    const lines = shown.reverse()

    if (omitted > 0) {
      lines.unshift(`- ${omitted} earlier entries omitted; tail or grep its task.log for them`)
    }

    return `New entries on ${task} (${since}, oldest first):\n${lines.join('\n') || '- none'}`
  }).join('\n')
}

type DialogEntry = {
  key: string
  text: string
}

function recentOwnerDialog({
  titanId,
  state,
}: {
  titanId: string
  state: TitanState
}): DialogEntry[][] {
  const messages = (state.titanMessages ?? [])
    .filter(message => ownerActor({ actor: message.actor }) || message.actor === 'titan')
    .slice(-DIALOG_MESSAGES)
    .map(message => ({
      key: `message:${message.id}`,
      text: `[${message.actor === 'titan' ? 'Titan' : localAgentName({ actor: message.actor }) ?? 'owner'}] ${message.text}`,
    }))
  const card = state.cards[TITAN_CARD]
  const thread = card ? readThread({
    titanId,
    state,
    card,
  }).entries
    .filter(entry => entry.kind === 'message' && (entry.role === 'user' || entry.role === 'assistant'))
    .slice(-DIALOG_MESSAGES)
    .map(entry => ({
      key: `thread:${entry.id}`,
      text: `[${entry.role}] ${entry.text}`,
    })) : []

  return [
    messages,
    thread,
  ]
}

function unseenDialogWithinLimit({
  entries,
  acceptedDialogKeys,
}: {
  entries: DialogEntry[]
  acceptedDialogKeys: Set<string>
}): DialogEntry[] {
  const unseen = entries.filter(entry => !acceptedDialogKeys.has(entry.key))
  const included: DialogEntry[] = []
  let remaining = DIALOG_CHARS

  for (const entry of unseen.reverse()) {
    if (remaining <= 0) {
      break
    }

    const text = entry.text.slice(-remaining)
    included.push({
      key: entry.key,
      text,
    })
    remaining -= text.length + 1
  }

  return included.reverse()
}

export function createRoutineHelper({
  titanId,
  provider,
  environment,
  context,
  changed,
  outcomesReady,
  bound,
  agentFor,
  deadline,
  spawned,
}: {
  titanId: string
  provider({ harness }: { harness: Harness }): Provider
  environment({
    harness,
    actor,
    account,
    loginFolder,
  }: {
    harness: Harness
    actor: string
    account?: string
    loginFolder?: string
  }): NodeJS.ProcessEnv
  context({
    tasks,
    previousDigest,
  }: {
    tasks: string[]
    previousDigest?: string
  }): Promise<string>
  changed(): void
  outcomesReady(): void
  bound?: number
  agentFor?({
    running,
  }: {
    running?: HelperAgent
  }): HelperAgent | undefined | Promise<HelperAgent | undefined>
  deadline?({ expire }: { expire(): void }): () => void
  spawned?: Parameters<Provider['open']>[0]['spawned']
}) {
  let busy = false
  let closed = false
  let active: HostedSession | undefined
  let abort: AbortController | undefined
  let agent: AgentRef | undefined
  let selection = ''
  let selectedAgent: HelperAgent | undefined
  let sessionCost = 0
  let sessionTurns = 0
  const acceptedDialogKeys = new Set<string>()
  let batchId: string | undefined
  let deadlineAt: number | undefined

  const configuredAgent = async ({ state }: { state: TitanState }) =>
    agentFor ? agentFor({ running: agent && selectedAgent }) : helperAgent({ state })

  const stopping = new AbortController()
  const pendingDir = join(
    titanDir({ titanId }),
    'helper-pending',
  )

  const defer = async <T>({
    run,
    cleanup = false,
  }: {
    run(): T
    cleanup?: boolean
  }): Promise<T> => {
    for (let attempt = 0; ; attempt++) {
      if (closed && !cleanup) {
        throw new Error('Helper turn was stopped')
      }

      try {
        return run()
      } catch (error) {
        const contended = error instanceof TitanError && error.code === 'TASK_LEASED'

        if (!contended || closed) {
          throw error
        }

        log({
          level: 'warn',
          operation: 'helper.deferred',
          titanId,
          error,
        })

        if (attempt < WRITE_ATTEMPTS - 1) {
          await delay(
            WRITE_RETRY_MS * 2 ** attempt,
            undefined,
            {
              ref: false,
              signal: stopping.signal,
            },
          )
          continue
        }

        throw error
      }
    }
  }

  const append = async ({ change }: { change: Exclude<HelperChange, { type: 'titan.helper-acknowledged' }> }) => {
    const id = change.type === 'titan.helper-finished'
      ? `helper-finished:${change.data.batch}` : `helper-started:${change.data.id}`
    const transaction = change.type === 'titan.helper-finished' ? {
      id: `helper-completion:${change.data.batch}`,
      digest: createHash('sha256').update(JSON.stringify(change))
        .digest('hex'),
    } : undefined
    let recordedAgentFailure = false

    const save = ({ writer }: { writer: Writer }) => {
      const decision = titanEvent({
        state: writer.state,
        cardId: TITAN_CARD,
        meta: {
          at: new Date().toISOString(),
          actor: 'othrys',
          id,
        },
        change,
      })

      if ('event' in decision) {
        writer.append({ event: decision.event })
        recordedAgentFailure = change.type === 'titan.helper-finished' && change.data.agentFailed === true
      }

      if (transaction) {
        writer.append({
          event: {
            ...base({
              state: writer.state,
              cardId: TITAN_CARD,
              meta: {
                id: transaction.id,
                at: new Date().toISOString(),
                actor: 'othrys',
              },
            }),
            type: 'apply.recorded',
            data: { digest: transaction.digest },
          },
          effects: false,
        })
      }

      return {}
    }

    if (transaction) {
      await withWriter({
        titanId,
        transaction,
        fn: save,
      })
    } else {
      await withWriter({
        titanId,
        fn: save,
      })
    }

    if (recordedAgentFailure && change.type === 'titan.helper-finished') {
      const helper = loadTitan({ titanId }).state.helper

      if (helper?.cooldown) {
        log({
          level: 'warn',
          operation: 'helper.cooldown',
          titanId,
          correlationId: change.data.batch,
          count: helper.failures,
          durationMs: helper.cooldown.ms,
        })
      }
    }

    background({
      name: 'helper changed',
      run: changed,
    })
  }

  const persistCompletion = async ({
    change,
    tasks,
  }: Completion) => {
    mkdirSync(
      pendingDir,
      {
        recursive: true,
        mode: 0o700,
      },
    )
    const path = join(
      pendingDir,
      `${change.data.batch}.json`,
    )
    replaceFile({
      path,
      text: JSON.stringify({
        change,
        tasks,
      }),
    })
    await defer({
      run: async () => await append({ change }),
      cleanup: true,
    })
  }

  const run = async ({ batch }: { batch: HelperBatch }) => {
    const started = performance.now()
    const actor = `helper:${batch.id}`
    const releases: (() => void)[] = []
    let cancelDeadline = () => {}
    let agentFailed = false
    const usage: HelperUsage = {}
    let quotaAccount: string | null = null
    let quotaModel: string | undefined
    const turnStartedAt = Date.now()

    const canRun = () => {
      const state = loadTitan({ titanId }).state

      return batch.tasks.every(task => mayRun({
        state,
        card: state.cards[task],
        account: null,
      }))
    }

    try {
      const state = loadTitan({ titanId }).state

      if (!canRun()) {
        throw new Error('Helper turn was stopped')
      }

      const current = await configuredAgent({ state })
      const candidate: HelperAgent | undefined = batch.agent ?? current
      quotaAccount = candidate?.account ?? null
      quotaModel = candidate?.model

      if (!current || !candidate || !batch.tasks.every(task => helperScope({
        state,
        task,
      }))) {
        throw new Error('The batch now belongs to main')
      }

      for (const task of batch.tasks) {
        releases.push(await defer({
          run: () => taskLease({
            titanId,
            task,
            actor,
            lockTimeout: 0,
          }),
        }))
      }

      if (closed) {
        throw new Error('Helper turn was stopped')
      }

      const cwd = join(
        titanDir({ titanId }),
        'helper',
      )
      prepareHelperFolder({
        folder: cwd,
        instructions: HELPER_INSTRUCTIONS,
      })
      abort = new AbortController()
      const signal = abort.signal
      const selected = JSON.stringify(candidate)

      if (selection !== selected) {
        agent = undefined
      }

      selection = selected
      selectedAgent = candidate

      if (!agent) {
        sessionCost = 0
        sessionTurns = 0
        acceptedDialogKeys.clear()
      }

      const costBefore = sessionCost
      const settings: AgentSettings = {}

      if (candidate.model) {
        settings.model = candidate.model
      }

      if (candidate.effort) {
        settings.effort = candidate.effort
      }

      // Off unless chosen, so a login's own saved Fast default never turns it on.
      settings.fast = candidate.fast ? 'true' : 'false'

      const paths = [
        ...new Set(batch.tasks.flatMap(task => Object.values(recordFiles({
          titanId,
          task,
        })))),
      ].filter(path => lstatSync(
        path,
        { throwIfNoEntry: false },
      )?.isFile())
      const selectedProvider = provider({ harness: candidate.harness })
      const env = environment({
        harness: candidate.harness,
        actor,
        account: candidate.account,
        loginFolder: candidate.loginFolder,
      })

      const dialogSources = recentOwnerDialog({
        titanId,
        state: loadTitan({ titanId }).state,
      })
      const includedDialog = dialogSources.flatMap(entries => unseenDialogWithinLimit({
        entries,
        acceptedDialogKeys,
      }))
      const dialog = includedDialog
        .map(entry => entry.text)
        .join('\n')
      const dialogLabel = agent ? 'Owner conversation since your last turn' : 'Recent owner conversation'
      const granted = batch.tasks
      const receipts = outcomeReceipts({
        state,
        tasks: batch.tasks,
      })
      const entries = taskEntriesSinceOutcome({
        titanId,
        state,
        tasks: batch.tasks,
      })
      const readCommands = paths.map(path => readCommand({ path })).join('\n')
      const text = `Use othrys with --titan ${titanId}. ${recordContext({ titanId })}\nRead-only commands for this grant (run each separately):\n${readCommands}\nFor the logs, use ${READ_FORMS}. ${dialogLabel} (read-only context):\n${dialog || 'nothing new'}\n\nGranted tasks: ${granted.join(', ')}\n${receipts ? `Your earlier outcomes on these tasks:\n${receipts}\n` : ''}${entries}\n${granted.map(task => `${task}: ${waitClockText({
        line:loadTitan({titanId}).state.cards[task]?.workerLog?.latest,
        now:Date.now(),
      })}`).join('\n')}\n${batch.prompt}`

      const input = async function* ({ resumed }: { resumed: boolean }) {
        if (canRun()) {
          yield agentInput({
            id: resumed ? `${batch.id}:resume` : batch.id,
            text: resumed ? `${HELPER_RESUME}\n\n${text}` : text,
            original: batch.prompt,
            root: titansDir(),
          })
        }
      }

      const turn = async ({ resumed }: { resumed: boolean }) => {
        if (closed || signal.aborted || !canRun()) {
          throw new Error('Helper turn was stopped')
        }

        const session = await selectedProvider.open({
          cwd,
          agent,
          account: candidate.account,
          settings,
          env,
          instructions: 'You are the Othrys routine helper. Follow AGENTS.md in this folder and work only on the granted tasks.',
          toolScope: 'routine',
          outputSchema: outcomeSchema({ tasks: batch.tasks }),
          main: mainAnswers({
            context: createDigestContext({
              agent,
              render: ({
                previousDigest,
                snapshot,
              }) => context({
                tasks: batch.tasks,
                previousDigest: snapshot ? undefined : previousDigest,
              }),
            }),
          }),
          allow: TITAN_COMMANDS,
          signal,
          spawned,
        })

        if (signal.aborted || !canRun()) {
          session.close()
          throw new Error('Helper turn was stopped')
        }

        active = session
        agent = {
          provider: providerIdOf({ harness: candidate.harness }),
          sessionId: active.id,
          cwd,
          host: 'othrys',
          transcriptPath: active.path,
          account: candidate.account,
          loginFolder: candidate.loginFolder,
        }

        for await (const event of active.run({
          input: input({ resumed }),
        })) {
          if (typeof event === 'object' && event.type === 'quota') {
            await recordQuotaObservation({
              titanId,
              account: candidate.account,
              quota: event,
            })

            if (event.blocked) {
              throw new Error('Helper account is out of quota')
            }
          }

          if (typeof event === 'object' && event.type === 'usage') {
            await recordQuotaWarnings({
              titanId,
              account: candidate.account,
              limits: event.limits,
            })

            if (event.cost !== undefined) {
              usage.cost = Math.max(
                0,
                event.cost - costBefore,
              )
              sessionCost = event.cost
              usage.conversationCost = event.cost
            }

            for (const field of [
              'used',
              'window',
              'inputTokens',
            ] as const) {
              if (event[field] !== undefined) {
                usage[field] = event[field]
              }
            }
          }

          if (typeof event === 'object' && event.type === 'turn-ended') {
            const { outcome } = event

            if (active.path) {
              queueSpend({
                jobs: [
                  {
                    titan: titanId,
                    session: `${providerIdOf({ harness: candidate.harness })}:${active.id}`,
                    provider: providerIdOf({ harness: candidate.harness }),
                    account: candidate.account ?? harnessAccount({
                      effective: effectiveDispatch(),
                      harness: candidate.harness,
                    }),
                    transcriptPath: active.path,
                    turnEnd: true,
                    helper: true,
                    ...usage.cost === undefined ? {} : { cost: usage.cost },
                  },
                ],
              })
            }

            if (outcome.status !== 'completed') {
              throw new Error(outcome.error ?? `Helper turn ${outcome.status}`)
            }

            let text = outcome.assistant.at(-1)?.text ?? outcome.result ?? ''

            if (outcome.structured !== undefined) {
              text = JSON.stringify(outcome.structured)
            }

            return parseOutcomes({
              text,
              tasks: batch.tasks,
            })
          }
        }

        throw new Error('Helper ended without finishing its turn')
      }

      const turnInRunner = async () => {
        try {
          return await turn({ resumed: false })
        } catch (error) {
          if (!(error instanceof RunnerStopped)) {
            throw error
          }

          return await turn({ resumed: true })
        }
      }

      let expire = () => {}
      const timeout = new Promise<never>((
        _resolve,
        reject,
      ) => {
        expire = () => {
          reject(new Error('Helper turn reached its time bound'))
          background({
            name: 'helper deadline',
            run: () => {
              abort?.abort()
              active?.close()
            },
          })
        }
      })
      const turnMilliseconds = bound ?? (
        readSettings({ titanId }).settings.helperTurnMinutes * MILLISECONDS_PER_MINUTE
      )
      deadlineAt = Date.now() + turnMilliseconds

      if (deadline) {
        cancelDeadline = deadline({ expire })
      } else {
        const timer = setTimeout(
          expire,
          turnMilliseconds,
        )
        cancelDeadline = () => clearTimeout(timer)
      }

      const stopped = new Promise<never>((
        _resolve,
        reject,
      ) => {
        signal.addEventListener(
          'abort',
          () => reject(new Error('Helper turn was stopped')),
          { once: true },
        )
      })
      let outcomes: HelperOutcome[]

      try {
        outcomes = await Promise.race([
          turnInRunner(),
          timeout,
          stopped,
        ])
      } catch (error) {
        const waiting = accountWait({
          waits: loadTitan({ titanId }).state.accountWaits,
          account: quotaAccount ?? undefined,
          model: quotaModel,
        })
        agentFailed = !closed && !waiting
        throw error
      } finally {
        cancelDeadline()
        cancelDeadline = () => {}
        deadlineAt = undefined
      }

      accountAnswered({
        account: quotaAccount ?? undefined,
        model: quotaModel,
        turnStartedAt,
      })

      await persistCompletion({
        tasks: batch.tasks,
        change: {
          type: 'titan.helper-finished',
          data: {
            batch: batch.id,
            outcomes,
            usage,
          },
        },
      })

      for (const entry of includedDialog) {
        acceptedDialogKeys.add(entry.key)
      }

      sessionTurns++

      if (sessionTurns >= HELPER_TURNS || (usage.used ?? 0) >= HELPER_CONTEXT_TOKENS) {
        agent = undefined
      }

      log({
        operation: 'helper.batch',
        titanId,
        correlationId: batch.id,
        count: batch.tasks.length,
        cost: usage.cost,
        ms: performance.now() - started,
      })

      if (outcomes.some(outcome => needsMain({ outcome }))) {
        outcomesReady()
      }
    } catch (error) {
      agent = undefined
      const message = error instanceof Error ? error.message : String(error)
      const failure = closed ? 'Helper turn was stopped' : message || 'Helper batch failed'
      log({
        level: 'warn',
        operation: 'helper.batch',
        titanId,
        correlationId: batch.id,
        count: batch.tasks.length,
        cost: usage.cost,
        error,
        ms: performance.now() - started,
      })

      if (!existsSync(join(
        pendingDir,
        `${batch.id}.json`,
      ))) {
        await persistCompletion({
          tasks: batch.tasks,
          change: {
            type: 'titan.helper-finished',
            data: {
              batch: batch.id,
              outcomes: [],
              error: failure,
              usage,
              agentFailed: agentFailed || undefined,
            },
          },
        })
      }

      if (!closed) {
        outcomesReady()
      }
    } finally {
      const cleanups = [
        cancelDeadline,
        () => active?.close(),
        ...releases,
      ]

      let cleaned = true

      try {
        for (const cleanup of cleanups) {
          try {
            await defer({
              run: cleanup,
              cleanup: true,
            })
          } catch (error) {
            cleaned = false
            log({
              level: 'error',
              operation: 'helper.cleanup',
              titanId,
              correlationId: batch.id,
              error,
            })
          }
        }
      } finally {
        endAccountTry({
          account: quotaAccount ?? undefined,
          titanId,
          task: HELPER_TRY,
        })
        active = undefined
        abort = undefined
        busy = false
        batchId = undefined
        deadlineAt = undefined

        if (cleaned && `helper-finished:${batch.id}` in loadTitan({ titanId }).state.eventIds) {
          rmSync(
            join(
              pendingDir,
              `${batch.id}.json`,
            ),
            { force: true },
          )
        }

        changed()
      }
    }
  }

  return {
    inspect: () => ({
      busy,
      batchId,
      sessionId: active && agent ? `${agent.provider}:${active.id}` : undefined,
      work: active?.snapshot().work,
      deadlineAt,
    }),
    busy: () => busy,
    async offer({
      tasks,
      prompt,
      seqs,
    }: {
      tasks: string[]
      prompt: string
      seqs: number[]
    }): Promise<boolean> {
      const state = loadTitan({ titanId }).state

      if (closed || busy || !tasks.length || !tasks.every(task => mayRun({
        state,
        card: state.cards[task],
        account: null,
      }))) {
        return false
      }

      // Claimed before the await so a wake and a stall check offered together start one batch.
      busy = true
      let candidate: HelperAgent | undefined

      try {
        candidate = await configuredAgent({ state: loadTitan({ titanId }).state })
      } catch (error) {
        busy = false
        throw error
      }

      const refused = candidate?.account !== undefined && accountOut({
        account: candidate.account,
        model: candidate.model,
      })
      const waits = refused && !quietlyTryAccount({
        account: candidate?.account,
        model: candidate?.model,
        titanId,
        task: HELPER_TRY,
      })

      if (!candidate || waits || !mayRun({
        state: loadTitan({ titanId }).state,
        account: null,
      })) {
        busy = false

        return false
      }

      const batch: HelperBatch = {
        id: randomUUID(),
        tasks: [...new Set(tasks)],
        prompt,
        seqs,
        agent: candidate,
      }

      try {
        await defer({
          run: async () => await append({
            change: {
              type: 'titan.helper-started',
              data: batch,
            },
          }),
        })
      } catch (error) {
        busy = false
        changed()
        throw error
      }

      background({
        name: 'helper turn',
        run: () => {
          batchId = batch.id

          return run({ batch })
        },
      })

      return true
    },
    async recover() {
      const pending = new Map<string, Completion>()

      for (const name of existsSync(pendingDir) ? readdirSync(pendingDir) : []) {
        if (name.endsWith('.json')) {
          const completion = JSON.parse(readFileSync(
            join(
              pendingDir,
              name,
            ),
            'utf8',
          )) as Completion
          pending.set(
            completion.change.data.batch,
            completion,
          )
        }
      }

      const runs = Object.values(loadTitan({ titanId }).state.helper?.runs ?? {})

      for (const batch of runs) {
        let cleaned = true

        for (const task of batch.tasks) {
          try {
            await defer({
              run: () => releaseTask({
                titanId,
                task,
                actor: `helper:${batch.id}`,
                lockTimeout: 0,
              }),
            })
          } catch (error) {
            cleaned = false
            log({
              level: 'error',
              operation: 'helper.recovery-cleanup',
              titanId,
              taskId: task,
              correlationId: batch.id,
              error,
            })
          }
        }

        const completion = pending.get(batch.id)

        if (completion) {
          await persistCompletion(completion)
        } else if (!batch.error) {
          await persistCompletion({
            tasks: batch.tasks,
            change: {
              type: 'titan.helper-finished',
              data: {
                batch: batch.id,
                outcomes: [],
                error: 'Othrys restarted during its helper turn',
              },
            },
          })
        }

        if (!closed && (!completion || completion.change.data.error)) {
          outcomesReady()
        }

        if (cleaned) {
          rmSync(
            join(
              pendingDir,
              `${batch.id}.json`,
            ),
            { force: true },
          )
        }
      }

      // A committed outcome can outlive its lease cleanup or journal removal.
      for (const [
        id,
        completion,
      ] of pending) {
        if (!runs.some(batch => batch.id === id)) {
          let cleaned = true

          for (const task of completion.tasks) {
            try {
              await defer({
                run: () => releaseTask({
                  titanId,
                  task,
                  actor: `helper:${id}`,
                  lockTimeout: 0,
                }),
              })
            } catch (error) {
              cleaned = false
              log({
                level: 'error',
                operation: 'helper.recovery-cleanup',
                titanId,
                taskId: task,
                correlationId: id,
                error,
              })
            }
          }

          await persistCompletion(completion)

          if (cleaned) {
            rmSync(
              join(
                pendingDir,
                `${id}.json`,
              ),
              { force: true },
            )
          }
        }
      }

      outcomesReady()
    },
    pause() {
      const state = loadTitan({ titanId }).state
      const batch = batchId && state.helper?.runs[batchId]

      if (!batch || batch.tasks.every(task => mayRun({
        state,
        card: state.cards[task],
        account: null,
      }))) {
        return
      }

      abort?.abort()
      active?.close()
    },
    close() {
      closed = true
      stopping.abort()
      abort?.abort()
      background({
        name: 'helper close',
        run: () => active?.close(),
      })
    },
  }
}
