import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import type { ModelOption, Provider, HostedInput } from './provider.ts'
import { agentSession, type AgentEnd } from '#workers/agent/session.ts'
import { rpcConnection as connection } from '#workers/agent/rpc.ts'
import type { NativeEvent } from './native-session.ts'
import { piMessageId } from './pi-transcript.ts'
import { imageBytes } from './input.ts'
import { lowerAgentPriority } from './agent-priority.ts'
import { count, object } from './transcript-usage.ts'
import { contentParts } from './conversation.ts'

export type SpawnPi = ({
  cwd,
  env,
  args,
}: {
  cwd: string
  env: NodeJS.ProcessEnv
  args: string[]
}) => ChildProcess

type ObjectValue = Record<string, unknown>

const OPEN_TIMEOUT_MS = 120_000
const THINKING_LEVELS = [
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
]

const spawnPiDefault: SpawnPi = ({
  cwd,
  env,
  args,
}) => {
  const child = spawn(
    'pi',
    args,
    {
      cwd,
      env,
      stdio: 'pipe',
      detached: true,
    },
  )
  lowerAgentPriority({ child })

  return child
}

const modelValue = ({ model }: { model: ObjectValue }) =>
  typeof model.provider === 'string' && typeof model.id === 'string' ? `${model.provider}/${model.id}` : undefined

function modelArgs({ model }: { model?: string }) {
  return model && model !== 'default' ? [
    '--model',
    model,
  ] : []
}

function thinkingArgs({ effort }: { effort?: string }) {
  return effort && THINKING_LEVELS.includes(effort) ? [
    '--thinking',
    effort,
  ] : []
}

async function withRpc<T>({
  spawnPi,
  cwd,
  env,
  run,
}: {
  spawnPi: SpawnPi
  cwd: string
  env: NodeJS.ProcessEnv
  run({ rpc }: { rpc: ReturnType<typeof connection> }): Promise<T>
}): Promise<T> {
  const rpc = connection({
    child: spawnPi({
      cwd,
      env,
      args: [
        '--mode',
        'rpc',
        '--no-session',
      ],
    }),
  })

  try {
    return await run({ rpc })
  } finally {
    rpc.close()
  }
}

function piImages({ message }: { message: HostedInput }) {
  return message.images.map(image => ({
    type: 'image',
    data: imageBytes({ image }).toString('base64'),
    mimeType: image.mediaType,
  }))
}

function assistantText({ message }: { message: ObjectValue }) {
  return contentParts({ content: message.content })
    .map(part => object({ value: part }))
    .filter(part => part.type === 'text' && typeof part.text === 'string')
    .map(part => part.text as string)
    .join('')
}

