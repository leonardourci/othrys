// Fake Claude Code and Codex replaying a real recorded turn (`pnpm refresh-agent-fixtures`), so Othrys's provider code runs as in use.
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { PassThrough } from 'node:stream'
import type { ModelInfo, Options, SDKControlGetContextUsageResponse, SDKMessage, SDKUserMessage, SDKRateLimitInfo } from '@anthropic-ai/claude-agent-sdk'
import { transcriptPath, type QueryFn } from '#agents/claude.ts'
import type { SpawnCodex } from '#agents/codex.ts'

export const THOUGHT_MS = 50

type Message = Record<string, unknown>

const recording = <T>({ name }: { name: string }) => JSON.parse(readFileSync(
  join(
    import.meta.dirname,
    'fixtures',
    'agents',
    name,
  ),
  'utf8',
)) as T

const LOWERED_CLAUDE_WINDOW = 400_000
const MAX_STOP_BLOCKS = 8
const CODEX_END_MS = 100
const claudeRecording = recording<{
  models: ModelInfo[]
  context: Pick<SDKControlGetContextUsageResponse, 'model' | 'rawMaxTokens'>
  turn: SDKMessage[]
}>({ name: 'claude.json' })
const codexRecording = recording<{
  session: ({
    method: string
    result: Message
  } | { notification: Message })[]
}>({ name: 'codex.json' })

// One agent session as Othrys started it, and everything it heard.
export interface AgentSession {
  id: string
  provider: 'claude' | 'codex' | 'pi'
  resumed: boolean
  cwd: string
  env: NodeJS.ProcessEnv
  received: string[]
  arrivedPrompts?: string[]
  refused?: number[]
  contexts?: string[]
  interrupts?: number
  stopReminders?: string[]
  uuids: (string | undefined)[]
  // Received messages whose turn ended.
  answered: number
  closed: boolean
  die?({ code }?: { code?: number }): Promise<void>
  model?: string
  effort?: string
  // Provider options Othrys supplied when opening the session.
  config?: Record<string, unknown>
  security?: Record<string, unknown>
  turnSecurity?: Record<string, unknown>[]
  instructions?: string
}

interface TurnPlan {
  repeat?: boolean
  quota?: SDKRateLimitInfo
  rateLimits?: Record<string, unknown>
  codexErrorInfo?: string
  codexTurnError?: string
  // The next prompt ending with this text, or the one match accepts, takes the plan.
  text?: string
  match?({ text }: { text: string }): boolean
  reply?: string
  splitReply?: boolean
  partial?: string
  hold?: boolean
  thinks?(): boolean
  refusalReason?: string
  // Claude reports a compaction that lasts until the turn's release, as /compact does; with compactTo it finishes at once.
  compacting?: boolean
  // Compacts to this many tokens: Claude (with compacting) then ends the turn as /compact does once released or stopped; Codex compacts just before the turn ends.
  compactTo?: number
  window?: number
  background?: string[]
  folds?: boolean
  reminded?(): Promise<void>
  beforeStop?(): void
  commandEnds?: Promise<void>
  subAgent?: {
    waitedFor?: boolean
    unnamed?: boolean
    commandEnds?: Promise<void>
    ends?: Promise<void>
  }
  // Codex answers the turn start with an error, so the agent never takes the message.
  refuse?: boolean
  withoutReceipt?: boolean
  claudeTurnError?: string
  claudeErrorResult?: string
  earlierTurnEndsBeforeReceivingInput?: boolean
  tool?: {
    id: string
    name: string
    input: Record<string, unknown>
  }
}

interface Plan extends TurnPlan {
  titan?: string
  wait: Promise<void>
  release(): void
}

export function plans() {
  const waiting: Plan[] = []

  return {
    plan: ({
      titan,
      hold,
      ...turn
    }: TurnPlan & { titan?: string }) => {
      let release = () => {}
      const wait = new Promise<void>(resolve => {
        release = resolve
      })
      waiting.push({
        ...turn,
        titan,
        wait,
        release,
      })

      if (!hold) {
        release()
      }

      return {
        release,
        stop: () => {
          waiting.splice(
            0,
            waiting.length,
            ...waiting.filter(plan => plan.wait !== wait),
          )
        },
      }
    },
    take: ({
      text,
      env,
    }: {
      text: string
      env: NodeJS.ProcessEnv
    }) => {
      const at = waiting.findIndex(plan => (!plan.titan || plan.titan === env.OTHRYS_TITAN)
        && (plan.match ? plan.match({ text }) : text.endsWith(plan.text ?? '')))

      if (waiting[at]?.repeat) {
        return waiting[at]
      }

      return at === -1 ? undefined : waiting.splice(
        at,
        1,
      )[0]
    },
  }
}

const textOf = ({ message }: { message: SDKUserMessage }) => {
  const { content } = message.message

  return typeof content === 'string' ? content : content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
}

function assistantRecord() {
  const found = claudeRecording.turn.find(m => m.type === 'assistant')

  if (!found) {
    throw new Error('The recorded Claude turn holds no assistant message')
  }

  return found
}

