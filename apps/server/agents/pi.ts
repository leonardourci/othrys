import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { log } from '#diagnostics/diagnostics.ts'
import { THINKING_SIGNAL_MS } from './provider.ts'
import type { ModelOption, Provider, HostedInput } from './provider.ts'
import { agentSession, type AgentEnd } from './agent-session.ts'
import type { NativeEvent } from './native-session.ts'
import { piError, piMessageId } from './pi-transcript.ts'
import { imageBytes } from './input.ts'
import { lowerAgentPriority } from './agent-priority.ts'
import { stopChild } from './stop-child.ts'
import { object } from './transcript-usage.ts'
import { contentParts } from './conversation.ts'
import { compactCommand, COMPACT_COMMAND } from './compact-command.ts'
import { PI_CONTEXT_EXTENSION, PI_CONTEXT_REQUEST } from './pi-context.ts'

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

type RpcEvent = ObjectValue & { type: string }
type RpcListener = ({ event }: { event: RpcEvent }) => void | Promise<void>
const REQUEST_TIMEOUT_MS = 30_000
const COMPACT_TIMEOUT_MS = 10 * 60_000
const STDERR_TAIL = 4000

function connection({ child }: { child: ChildProcess }) {
  const pending = new Map<string, {
    resolve({ value }: { value: ObjectValue }): void
    reject({ error }: { error: Error }): void
    timer: ReturnType<typeof setTimeout>
  }>()
  let listener: RpcListener = () => {}
  let buffered = ''
  let stderr = ''
  let resolveEnded: ({ error }: { error: Error }) => void = () => {}
  const ended = new Promise<Error>(resolve => {
    resolveEnded = ({ error }) => resolve(error)
  })
  let closed = false
  let stopping = false

  const fail = ({ error }: { error: Error }) => {
    if (closed) {
      return
    }

    closed = true

    for (const waiting of pending.values()) {
      clearTimeout(waiting.timer)
      waiting.reject({ error })
    }

    pending.clear()
    resolveEnded({ error })
  }

  child.stdin?.on(
    'error',
    error => fail({ error }),
  )
  child.stdout?.setEncoding('utf8')
  child.stderr?.setEncoding('utf8')
  child.stderr?.on(
    'data',
    (chunk: string) => {
      stderr = (stderr + chunk).slice(-STDERR_TAIL)
    },
  )
  child.stdout?.on(
    'data',
    (chunk: string) => {
      buffered += chunk
      let newline = buffered.indexOf('\n')

      while (newline !== -1) {
        const line = buffered.slice(
          0,
          newline,
        ).replace(
          /\r$/,
          '',
        )
        buffered = buffered.slice(newline + 1)
        newline = buffered.indexOf('\n')

        if (!line.trim()) {
          continue
        }

        let record: ObjectValue

        try {
          record = object({ value: JSON.parse(line) })
        } catch {
          continue
        }

        if (record.type === 'response' && typeof record.id === 'string' && pending.has(record.id)) {
          const waiting = pending.get(record.id)!
          pending.delete(record.id)
          clearTimeout(waiting.timer)

          if (record.success === false) {
            waiting.reject({ error: new Error(typeof record.error === 'string' ? record.error : `Agent refused ${String(record.command)}`) })
          } else {
            waiting.resolve({ value: object({ value: record.data }) })
          }
        } else if (typeof record.type === 'string') {
          const response = listener({ event: record as RpcEvent })

          if (response) {
            response.catch(error => fail({ error }))
          }
        }
      }
    },
  )
  child.on(
    'error',
    error => fail({ error }),
  )
  child.on(
    'exit',
    code => fail({
      error: new Error(`Agent exited${code === null ? '' : ` with code ${code}`}${stderr.trim() ? `: ${stderr.trim().split('\n')
        .at(-1)}` : ''}`),
    }),
  )

  return {
    ended,
    listen({ listener: next }: { listener: RpcListener }) {
      listener = next
    },
    contextAnswer({
      id,
      text,
    }: {
      id: string
      text?: string
    }) {
      if (!closed) {
        child.stdin?.write(`${JSON.stringify({
          type: 'extension_ui_response',
          id,
          value: text,
        })}\n`)
      }
    },
    request({
      command,
      timeout = REQUEST_TIMEOUT_MS,
    }: {
      command: ObjectValue & { type: string }
      timeout?: number
    }): Promise<ObjectValue> {
      if (closed) {
        return Promise.reject(new Error('The agent session is closed'))
      }

      const id = randomUUID()

      return new Promise((
        resolve,
        reject,
      ) => {
        const timer = setTimeout(
          () => {
            pending.delete(id)
            reject(new Error(`Agent did not answer ${command.type} in time`))
          },
          timeout,
        )
        pending.set(
          id,
          {
            resolve: ({ value }) => resolve(value),
            reject: ({ error }) => reject(error),
            timer,
          },
        )
        child.stdin?.write(`${JSON.stringify({
          ...command,
          id,
        })}\n`)
      })
    },
    close() {
      if (stopping) {
        return
      }

      stopping = true
      child.stdin?.end()
      stopChild({ child })
      fail({ error: new Error('The agent session closed') })
    },
  }
}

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
    asksOthrys: true,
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
      const {
        state,
        available,
      } = await withRpc({
        spawnPi,
        cwd,
        env,
        run: async ({ rpc }) => {
          const [
            state,
            available,
          ] = await Promise.all([
            rpc.request({ command: { type: 'get_state' } }),
            rpc.request({ command: { type: 'get_available_models' } }),
          ])

          return {
            state,
            available,
          }
        },
      }).catch(() => ({
        state: {} as ObjectValue,
        available: {} as ObjectValue,
      }))
      const effort = typeof state.thinkingLevel === 'string' ? state.thinkingLevel : undefined
      const nativeModels = Array.isArray(available.models)
        ? available.models.map(raw => object({ value: raw })) : []

      return models.map(model => {
        const native = nativeModels.find(native => modelValue({ model: native }) === model.value)
        const mapping = object({ value: native?.thinkingLevelMap })
        let efforts = model.efforts

        if (native) {
          efforts = native.reasoning ? THINKING_LEVELS.filter(level =>
            mapping[level] !== null
            && (level !== 'xhigh' && level !== 'max' || mapping[level] !== undefined)) : ['off']
        }

        return {
          ...model,
          efforts,
          ...(effort ? { defaultEffort: effort } : {}),
        }
      })
    },
    async open({
      cwd,
      agent,
      settings,
      env,
      signal,
      instructions,
      main,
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
          ...main?.answers({ kind: 'context' }) ? [
            '--extension',
            fileURLToPath(PI_CONTEXT_EXTENSION),
          ] : [],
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

        let effort = typeof state.thinkingLevel === 'string' ? state.thinkingLevel : undefined

        if (settings.effort && THINKING_LEVELS.includes(settings.effort)) {
          await rpc.request({
            command: {
              type: 'set_thinking_level',
              level: settings.effort,
            },
          })
          effort = settings.effort
        }

        let publish: ({ event }: { event: NativeEvent }) => void = () => {}
        let assistantId: string | undefined
        let failed: string | undefined
        let settle: (({ end }: { end: AgentEnd }) => void) | undefined
        let compactionId: string | undefined
        let compactAccepted: (() => void) | undefined
        let compactCancelled = false
        let inputGeneration = 0
        // KEEP: Only an interrupt that cancels queued inputs refuses a steering input waiting for its snapshot.
        let cancelGeneration = 0
        const thinking = new Set<string>()
        let thinkingShownAt = 0

        if (main?.answers({ kind: 'context' })) {
          await main.ask({
            kind: 'context',
            snapshot: true,
          })
        }

        rpc.listen({
          listener: async ({ event }) => {
            if (event.type === 'extension_ui_request' && event.method === 'input'
              && event.title === PI_CONTEXT_REQUEST && typeof event.id === 'string') {
              let text: string | undefined
              const started = performance.now()

              try {
                text = await main?.ask({
                  kind: 'context',
                  compacted: true,
                })
              } catch (error) {
                log({
                  level: 'warn',
                  operation: 'agent.context',
                  name: 'pi',
                  sessionId: id,
                  error,
                  ms: performance.now() - started,
                })
              }

              rpc.contextAnswer({
                id: event.id,
                text,
              })
            } else if (event.type === 'message_start' && object({ value: event.message }).role === 'assistant') {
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
                if (!thinking.has(block) || Date.now() - thinkingShownAt >= THINKING_SIGNAL_MS) {
                  thinking.add(block)
                  thinkingShownAt = Date.now()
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

                failed = message.stopReason === 'error' && typeof message.errorMessage === 'string'
                  ? piError({ error: message.errorMessage }) : undefined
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
              if (event.type === 'compaction_start') {
                compactionId = randomUUID()

                if (event.reason === 'manual') {
                  compactAccepted?.()
                  compactAccepted = undefined
                }
              }

              if (event.reason === 'manual' && event.aborted === true) {
                compactCancelled = true
              }

              publish({
                event: {
                  type: 'compaction',
                  id: compactionId ?? randomUUID(),
                  trigger: event.reason === 'manual' ? 'manual' : 'auto',
                  state: event.type === 'compaction_start' ? 'running'
                    : event.aborted === true ? 'cancelled'
                      : typeof event.errorMessage === 'string' ? 'failed' : 'done',
                  ...(typeof event.errorMessage === 'string' ? { error: event.errorMessage } : {}),
                },
              })

              if (event.type === 'compaction_end') {
                compactionId = undefined
              }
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

        const reportUsage = async () => {
          const stats = await rpc.request({ command: { type: 'get_session_stats' } })
          const context = object({ value: stats.contextUsage })
          publish({
            event: {
              type: 'usage',
              ...(typeof stats.cost === 'number' ? { cost: stats.cost } : {}),
              ...(typeof context.tokens === 'number' ? { used: context.tokens } : {}),
              ...(typeof context.contextWindow === 'number' ? { window: context.contextWindow } : {}),
            },
          })
        }

        return agentSession({
          driver: {
            ended: rpc.ended,
            id,
            path: typeof state.sessionFile === 'string' ? state.sessionFile : undefined,
            async send({
              input,
              accepted,
              emit,
            }) {
              const generation = inputGeneration
              publish = emit
              failed = undefined

              if (compactCommand({ text: input.text })) {
                const instructions = input.text.trim().slice(COMPACT_COMMAND.length)
                  .trim()
                compactAccepted = accepted
                compactCancelled = false

                try {
                  await rpc.request({
                    command: {
                      type: 'compact',
                      ...(instructions ? { customInstructions: instructions } : {}),
                    },
                    timeout: COMPACT_TIMEOUT_MS,
                  })
                  compactAccepted?.()
                  await reportUsage()

                  return { status: 'completed' }
                } catch (error) {
                  if (compactCancelled) {
                    return { status: 'interrupted' }
                  }

                  throw error
                } finally {
                  compactAccepted = undefined
                }
              }

              const ended = new Promise<AgentEnd>(resolve => {
                settle = ({ end }) => resolve(end)
              })

              if (main?.answers({ kind: 'context' })) {
                await main.ask({
                  kind: 'context',
                  snapshot: true,
                })
              }

              if (generation !== inputGeneration) {
                settle = undefined

                return { status: 'interrupted' }
              }

              const response = await rpc.request({
                command: {
                  type: 'prompt',
                  message: input.context ? `${input.context}\n\n${input.text}` : input.text,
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
              await reportUsage()

              return result
            },
            async steer({ input }) {
              const generation = inputGeneration
              const cancels = cancelGeneration

              if (main?.answers({ kind: 'context' })) {
                await main.ask({
                  kind: 'context',
                  snapshot: true,
                })
              }

              if (cancels !== cancelGeneration) {
                return { stopped: true }
              }

              if (generation !== inputGeneration) {
                return { carry: true }
              }

              await rpc.request({
                command: {
                  type: 'steer',
                  message: input.context ? `${input.context}\n\n${input.text}` : input.text,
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

                await rpc.request({
                  command: {
                    type: 'set_model',
                    provider: value.slice(
                      0,
                      slash,
                    ),
                    modelId: value.slice(slash + 1),
                  },
                })

                if (effort) {
                  await rpc.request({
                    command: {
                      type: 'set_thinking_level',
                      level: effort,
                    },
                  })
                }

                return
              }

              if (setting === 'effort') {
                await rpc.request({
                  command: {
                    type: 'set_thinking_level',
                    level: value,
                  },
                })
                effort = value

                return
              }

              throw new Error(`Pi has no setting named ${setting}`)
            },
            async interrupt({ cancelQueued }) {
              inputGeneration++

              if (cancelQueued) {
                cancelGeneration++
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