export function piProvider({ spawnPi = spawnPiDefault }: { spawnPi?: SpawnPi } = {}): Provider {
  return {
    compact: true,
    async models({
      cwd,
      env,
    }) {
      return withRpc({
        spawnPi,
        cwd,
        env,
        run: async ({ rpc }) => {
          const [
            available,
            state,
          ] = await Promise.all([
            rpc.request({ command: { type: 'get_available_models' } }),
            rpc.request({ command: { type: 'get_state' } }),
          ])
          const current = modelValue({ model: object({ value: state.model }) })
          const models: ModelOption[] = []

          for (const raw of Array.isArray(available.models) ? available.models : []) {
            const model = object({ value: raw })
            const value = modelValue({ model })

            if (value) {
              models.push({
                value,
                label: typeof model.name === 'string' && model.name ? model.name : value,
                ...(value === current ? { isDefault: true as const } : {}),
              })
            }
          }

          return models
        },
      })
    },
    async defaults({
      cwd,
      env,
      models,
    }) {
      const state = await withRpc({
        spawnPi,
        cwd,
        env,
        run: ({ rpc }) => rpc.request({ command: { type: 'get_state' } }),
      }).catch((): ObjectValue => ({}))
      const effort = typeof state.thinkingLevel === 'string' ? state.thinkingLevel : undefined

      return models.map(model => ({
        ...model,
        ...(effort ? { defaultEffort: effort } : {}),
      }))
    },
    async open({
      cwd,
      agent,
      settings,
      env,
      signal,
      instructions,
      spawned,
    }) {
      const session = agent ? [
        '--session',
        agent.transcriptPath ?? agent.sessionId,
      ] : [
        '--session-id',
        randomUUID(),
      ]
      const child = spawnPi({
        cwd,
        env,
        args: [
          '--mode',
          'rpc',
          '--approve',
          ...session,
          ...modelArgs({ model: settings.model }),
          ...thinkingArgs({ effort: settings.effort }),
          ...(instructions ? [
            '--append-system-prompt',
            instructions,
          ] : []),
        ],
      })
      spawned?.({ child })
      const rpc = connection({ child })

      const close = () => {
        signal.removeEventListener(
          'abort',
          close,
        )
        rpc.close()
      }

      signal.addEventListener(
        'abort',
        close,
        { once: true },
      )

      if (signal.aborted) {
        close()
      }

      try {
        const state = await rpc.request({
          command: { type: 'get_state' },
          timeout: OPEN_TIMEOUT_MS,
        })
        const id = typeof state.sessionId === 'string' && state.sessionId ? state.sessionId : undefined

        if (!id || (agent && agent.sessionId !== id)) {
          throw new Error('Pi returned an unexpected session id')
        }

        let publish: ({ event }: { event: NativeEvent }) => void = () => {}
        let assistantId: string | undefined
        let failed: string | undefined
        let settle: (({ end }: { end: AgentEnd }) => void) | undefined
        const thinking = new Set<string>()
        let turnCost = 0
        let contextWindow = typeof object({ value: state.model }).contextWindow === 'number' ? object({ value: state.model }).contextWindow as number : undefined
        rpc.listen({
          listener: ({ event }) => {
            if (event.type === 'message_start' && object({ value: event.message }).role === 'assistant') {
              assistantId = randomUUID()
            } else if (event.type === 'message_update' && assistantId) {
              const update = object({ value: event.assistantMessageEvent })
              const block = `${assistantId}:${String(update.contentIndex ?? 0)}`

              if (update.type === 'text_delta' && typeof update.delta === 'string') {
                publish({
                  event: {
                    type: 'text',
                    id: assistantId,
                    text: update.delta,
                    append: true,
                  },
                })
              } else if (update.type === 'thinking_start' || update.type === 'thinking_delta') {
                if (!thinking.has(block)) {
                  thinking.add(block)
                  publish({
                    event: {
                      type: 'thinking',
                      id: block,
                      running: true,
                    },
                  })
                }
              } else if (update.type === 'thinking_end') {
                thinking.delete(block)
                publish({
                  event: {
                    type: 'thinking',
                    id: block,
                    running: false,
                  },
                })
              }
            } else if (event.type === 'message_end') {
              const message = object({ value: event.message })

              if (message.role === 'assistant') {
                const completedId = piMessageId({ message })

                if (assistantId) {
                  publish({
                    event: {
                      type: 'text',
                      id: assistantId,
                      text: '',
                    },
                  })
                }

                failed = message.stopReason === 'error' && typeof message.errorMessage === 'string' ? message.errorMessage : undefined
                publish({
                  event: {
                    type: 'text',
                    id: completedId,
                    text: [
                      assistantText({ message }),
                      failed,
                    ].filter(Boolean).join('\n'),
                  },
                })
                const usage = object({ value: message.usage })
                const cost = object({ value: usage.cost })
                const used = count({ value: usage.totalTokens })
                const inputTokens = count({ value: usage.input })
                      + count({ value: usage.cacheRead })
                      + count({ value: usage.cacheWrite })

                if (typeof cost.total === 'number') {
                  turnCost += cost.total
                }

                if (used) {
                  publish({
                    event: {
                      type: 'usage',
                      used,
                      inputTokens,
                      cost: turnCost,
                      ...(contextWindow ? { window: contextWindow } : {}),
                    },
                  })
                }

                assistantId = undefined
              }
            } else if (event.type === 'tool_execution_start' || event.type === 'tool_execution_end') {
              publish({
                event: {
                  type: 'tool',
                  id: String(event.toolCallId),
                  ...(typeof event.toolName === 'string' ? { tool: event.toolName } : {}),
                  running: event.type === 'tool_execution_start',
                },
              })
            } else if (event.type === 'compaction_start' || event.type === 'compaction_end') {
              publish({
                event: {
                  type: 'compaction',
                  id: 'pi-compaction',
                  trigger: event.reason === 'manual' ? 'manual' : 'auto',
                  state: event.type === 'compaction_start' ? 'running'
                    : event.aborted === true ? 'cancelled'
                      : typeof event.errorMessage === 'string' ? 'failed' : 'done',
                  ...(typeof event.errorMessage === 'string' ? { error: event.errorMessage } : {}),
                },
              })
            } else if (event.type === 'agent_settled') {
              settle?.({
                end: {
                  status: event.aborted === true ? 'interrupted' : failed ? 'failed' : 'completed',
                  ...(failed ? {
                    error: failed,
                    errorShown: true as const,
                  } : {}),
                },
              })
            }
          },
        })

        return agentSession({
          driver: {
            ended: rpc.ended,
            id,
            path: typeof state.sessionFile === 'string' ? state.sessionFile : undefined,
            listen({ emit }) {
              publish = emit
            },
            async send({
              input,
              accepted,
            }) {
              failed = undefined
              turnCost = 0
              const ended = new Promise<AgentEnd>(resolve => {
                settle = ({ end }) => resolve(end)
              })
              const response = await rpc.request({
                command: {
                  type: 'prompt',
                  message: input.text,
                  ...(input.images.length ? { images: piImages({ message: input }) } : {}),
                },
              })
              accepted()

              if (response.disposition === 'handled') {
                return { status: 'completed' }
              }

              const result = await Promise.race([
                ended,
                rpc.ended.then(error => {
                  throw error
                }),
              ])
              settle = undefined

              return result
            },
            async steer({ input }) {
              await rpc.request({
                command: {
                  type: 'steer',
                  message: input.text,
                  ...(input.images.length ? { images: piImages({ message: input }) } : {}),
                },
              })
            },
            async set({
              setting,
              value,
            }) {
              if (setting === 'model') {
                const slash = value.indexOf('/')

                if (slash < 1) {
                  throw new Error(`Pi models are named provider/model, not ${value}`)
                }

                const model = await rpc.request({
                  command: {
                    type: 'set_model',
                    provider: value.slice(
                      0,
                      slash,
                    ),
                    modelId: value.slice(slash + 1),
                  },
                })
                contextWindow = typeof model.contextWindow === 'number' ? model.contextWindow : undefined

                return
              }

              if (setting === 'effort') {
                await rpc.request({
                  command: {
                    type: 'set_thinking_level',
                    level: value,
                  },
                })

                return
              }

              throw new Error(`Pi has no setting named ${setting}`)
            },
            async interrupt({ cancelQueued }) {
              if (cancelQueued) {
                await rpc.request({ command: { type: 'clear_queue' } })
              }

              await rpc.request({
                command: { type: 'abort' },
                timeout: OPEN_TIMEOUT_MS,
              })
            },
            async commands() {
              const found = await rpc.request({ command: { type: 'get_commands' } })

              return (Array.isArray(found.commands) ? found.commands : []).flatMap(raw => {
                const command = object({ value: raw })

                return typeof command.name === 'string' ? [
                  {
                    name: command.name,
                    description: typeof command.description === 'string' ? command.description : '',
                  },
                ] : []
              })
            },
            close,
          },
        })
      } catch (error) {
        close()
        throw error
      }
    },
  }
}