export function fakeClaude() {
  const windows = new Map<string, number>()
  const sessions: AgentSession[] = []
  const turns = plans()
  const recordedReply = claudeRecording.turn.flatMap(m => m.type === 'assistant'
    ? m.message.content.flatMap(block => block.type === 'text' ? [block.text] : [])
    : []).join('')
  const recordedAssistant = assistantRecord()
  const models: {
    list: ModelInfo[]
    failure?: string
    reads: number
  } = {
    list: claudeRecording.models,
    reads: 0,
  }

  const query = (({
    prompt,
    options,
  }: {
    prompt: AsyncIterable<SDKUserMessage>
    options: Options
  }) => {
    // A model catalog read opens no session.
    if (options.persistSession === false) {
      return {
        supportedModels: async () => {
          models.reads++

          if (models.failure) {
            throw new Error(models.failure)
          }

          return models.list
        },
        close: () => {},
      }
    }

    if (!options.env?.OTHRYS_HOME) {
      throw new Error('a fake agent started without its own OTHRYS_HOME')
    }

    const id = options.sessionId ?? options.resume!
    let stop: (() => void) | undefined
    const session: AgentSession = {
      id,
      provider: 'claude',
      resumed: Boolean(options.resume),
      cwd: options.cwd!,
      env: options.env,
      received: [],
      arrivedPrompts: [],
      contexts: [],
      stopReminders: [],
      uuids: [],
      answered: 0,
      closed: false,
      model: options.model,
      config: {
        permissionMode: options.permissionMode,
        permissionPrompts: options.permissionPrompts,
        allowDangerouslySkipPermissions: options.allowDangerouslySkipPermissions,
        canUseTool: options.canUseTool,
        tools: options.tools,
        allowedTools: options.allowedTools,
        disallowedTools: options.disallowedTools,
        settingSources: options.settingSources,
        strictMcpConfig: options.strictMcpConfig,
        mcpServers: options.mcpServers,
        plugins: options.plugins,
        settings: options.settings,
      },
    }
    sessions.push(session)
    const transcript = transcriptPath({
      cwd: session.cwd,
      session: id,
      folder: session.env.CLAUDE_CONFIG_DIR,
    })
    mkdirSync(
      dirname(transcript),
      { recursive: true },
    )
    const record = ({
      role,
      text,
      uuid,
      nativeId,
    }: {
      role: string
      text: string
      uuid?: string
      nativeId?: string
    }) => appendFileSync(
      transcript,
      `${JSON.stringify({
        type: role,
        uuid: uuid ?? randomUUID(),
        timestamp: new Date().toISOString(),
        message: {
          role,
          content: role === 'assistant' ? [
            {
              type: 'text',
              text,
            },
          ] : text,
          id: nativeId,
          stop_reason: role === 'assistant' ? 'end_turn' : undefined,
        },
      })}\n`,
    )

    let contextWindow = windows.get(id) ?? claudeRecording.context.rawMaxTokens
    const settings = options.settings
    const configuredCompactWindow = typeof settings === 'object' ? settings.autoCompactWindow : undefined
    let hasReplySinceCompaction = session.resumed

    const reportedContextWindow = () => {
      if (typeof configuredCompactWindow === 'number') {
        return Math.min(
          contextWindow,
          configuredCompactWindow,
        )
      }

      if (hasReplySinceCompaction) {
        return contextWindow
      }

      return Math.min(
        contextWindow,
        LOWERED_CLAUDE_WINDOW,
      )
    }

    // Like the SDK, the fake reads Othrys's messages as they are sent, not one turn at a time.
    const waiting: SDKUserMessage[] = []
    const foldedUuids: string[] = []
    let ended = false, folding = false
    let nudge = () => {}

    const arrived = () => {
      while (folding && waiting.length) {
        const taken = waiting.shift()!
        const text = textOf({ message: taken })
        session.received.push(text)
        session.uuids.push(taken.uuid)
        const timestamp = new Date().toISOString()
        appendFileSync(
          transcript,
          `${JSON.stringify({
            type: 'attachment',
            uuid: randomUUID(),
            timestamp,
            attachment: {
              type: 'queued_command',
              prompt: text,
              source_uuid: taken.uuid,
            },
          })}\n${JSON.stringify({
            type: 'queue-operation',
            operation: 'remove',
            timestamp,
            reason: 'absorbed_mid_turn',
            commandUuid: taken.uuid,
          })}\n`,
        )
        foldedUuids.push(taken.uuid!)
      }

      nudge()
    }

    const reading = (async () => {
      try {
        for await (const message of prompt) {
          session.arrivedPrompts?.push(textOf({ message }))
          waiting.push(message)
          arrived()
        }
      } finally {
        ended = true
        nudge()
      }
    })()

    const runStopHooks = async ({ plan }: { plan?: Plan }) => {
      for (let blocks = 0; blocks < MAX_STOP_BLOCKS; blocks++) {
        const reasons: string[] = []

        for (const matcher of options.hooks?.Stop ?? []) {
          for (const hook of matcher.hooks) {
            const output = await hook(
              {
                hook_event_name: 'Stop',
                stop_hook_active: blocks > 0,
                session_id: id,
                transcript_path: transcript,
                cwd: session.cwd,
              },
              undefined,
              { signal: new AbortController().signal },
            )

            if ('decision' in output && output.decision === 'block' && output.reason) {
              reasons.push(output.reason)
            }
          }
        }

        if (!reasons.length) {
          return
        }

        session.stopReminders?.push(...reasons)
        await plan?.reminded?.()
      }
    }

    // Claude Code ends a stopped turn with an error result.
    const stoppedResult = ({ message }: { message: SDKUserMessage }) => ({
      type: 'result',
      subtype: 'error_during_execution',
      is_error: true,
      errors: ['Request was aborted.'],
      session_id: id,
      user_message_uuids: [
        message.uuid,
        ...foldedUuids.splice(0),
      ],
      queued_turn_count: 0,
      uuid: randomUUID(),
      duration_ms: 0,
      duration_api_ms: 0,
      num_turns: 1,
      total_cost_usd: 0,
      usage: {
        input_tokens: 0,
        output_tokens: 0,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0,
      },
      modelUsage: {},
      permission_denials: [],
    }) as unknown as SDKMessage

    const died = Promise.withResolvers<never>()
    died.promise.catch(() => {})

    session.die = async ({ code = 143 } = {}) => {
      const child = options.spawnClaudeCodeProcess!({
        command: 'sh',
        args: [
          '-c',
          `exit ${code}`,
        ],
        cwd: session.cwd,
        env: session.env,
        signal: new AbortController().signal,
      })
      await new Promise<void>(resolve => child.once(
        'exit',
        () => resolve(),
      ))
      session.closed = true
      died.reject(new Error(`Claude Code process exited with code ${code}`))
    }

    async function* run(): AsyncGenerator<SDKMessage> {
      for (;;) {
        const message = session.closed ? undefined : waiting.shift()

        if (!message) {
          if (ended || session.closed) {
            await reading

            return
          }

          await Promise.race([
            new Promise<void>(resolve => {
              nudge = resolve
            }),
            died.promise,
          ])
          continue
        }

        const nativeId = `msg_${randomUUID()}`
        const text = textOf({ message })
        session.received.push(text)
        session.uuids.push(message.uuid)
        record({
          role: 'user',
          text,
          uuid: message.uuid,
        })
        const plan = turns.take({
          text,
          env: session.env,
        })
        const answer = plan?.reply ?? recordedReply

        folding = Boolean(plan?.folds)

        if (plan?.window !== undefined) {
          contextWindow = plan.window
          windows.set(
            id,
            contextWindow,
          )
        }

        if (plan?.background) {
          yield {
            type: 'system',
            subtype: 'background_tasks_changed',
            tasks: plan.background.map(task => ({
              task_id: task,
              task_type: 'local_bash',
            })),
            uuid: randomUUID(),
            session_id: id,
          } as SDKMessage
        }

        arrived()
        let interrupted = false
        // A planned turn waits for its release, or for Othrys to stop it.
        const stopped = new Promise<void>(resolve => {
          stop = () => {
            interrupted = true
            resolve()
          }
        })
        const held = plan ? Promise.race([
          plan.wait,
          stopped,
          died.promise,
        ]) : undefined

        if (plan?.earlierTurnEndsBeforeReceivingInput) {
          yield {
            ...claudeRecording.turn.find(recorded => recorded.type === 'result')!,
            session_id: id,
            user_message_uuids: [],
            queued_turn_count: 0,
            result: '',
          } as SDKMessage
          await held
        }

        if (plan?.compactTo !== undefined && !plan.compacting) {
          await held
        }

        if (plan?.compacting || plan?.compactTo !== undefined) {
          yield {
            type: 'system',
            subtype: 'status',
            status: 'compacting',
            uuid: randomUUID(),
            session_id: id,
          } as SDKMessage

          if (plan.compactTo === undefined) {
            await held
          }

          yield {
            type: 'system',
            subtype: 'status',
            status: null,
            compact_result: interrupted ? 'failed' : 'success',
            uuid: randomUUID(),
            session_id: id,
          } as SDKMessage
        }

        if (plan?.compactTo !== undefined && !interrupted) {
          appendFileSync(
            transcript,
            `${JSON.stringify({
              type: 'system',
              subtype: 'compact_boundary',
              timestamp: new Date().toISOString(),
              compactMetadata: {
                trigger: plan.compacting ? 'manual' : 'auto',
                postTokens: plan.compactTo,
              },
            })}\n`,
          )

          for (const matcher of options.hooks?.SessionStart ?? []) {
            for (const hook of matcher.hooks) {
              const output = await hook(
                {
                  hook_event_name: 'SessionStart',
                  source: 'compact',
                  session_id: id,
                  transcript_path: transcript,
                  cwd: session.cwd,
                },
                undefined,
                { signal: new AbortController().signal },
              )

              if ('hookSpecificOutput' in output && output.hookSpecificOutput?.hookEventName === 'SessionStart') {
                const context = output.hookSpecificOutput.additionalContext

                if (context) {
                  session.contexts?.push(context)
                  appendFileSync(
                    transcript,
                    `${JSON.stringify({
                      type: 'attachment',
                      timestamp: new Date().toISOString(),
                      attachment: {
                        type: 'hook_additional_context',
                        content: [context],
                      },
                    })}\n`,
                  )
                }
              }
            }
          }

          hasReplySinceCompaction = false
          yield {
            type: 'system',
            subtype: 'compact_boundary',
            compact_metadata: {
              trigger: plan.compacting ? 'manual' : 'auto',
              pre_tokens: 0,
              post_tokens: plan.compactTo,
            },
            uuid: randomUUID(),
            session_id: id,
          } as SDKMessage

          if (plan.compacting) {
            await held

            if (interrupted) {
              yield stoppedResult({ message })
            } else {
              yield {
                ...claudeRecording.turn.find(recorded => recorded.type === 'result')!,
                session_id: id,
                user_message_uuids: [message.uuid],
                queued_turn_count: 0,
                result: '',
              } as SDKMessage
            }

            stop = undefined
            session.answered = session.received.length
            continue
          }
        }

        if (plan?.claudeTurnError) {
          await held
          yield {
            ...stoppedResult({ message }),
            errors: [plan.claudeTurnError],
          } as SDKMessage
          stop = undefined
          session.answered = session.received.length
          continue
        }

        if (plan?.claudeErrorResult) {
          yield {
            ...claudeRecording.turn.find(recorded => recorded.type === 'result')!,
            session_id: id,
            is_error: true,
            user_message_uuids: [message.uuid],
            queued_turn_count: 0,
            result: plan.claudeErrorResult,
          } as SDKMessage
          stop = undefined
          session.answered = session.received.length
          continue
        }

        if (plan?.thinks) {
          const thought = ({ event }: { event: Message }) => ({
            type: 'stream_event',
            event: {
              index: 0,
              ...event,
            },
            parent_tool_use_id: null,
            session_id: id,
            uuid: randomUUID(),
          }) as unknown as SDKMessage
          yield thought({
            event: {
              type: 'content_block_start',
              content_block: {
                type: 'thinking',
                thinking: '',
              },
            },
          })
          const over = held!.then(() => true)

          while (!await Promise.race([
            over,
            delay(
              THOUGHT_MS,
              false,
            ),
          ])) {
            if (plan.thinks()) {
              yield thought({
                event: {
                  type: 'content_block_delta',
                  delta: {
                    type: 'thinking_delta',
                    thinking: 'step ',
                  },
                },
              })
            }
          }

          yield thought({ event: { type: 'content_block_stop' } })
        }

        for (const template of claudeRecording.turn) {
          if (template.type === 'rate_limit_event' && plan?.quota) {
            continue
          }

          const recorded = JSON.parse(JSON.stringify(template).replaceAll(
            recordedAssistant.message.id,
            nativeId,
          )) as typeof template

          if (recorded.type === 'stream_event' && recorded.event.type === 'content_block_delta'
            && recorded.event.delta.type === 'text_delta') {
            const partial = plan?.partial ?? ''

            if (plan?.tool) {
              yield {
                ...recordedAssistant,
                session_id: id,
                uuid: randomUUID(),
                message: {
                  ...recordedAssistant.message,
                  content: [
                    {
                      type: 'tool_use' as const,
                      ...plan.tool,
                    },
                  ],
                },
              } as SDKMessage
            }

            if (partial) {
              yield {
                ...recorded,
                session_id: id,
                event: {
                  ...recorded.event,
                  delta: {
                    type: 'text_delta' as const,
                    text: partial,
                  },
                },
              }
            }

            if (plan?.quota) {
              if (plan.quota.status === 'rejected') {
                session.refused = [
                  ...session.refused ?? [],
                  session.received.length - 1,
                ]
              }

              yield {
                type: 'rate_limit_event',
                uuid: randomUUID(),
                session_id: id,
                rate_limit_info: plan.quota,
              }
            }

            await held

            if (interrupted) {
              break
            }

            yield {
              ...recorded,
              session_id: id,
              event: {
                ...recorded.event,
                delta: {
                  type: 'text_delta' as const,
                  text: answer.slice(partial.length),
                },
              },
            }
          } else if (recorded.type === 'assistant') {
            await held

            if (interrupted) {
              break
            }

            hasReplySinceCompaction = true

            yield {
              ...recorded,
              session_id: id,
              message: {
                ...recorded.message,
                content: [
                  {
                    type: 'text' as const,
                    text: answer,
                    citations: null,
                  },
                ],
              },
            }

            if (plan?.splitReply) {
              const delta = claudeRecording.turn.find(event => event.type === 'stream_event'
                && event.event.type === 'content_block_delta')!
              yield {
                ...delta,
                session_id: id,
                event: {
                  type: 'content_block_start',
                  index: 1,
                  content_block: {
                    type: 'text',
                    text: '',
                  },
                },
              } as SDKMessage
              yield {
                ...delta,
                session_id: id,
                event: {
                  type: 'content_block_delta',
                  index: 1,
                  delta: {
                    type: 'text_delta',
                    text: answer,
                  },
                },
              } as SDKMessage
              yield {
                ...recorded,
                uuid: randomUUID(),
                session_id: id,
                message: {
                  ...recorded.message,
                  content: [
                    {
                      type: 'text',
                      text: answer,
                      citations: null,
                    },
                  ],
                },
              } as SDKMessage
            }
          } else if (recorded.type === 'result') {
            plan?.beforeStop?.()
            await runStopHooks({ plan })
            yield {
              ...recorded,
              session_id: id,
              user_message_uuids: plan?.withoutReceipt ? [] : [
                message.uuid,
                ...foldedUuids.splice(0),
              ],
              queued_turn_count: 0,
              result: answer,
            } as SDKMessage
          } else {
            yield {
              ...recorded,
              session_id: id,
            } as SDKMessage
          }
        }

        stop = undefined
        folding = false

        if (interrupted) {
          yield stoppedResult({ message })
        } else {
          record({
            role: 'assistant',
            nativeId,
            text: answer,
          })

          if (plan?.splitReply) {
            record({
              role: 'assistant',
              nativeId,
              text: answer,
            })
          }
        }

        // Resumed past the last yield only when Othrys asks for more, so Othrys has read the whole turn.
        session.answered = session.received.length
      }
    }

    return Object.assign(
      run(),
      {
        close: () => {
          session.closed = true
          stop?.()
          nudge()
        },
        // Claude Code cancels the messages it has not taken only when asked to.
        interrupt: async ({ cancelQueued }: { cancelQueued?: boolean } = {}) => {
          session.interrupts = (session.interrupts ?? 0) + 1
          const queued = (cancelQueued ? waiting.splice(0) : waiting).map(message => message.uuid!)
          stop?.()

          return cancelQueued ? {
            cancelled: queued,
            still_queued: [],
          } : {
            cancelled: [],
            still_queued: queued,
          }
        },
        getContextUsage: async () => ({
          ...claudeRecording.context,
          rawMaxTokens: reportedContextWindow(),
        }),
        // eslint-disable-next-line othrys/object-params -- Claude SDK owns setting signatures.
        setModel: async (model: string) => {
          session.model = model
        },
        setPermissionMode: async () => {},
        // eslint-disable-next-line othrys/object-params -- Claude SDK owns setting signatures.
        applyFlagSettings: async (settings: { effortLevel?: string }) => {
          session.effort = settings.effortLevel
        },
      },
    )
  }) as unknown as QueryFn

  // The recording holds one request.
  const requestUsage = claudeRecording.turn.flatMap(recorded => recorded.type === 'stream_event' && recorded.event.type === 'message_start'
    ? [recorded.event.message.usage]
    : [])[0]!

  return {
    query,
    sessions,
    plan: turns.plan,
    models,
    reply: recordedReply,
    // The context the recorded turn reports: its request's input and the window Claude Code measures it against.
    context: {
      used: (requestUsage.input_tokens ?? 0) + (requestUsage.cache_creation_input_tokens ?? 0)
        + (requestUsage.cache_read_input_tokens ?? 0),
      window: claudeRecording.context.rawMaxTokens,
    },
  }
}

// An app-server in this process: each request gets its recorded result and the notifications recorded after it.
export function fakeCodex({ config = {} }: { config?: Record<string, unknown> } = {}) {
  let reusedSession: string | undefined
  const starts = new Map<string, {
    wait: Promise<void>
    release(): void
    entered: boolean
    ended(): boolean
    die(): Promise<void>
  }>()
  const sessions: AgentSession[] = []
  const turns = plans()
  const notifications = codexRecording.session.flatMap(entry => 'notification' in entry ? [entry.notification] : [])
  const reply = notifications.filter(n => n.method === 'item/completed')
    .map(n => (n.params as { item: Message }).item)
    .filter(item => item.type === 'agentMessage')
    .map(item => String(item.text))
    .join('')
  const started = codexRecording.session.find(entry => 'method' in entry && entry.method === 'thread/start') as { result: Message }
  const recordedMessageParams = notifications.find(n => n.method === 'item/agentMessage/delta')!.params as Message
  const recordedMessage = recordedMessageParams.itemId as string
  const recordedThread = (started.result.thread as Message).id as string
  const turnStart = codexRecording.session.find(entry => 'method' in entry && entry.method === 'turn/start') as { result: Message }
  const recordedTurn = (turnStart.result.turn as Message).id as string
  const recordedUsage = notifications.find(n => n.method === 'thread/tokenUsage/updated')!
  const recordedUsageParams = recordedUsage.params as Message & {
    tokenUsage: Message & {
      last: Message & { totalTokens: number }
      modelContextWindow: number
    }
  }

  const recorded = ({ method }: { method: string }) => {
    const name = method === 'thread/resume' ? 'thread/start' : method
    const at = codexRecording.session.findIndex(entry => 'method' in entry && entry.method === name)

    if (at === -1) {
      return undefined
    }

    const end = codexRecording.session.findIndex((
      entry,
      i,
    ) => i > at && 'method' in entry)

    return {
      result: (codexRecording.session[at] as { result: Message }).result,
      notifications: codexRecording.session.slice(
        at + 1,
        end === -1 ? undefined : end,
      ).map(entry => (entry as { notification: Message }).notification),
    }
  }

  const writers = new Map<string, object>()
  const ending = new Set<Promise<void>>()

  const spawnCodex: SpawnCodex = ({
    cwd,
    env,
  }) => {
    const session: AgentSession = {
      id: '',
      provider: 'codex',
      resumed: false,
      cwd,
      env,
      received: [],
      contexts: [],
      uuids: [],
      answered: 0,
      closed: false,
    }
    let transcript: string | undefined

    const record = ({
      type,
      payload,
    }: {
      type: string
      payload: Message
    }) => {
      if (transcript && !session.closed) {
        appendFileSync(
          transcript,
          `${JSON.stringify({
            type,
            timestamp: new Date().toISOString(),
            payload,
          })}\n`,
        )
      }
    }

    const stdin = new PassThrough()
    const stdout = new PassThrough()
    const stderr = new PassThrough()
    const requests = createInterface({ input: stdin })
    let exited = false
    let contextWindow = recordedUsageParams.tokenUsage.modelContextWindow
    let activeReplay: {
      id: string
      cancelled: boolean
    } | undefined

    const exit = ({
      code,
      signal,
    }: {
      code: number | null
      signal: NodeJS.Signals | null
    }) => {
      if (!exited) {
        exited = true
        session.closed = true
        requests.close()

        if (activeReplay) {
          activeReplay.cancelled = true
        }

        stdout.end()

        const end = async () => {
          await delay(CODEX_END_MS)

          if (writers.get(session.id) === session) {
            writers.delete(session.id)
          }

          child.emit(
            'exit',
            code,
            signal,
          )
        }

        ending.add(end())
      }
    }

    session.die = async ({ code = 0 } = {}) => exit({
      code,
      signal: null,
    })
    const child = Object.assign(
      new EventEmitter(),
      {
        stdin,
        stdout,
        stderr,
        killed: false,
        kill: () => {
          child.killed = true
          exit({
            code: null,
            signal: 'SIGTERM',
          })

          return true
        },
      },
    )

    const send = ({
      message,
      turn = activeReplay?.id,
    }: {
      message: Message
      turn?: string
    }) => {
      if (!exited) {
        const threadMessage = JSON.stringify(message).replaceAll(
          recordedThread,
          session.id,
        )
        const turnMessage = turn ? threadMessage.replaceAll(
          recordedTurn,
          turn,
        ).replaceAll(
          recordedMessage,
          `${turn}:message`,
        ) : threadMessage
        stdout.write(`${turnMessage}\n`)
      }
    }

    const compact = ({
      tokens,
      turn,
    }: {
      tokens: number
      turn?: string
    }) => {
      record({
        type: 'compacted',
        payload: {
          message: '',
          replacement_history: null,
        },
      })
      const item = {
        type: 'contextCompaction',
        id: randomUUID(),
      }

      for (const method of [
        'item/started',
        'item/completed',
      ]) {
        send({
          turn,
          message: {
            method,
            params: {
              threadId: recordedUsageParams.threadId,
              turnId: recordedUsageParams.turnId,
              item,
            },
          },
        })
      }

      send({
        turn,
        message: {
          ...recordedUsage,
          params: {
            ...recordedUsageParams,
            tokenUsage: {
              ...recordedUsageParams.tokenUsage,
              modelContextWindow: contextWindow,
              last: {
                ...recordedUsageParams.tokenUsage.last,
                totalTokens: tokens,
              },
            },
          },
        },
      })
    }

    let experimentalApi = false

    requests.on(
      'line',
      async line => {
        if (exited) {
          return
        }

        const message = JSON.parse(line) as Message

        if (typeof message.method !== 'string' || message.id === undefined) {
          return
        }

        const params = (message.params ?? {}) as Message

        if (message.method === 'thread/inject_items') {
          for (const item of params.items as Message[]) {
            record({
              type: 'response_item',
              payload: item,
            })
            const text = (item.content as { text?: string }[]).map(block => block.text ?? '').join('\n')
            session.contexts!.push(text)
          }

          send({
            message: {
              id: message.id,
              result: {},
            },
          })

          return
        }

        if (message.method === 'initialize') {
          const declared = params.capabilities as { experimentalApi?: boolean } | null

          experimentalApi = declared?.experimentalApi === true
        }

        if (message.method === 'turn/start' && params.collaborationMode !== undefined && !experimentalApi) {
          send({
            message: {
              id: message.id,
              error: {
                code: -32600,
                message: 'turn/start.collaborationMode requires experimentalApi capability',
              },
            },
          })

          return
        }

        if (message.method === 'initialize' && env.OTHRYS_ACTOR) {
          const held = starts.get(env.OTHRYS_ACTOR)

          if (held) {
            starts.delete(env.OTHRYS_ACTOR)
            held.entered = true
            held.ended = () => exited
            held.die = () => session.die!({ code: 1 })
            await held.wait

            if (exited) {
              return
            }
          }
        }

        if (message.method === 'config/read') {
          send({
            message: {
              id: message.id,
              result: { config },
            },
          })

          return
        }

        if (message.method === 'skills/list') {
          send({
            message: {
              id: message.id,
              result: { data: [] },
            },
          })

          return
        }

        if (message.method === 'thread/resume' && writers.has(String(params.threadId))) {
          send({
            message: {
              id: message.id,
              error: {
                code: -32600,
                message: `thread ${String(params.threadId)} already has an active writer`,
              },
            },
          })

          return
        }

        if (message.method === 'thread/start' || message.method === 'thread/resume') {
          session.model = typeof params.model === 'string' ? params.model : undefined
          session.security = {
            approvalPolicy: params.approvalPolicy,
            sandbox: params.sandbox,
          }
          session.resumed = message.method === 'thread/resume'
          session.config = params.config as Record<string, unknown> | undefined
          session.instructions = params.developerInstructions as string | undefined

          if (session.resumed) {
            session.id = String(params.threadId)
          } else if (reusedSession) {
            session.id = reusedSession
            reusedSession = undefined
          } else {
            session.id = randomUUID()
          }

          writers.set(
            session.id,
            session,
          )
          transcript = join(
            env.CODEX_HOME ?? process.env.CODEX_HOME!,
            'sessions',
            `${session.id}.jsonl`,
          )
          mkdirSync(
            dirname(transcript),
            { recursive: true },
          )
          sessions.push(session)
        }

        let plan: ReturnType<typeof turns.take>

        if (message.method === 'turn/start') {
          if (typeof params.model === 'string') {
            session.model = params.model
          }

          session.turnSecurity ??= []
          session.turnSecurity.push({
            approvalPolicy: params.approvalPolicy,
            sandboxPolicy: params.sandboxPolicy,
            collaborationMode: params.collaborationMode,
          })
        }

        if (message.method === 'turn/start' || message.method === 'turn/steer') {
          const text = ((params.input ?? []) as { text?: string }[]).map(part => part.text ?? '').join('\n')
          session.received.push(text)
          plan = turns.take({
            text,
            env,
          })
        }

        if (plan?.rateLimits) {
          send({
            message: {
              method: 'account/rateLimits/updated',
              params: { rateLimits: plan.rateLimits },
            },
          })
        }

        if (plan?.refuse) {
          session.refused = [
            ...session.refused ?? [],
            session.received.length - 1,
          ]
          await plan.wait

          if (exited) {
            return
          }

          send({
            message: {
              id: message.id,
              error: {
                code: -32000,
                message: plan.refusalReason ?? 'the app-server refused this turn',
                ...(plan.codexErrorInfo ? { data: { codexErrorInfo: plan.codexErrorInfo } } : {}),
              },
            },
          })

          return
        }

        if (message.method === 'turn/interrupt') {
          if (activeReplay && activeReplay.id === params.turnId) {
            activeReplay.cancelled = true
          }

          session.answered = session.received.length
          record({
            type: 'event_msg',
            payload: { type: 'turn_aborted' },
          })
          send({
            message: {
              id: message.id,
              result: {},
            },
          })
          send({
            message: {
              method: 'turn/completed',
              params: {
                threadId: session.id,
                turn: {
                  id: params.turnId,
                  status: 'interrupted',
                  error: null,
                },
              },
            },
          })

          return
        }

        if (message.method === 'turn/steer') {
          record({
            type: 'response_item',
            payload: {
              type: 'message',
              role: 'user',
              content: params.input,
            },
          })
          send({
            message: {
              id: message.id,
              result: { turnId: params.expectedTurnId },
            },
          })

          return
        }

        if (message.method === 'thread/compact/start') {
          const plan = turns.take({
            text: '/compact',
            env,
          })
          const turn = randomUUID()
          send({
            message: {
              id: message.id,
              result: {},
            },
          })
          send({
            message: {
              method: 'turn/started',
              params: {
                threadId: session.id,
                turn: {
                  ...turnStart.result.turn as Message,
                  id: turn,
                  status: 'inProgress',
                },
              },
            },
          })
          compact({
            tokens: plan?.compactTo ?? recordedUsageParams.tokenUsage.last.totalTokens,
            turn,
          })
          send({
            message: {
              method: 'turn/completed',
              params: {
                threadId: session.id,
                turn: {
                  ...turnStart.result.turn as Message,
                  id: turn,
                  status: 'completed',
                  error: null,
                },
              },
            },
          })

          return
        }

        const found = recorded({ method: message.method })

        if (!found) {
          send({
            message: {
              id: message.id,
              error: {
                code: -32601,
                message: `no recorded ${message.method}`,
              },
            },
          })

          return
        }

        const replay = message.method === 'turn/start' ? {
          id: randomUUID(),
          cancelled: false,
        } : undefined

        if (replay) {
          activeReplay = replay
        }

        let result = found.result

        if (message.method === 'thread/start' || message.method === 'thread/resume') {
          result = {
            ...result,
            thread: {
              ...result.thread as Message,
              path: transcript,
              ephemeral: false,
            },
          }
        }

        if (replay) {
          record({
            type: 'event_msg',
            payload: { type: 'task_started' },
          })
          record({
            type: 'response_item',
            payload: {
              type: 'message',
              role: 'user',
              content: params.input,
            },
          })
        }

        send({
          message: {
            id: message.id,
            result,
          },
          turn: replay?.id,
        })

        if (replay && plan?.commandEnds) {
          const report = ({
            method,
            result,
          }: {
            method: string
            result: Message
          }) => send({
            message: {
              method,
              params: {
                threadId: session.id,
                turnId: replay.id,
                item: {
                  id: `${replay.id}:command`,
                  type: 'commandExecution',
                  command: 'pnpm dev',
                  commandActions: [],
                  processId: '4242',
                  ...result,
                },
              },
            },
          })
          report({
            method: 'item/started',
            result: {
              status: 'inProgress',
              exitCode: null,
            },
          })
          void plan.commandEnds.then(() => report({
            method: 'item/completed',
            result: {
              status: 'failed',
              exitCode: 137,
            },
          }))
        }

        if (replay && plan?.subAgent) {
          const {
            waitedFor,
            unnamed,
            commandEnds,
            ends,
          } = plan.subAgent
          const child = randomUUID()
          const childCommand = {
            id: `${child}:command`,
            type: 'commandExecution',
            command: 'pnpm dev',
            commandActions: [],
            processId: '4243',
          }
          const report = ({
            thread = session.id,
            method,
            params,
          }: {
            thread?: string
            method: string
            params: Message
          }) => send({
            message: {
              method,
              params: {
                threadId: thread,
                ...params,
              },
            },
          })
          const activity = ({ kind }: { kind: string }) => [
            'item/started',
            'item/completed',
          ].forEach(method => report({
            method,
            params: {
              item: {
                id: `${child}:${kind}`,
                type: 'subAgentActivity',
                kind,
                agentThreadId: child,
              },
            },
          }))
          const agentCall = ({
            tool,
            method,
          }: {
            tool: string
            method: string
          }) => report({
            method,
            params: {
              item: {
                id: `${child}:${tool}`,
                type: 'collabAgentToolCall',
                tool,
                status: method === 'item/started' ? 'inProgress' : 'completed',
                receiverThreadIds: [],
                agentsStates: {},
              },
            },
          })
          const childStatus = ({ type }: { type: string }) => report({
            thread: child,
            method: 'thread/status/changed',
            params: { status: { type } },
          })

          if (unnamed) {
            agentCall({
              tool: 'spawnAgent',
              method: 'item/started',
            })
            agentCall({
              tool: 'spawnAgent',
              method: 'item/completed',
            })
          } else {
            activity({ kind: 'started' })
            childStatus({ type: 'active' })

            if (waitedFor) {
              agentCall({
                tool: 'wait',
                method: 'item/started',
              })
            }

            if (commandEnds) {
              report({
                thread: child,
                method: 'item/started',
                params: {
                  item: {
                    ...childCommand,
                    status: 'inProgress',
                    exitCode: null,
                  },
                },
              })
              void commandEnds.then(() => report({
                thread: child,
                method: 'item/completed',
                params: {
                  item: {
                    ...childCommand,
                    status: 'completed',
                    exitCode: 0,
                  },
                },
              }))
            }

            const finish = () => {
              activity({ kind: 'completed' })
              childStatus({ type: 'idle' })

              if (waitedFor) {
                agentCall({
                  tool: 'wait',
                  method: 'item/completed',
                })
              }
            }

            if (ends) {
              void ends.then(finish)
            } else {
              finish()
            }
          }
        }

        const answer = plan?.reply ?? reply

        if (plan?.window !== undefined) {
          contextWindow = plan.window
        }

        let sentText = false

        for (const recordedNotification of found.notifications) {
          const recordedParams = recordedNotification.params as Message
          let notificationParams = recordedNotification.method === 'account/rateLimits/updated' && plan?.rateLimits
            ? {
              ...recordedParams,
              rateLimits: plan.rateLimits,
            } : recordedParams

          if (recordedNotification.method === 'thread/tokenUsage/updated') {
            notificationParams = {
              ...notificationParams,
              tokenUsage: {
                ...notificationParams.tokenUsage as Message,
                modelContextWindow: contextWindow,
              },
            }
          }

          const notificationItem = notificationParams.item as Message | undefined
          const notification: Message = notificationItem?.type === 'agentMessage' ? {
            ...recordedNotification,
            params: {
              ...notificationParams,
              item: {
                ...notificationItem,
                text: answer,
              },
            },
          } : {
            ...recordedNotification,
            params: notificationParams,
          }

          if (replay?.cancelled) {
            return
          }

          if (notification.method === 'item/completed' && notificationItem?.type === 'contextCompaction') {
            record({
              type: 'compacted',
              payload: {
                message: '',
                replacement_history: null,
              },
            })
          }

          if (notification.method === 'item/agentMessage/delta') {
            if (sentText) {
              continue
            }

            sentText = true
            const partial = plan?.partial ?? ''

            if (partial) {
              send({
                message: {
                  ...notification,
                  params: {
                    ...notificationParams,
                    delta: partial,
                  },
                },
                turn: replay?.id,
              })
            }

            await plan?.wait

            if (exited || replay?.cancelled) {
              return
            }

            send({
              message: {
                ...notification,
                params: {
                  ...notificationParams,
                  delta: answer.slice(partial.length),
                },
              },
              turn: replay?.id,
            })
            continue
          }

          if (notification.method === 'turn/completed') {
            await plan?.wait

            if (plan?.codexTurnError) {
              send({
                message: {
                  ...notification,
                  params: {
                    ...notificationParams,
                    turn: {
                      id: replay?.id,
                      status: 'failed',
                      error: {
                        message: plan.codexTurnError,
                        codexErrorInfo: plan.codexErrorInfo ?? 'contextWindowExceeded',
                      },
                    },
                  },
                },
                turn: replay?.id,
              })
              session.answered = session.received.length

              return
            }
          }

          if (exited || replay?.cancelled) {
            return
          }

          if (notification.method === 'turn/completed' && plan?.compactTo !== undefined) {
            compact({ tokens: plan.compactTo })
          }

          if (notification.method === 'turn/completed') {
            plan?.beforeStop?.()
            record({
              type: 'response_item',
              payload: {
                type: 'message',
                role: 'assistant',
                id: `${replay?.id}:message`,
                phase: 'final_answer',
                content: plan?.splitReply ? [
                  {
                    type: 'input_image',
                    image_url: 'fixture-image',
                  },
                  {
                    type: 'output_text',
                    text: answer.slice(
                      0,
                      Math.floor(answer.length / 2),
                    ),
                  },
                  {
                    type: 'input_image',
                    image_url: 'fixture-image',
                  },
                  {
                    type: 'output_text',
                    text: answer.slice(Math.floor(answer.length / 2)),
                  },
                ] : [
                  {
                    type: 'output_text',
                    text: answer,
                  },
                ],
              },
            })
            record({
              type: 'event_msg',
              payload: { type: 'task_complete' },
            })
          }

          send({
            message: notification,
            turn: replay?.id,
          })

          if (notification.method === 'turn/completed') {
            session.answered = session.received.length
          }
        }
      },
    )

    return child as unknown as ChildProcessWithoutNullStreams
  }

  return {
    spawnCodex,
    sessions,
    holdStart: ({
      task,
      titan,
    }: {
      task?: string
      titan?: boolean
    }) => {
      const {
        promise: wait,
        resolve: release,
      } = Promise.withResolvers<void>()
      const held = {
        wait,
        release,
        entered: false,
        ended: () => false,
        die: async () => {},
      }
      starts.set(
        titan ? 'titan' : `worker:${task}`,
        held,
      )

      return {
        release,
        entered: () => held.entered,
        ended: () => held.ended(),
        die: () => held.die(),
      }
    },
    reuseNextSession: ({ id }: { id: string }) => {
      reusedSession = id
    },
    allEnded: () => Promise.all(ending),
    plan: turns.plan,
    reply,
    // The context the recorded turn reports.
    context: {
      used: recordedUsageParams.tokenUsage.last.totalTokens,
      window: recordedUsageParams.tokenUsage.modelContextWindow,
    },
  }
}
