import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import type { TranscriptRecord, TranscriptReader, TranscriptUsageReader, ModelOption, Provider, HostedInput } from './provider.ts'
import { nativeSession, type NativeSession } from './native-session.ts'
import { imageBytes } from './input.ts'
import { lowerAgentPriority } from './agent-priority.ts'
import { blockText, injectedDigest, transcriptCall, transcriptString, transcriptText, transcriptTrace } from './transcript-content.ts'
import { count, object, taskContext, textContent } from './transcript-usage.ts'
import { contentParts } from './conversation.ts'
import type { ConversationBlock, ConversationReader } from './conversation.ts'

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
type PiEvent = ObjectValue & { type: string }

const REQUEST_TIMEOUT_MS = 30_000
const OPEN_TIMEOUT_MS = 120_000
const CLOSE_GRACE_MS = 5000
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

// Pi's RPC records are JSON lines split on LF only: Unicode line separators are valid inside its strings.
function connection({ child }: { child: ChildProcess }) {
  const pending = new Map<string, {
    resolve({ value }: { value: ObjectValue }): void
    reject({ error }: { error: Error }): void
    timer: ReturnType<typeof setTimeout>
  }>()
  const listeners = new Set<({ event }: { event: PiEvent }) => void>()
  let buffered = ''
  let stderr = ''
  let resolveEnded: ({ error }: { error: Error }) => void = () => {}
  const ended = new Promise<Error>(resolve => {
    resolveEnded = ({ error }) => resolve(error)
  })
  let closed = false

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

  child.stdout?.setEncoding('utf8')
  child.stderr?.setEncoding('utf8')
  child.stderr?.on(
    'data',
    (chunk: string) => {
      stderr = (stderr + chunk).slice(-4000)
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
            waiting.reject({ error: new Error(typeof record.error === 'string' ? record.error : `Pi refused ${String(record.command)}`) })
          } else {
            waiting.resolve({ value: object({ value: record.data }) })
          }
        } else if (typeof record.type === 'string') {
          for (const listen of listeners) {
            listen({ event: record as PiEvent })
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
      error: new Error(`Pi exited${code === null ? '' : ` with code ${code}`}${stderr.trim() ? `: ${stderr.trim().split('\n')
        .at(-1)}` : ''}`),
    }),
  )

  return {
    ended,
    listen({ listener }: { listener: ({ event }: { event: PiEvent }) => void }) {
      listeners.add(listener)

      return () => listeners.delete(listener)
    },
    request({
      command,
      timeout = REQUEST_TIMEOUT_MS,
    }: {
      command: ObjectValue & { type: string }
      timeout?: number
    }): Promise<ObjectValue> {
      if (closed) {
        return Promise.reject(new Error('The Pi session is closed'))
      }

      const id = randomUUID()

      return new Promise((
        resolve,
        reject,
      ) => {
        const timer = setTimeout(
          () => {
            pending.delete(id)
            reject(new Error(`Pi did not answer ${command.type} in time`))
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
      if (closed) {
        return
      }

      child.stdin?.end()
      const timer = setTimeout(
        () => child.kill('SIGKILL'),
        CLOSE_GRACE_MS,
      )
      timer.unref()
      child.once(
        'exit',
        () => clearTimeout(timer),
      )
      child.kill('SIGTERM')
      fail({ error: new Error('The Pi session closed') })
    },
  }
}

// Pi names a model by provider and id; Othrys keeps them joined as provider/id.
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
      // A Pi that cannot start still offers the stored list.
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

        const native: NativeSession = {
          id,
          ...(typeof state.sessionFile === 'string' ? { path: state.sessionFile } : {}),
          async* run({
            input,
            emit,
          }) {
            const messages = input[Symbol.asyncIterator]()
            let incoming = messages.next()
            let turn: string | undefined
            let turnInputs: string[] = []
            let failed: string | undefined
            const queued: HostedInput[] = []
            let settle: (({ aborted }: { aborted: boolean }) => void) | undefined
            let assistantId: string | undefined
            const thinking = new Set<string>()

            rpc.listen({
              listener: ({ event }) => {
                if (event.type === 'message_start' && object({ value: event.message }).role === 'assistant') {
                  assistantId = randomUUID()
                } else if (event.type === 'message_update' && assistantId) {
                  const update = object({ value: event.assistantMessageEvent })
                  const block = `${assistantId}:${String(update.contentIndex ?? 0)}`

                  if (update.type === 'text_delta' && typeof update.delta === 'string') {
                    emit({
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
                      emit({
                        event: {
                          type: 'thinking',
                          id: block,
                          running: true,
                        },
                      })
                    }
                  } else if (update.type === 'thinking_end') {
                    thinking.delete(block)
                    emit({
                      event: {
                        type: 'thinking',
                        id: block,
                        running: false,
                      },
                    })
                  }
                } else if (event.type === 'message_end') {
                  const message = object({ value: event.message })

                  if (message.role === 'assistant' && assistantId) {
                    emit({
                      event: {
                        type: 'text',
                        id: assistantId,
                        text: assistantText({ message }),
                      },
                    })
                    const usage = object({ value: message.usage })
                    const cost = object({ value: usage.cost })
                    const used = count({ value: usage.totalTokens })
                    const inputTokens = count({ value: usage.input })
                      + count({ value: usage.cacheRead })
                      + count({ value: usage.cacheWrite })

                    if (used) {
                      emit({
                        event: {
                          type: 'usage',
                          used,
                          inputTokens,
                          ...(typeof cost.total === 'number' ? { cost: cost.total } : {}),
                        },
                      })
                    }

                    failed = message.stopReason === 'error' && typeof message.errorMessage === 'string' ? message.errorMessage : undefined
                    assistantId = undefined
                  }
                } else if (event.type === 'tool_execution_start' || event.type === 'tool_execution_end') {
                  emit({
                    event: {
                      type: 'tool',
                      id: String(event.toolCallId),
                      ...(typeof event.toolName === 'string' ? { tool: event.toolName } : {}),
                      running: event.type === 'tool_execution_start',
                    },
                  })
                } else if (event.type === 'compaction_start' || event.type === 'compaction_end') {
                  emit({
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
                  settle?.({ aborted: event.aborted === true })
                }
              },
            })

            const piClosed = async (): Promise<never> => {
              throw await rpc.ended
            }

            const confirm = ({ message }: { message: HostedInput }) => {
              turnInputs.push(message.id)
              emit({
                event: {
                  type: 'input',
                  receipt: {
                    inputId: message.id,
                    phase: 'confirmed',
                    turn,
                  },
                },
              })
            }

            // A message that arrives mid-turn steers the running turn, as Pi delivers steering before its next model call.
            const steer = async ({ message }: { message: HostedInput }) => {
              emit({
                event: {
                  type: 'input',
                  receipt: {
                    inputId: message.id,
                    phase: 'taken',
                  },
                },
              })

              try {
                await rpc.request({
                  command: {
                    type: 'steer',
                    message: message.text,
                    ...(message.images.length ? { images: piImages({ message }) } : {}),
                  },
                })
                confirm({ message })
              } catch (error) {
                emit({
                  event: {
                    type: 'input',
                    receipt: {
                      inputId: message.id,
                      phase: 'refused',
                      error: (error as Error).message,
                    },
                  },
                })
              }
            }

            for (;;) {
              let message = queued.shift()

              if (!message) {
                const next = await Promise.race([
                  incoming,
                  piClosed(),
                ])

                if (next.done) {
                  return
                }

                message = next.value
                incoming = messages.next()
              }

              emit({
                event: {
                  type: 'input',
                  receipt: {
                    inputId: message.id,
                    phase: 'taken',
                  },
                },
              })
              turn = randomUUID()
              turnInputs = []
              failed = undefined
              const settled = new Promise<{ aborted: boolean }>(resolve => {
                settle = resolve
              })
              let response: ObjectValue

              try {
                response = await rpc.request({
                  command: {
                    type: 'prompt',
                    message: message.text,
                    ...(message.images.length ? { images: piImages({ message }) } : {}),
                  },
                })
              } catch (error) {
                emit({
                  event: {
                    type: 'input',
                    receipt: {
                      inputId: message.id,
                      phase: 'refused',
                      error: (error as Error).message,
                    },
                  },
                })

                throw error
              }

              yield {
                type: 'turn-started',
                turn,
              }
              yield 'working'
              confirm({ message })

              if (response.disposition !== 'handled') {
                // Messages keep arriving while the turn runs; each one steers it.
                for (;;) {
                  const next = await Promise.race([
                    settled.then(done => ({
                      settled: done,
                    })),
                    incoming.then(read => ({ read })),
                    piClosed(),
                  ])

                  if ('settled' in next) {
                    break
                  }

                  incoming = messages.next()

                  if (next.read.done) {
                    await settled
                    break
                  }

                  await steer({ message: next.read.value })
                }
              }

              const done = response.disposition === 'handled' ? { aborted: false } : await settled
              settle = undefined
              yield {
                type: 'result',
                turn,
                inputIds: turnInputs,
                status: done.aborted ? 'interrupted' : failed ? 'failed' : 'completed',
                ...(failed ? { error: failed } : {}),
              }
              yield 'finished'
            }
          },
          async set({
            setting,
            value,
          }) {
            if (setting === 'model') {
              const slash = value.indexOf('/')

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
        }

        return nativeSession({ native })
      } catch (error) {
        close()

        throw error
      }
    },
  }
}

// Pi's session file: a header line, then entries whose `message` holds one conversation message.
const piEntry = ({ record }: { record: unknown }) => {
  const entry = object({ value: record })

  return entry.type === 'message' && typeof entry.id === 'string' && 'parentId' in entry && typeof entry.message === 'object'
    ? entry : undefined
}

export const readPiTranscript: TranscriptReader = ({ record }) => {
  const entry = piEntry({ record })

  if (!entry) {
    return undefined
  }

  const message = object({ value: entry.message })
  const role = String(message.role)
  const at = transcriptString({ value: entry.timestamp })
  const parsed: TranscriptRecord = {
    role: role === 'toolResult' ? 'user' : role,
    at,
    messages: [],
    traces: [],
    calls: [],
    results: [],
    notes: [],
  }
  const blocks = contentParts({ content: message.content })

  if (role === 'user') {
    parsed.activity = 'working'
    parsed.digest = injectedDigest({ text: textContent({ value: message.content }) })
    parsed.messages = transcriptText({
      id: String(entry.id),
      at,
      texts: blocks.map((
        raw,
        index,
      ) => ({
        text: blockText({ value: raw }),
        block: index,
      })),
    })
  }

  if (role === 'assistant') {
    const calls = blocks.map(raw => object({ value: raw })).filter(block => block.type === 'toolCall')

    if (calls.length === 0 && message.stopReason !== 'toolUse') {
      parsed.activity = 'finished'
      parsed.final = true
    }

    if (message.stopReason === 'aborted') {
      parsed.interrupted = true
    }

    parsed.messages = transcriptText({
      id: String(entry.id),
      messageId: String(entry.id),
      at,
      texts: blocks.map((
        raw,
        index,
      ) => object({ value: raw }).type === 'text' ? {
        text: blockText({ value: raw }),
        block: index,
      } : {
        text: '',
        hidden: true,
        block: index,
      }),
    })
    blocks.forEach((
      raw,
      index,
    ) => {
      const block = object({ value: raw })

      if (block.type === 'thinking') {
        parsed.traces.push(transcriptTrace({
          id: `${String(entry.id)}:${index}`,
          index,
          kind: 'thinking',
          name: 'thinking',
          detail: block.thinking,
          call: undefined,
        }))
      }

      if (block.type === 'toolCall' && typeof block.id === 'string') {
        parsed.traces.push(transcriptTrace({
          id: `${block.id}:call`,
          index,
          kind: 'tool',
          name: block.name,
          detail: block.arguments,
          call: block.id,
        }))
        parsed.calls.push(transcriptCall({
          id: block.id,
          tool: block.name,
          input: object({ value: block.arguments }),
        }))
      }
    })
  }

  if (role === 'toolResult' && typeof message.toolCallId === 'string') {
    parsed.traces.push(transcriptTrace({
      id: `${message.toolCallId}:result`,
      index: 0,
      kind: 'tool',
      name: message.toolName,
      detail: textContent({ value: message.content }),
      call: message.toolCallId,
    }))
    parsed.results.push(message.toolCallId)
  }

  return parsed
}

export function readPiUsage({
  reader,
  value,
}: {
  reader: TranscriptUsageReader
  value: unknown
}): void {
  const entry = piEntry({ record: value })

  if (!entry) {
    return
  }

  const message = object({ value: entry.message })

  if (message.role === 'user') {
    reader.tasks = taskContext({ text: textContent({ value: message.content }) })

    return
  }

  if (message.role !== 'assistant') {
    return
  }

  const usage = object({ value: message.usage })
  const tokens = count({ value: usage.totalTokens })

  if (!tokens) {
    return
  }

  reader.current.used = tokens
  const cost = object({ value: usage.cost })

  if (typeof cost.total === 'number') {
    reader.current.cost = (reader.current.cost ?? 0) + cost.total
  }

  reader.rows.push({
    at: transcriptString({ value: entry.timestamp }),
    tokens: count({ value: usage.input }) + count({ value: usage.output }),
    tasks: [...reader.tasks],
  })
}

export const readPiConversation: ConversationReader = ({ record }) => {
  const entry = piEntry({ record })

  if (!entry) {
    return undefined
  }

  const message = object({ value: entry.message })
  const at = transcriptString({ value: entry.timestamp })
  const id = String(entry.id)

  if (message.role === 'toolResult' && typeof message.toolCallId === 'string') {
    return {
      kind: 'message',
      role: 'user',
      id,
      at,
      blocks: [
        {
          type: 'tool_result',
          id: message.toolCallId,
          output: [
            {
              type: 'text',
              text: textContent({ value: message.content }),
            },
          ],
          ...(message.isError === true ? { error: true as const } : {}),
        },
      ],
    }
  }

  if (message.role !== 'user' && message.role !== 'assistant') {
    return undefined
  }

  const blocks: ConversationBlock[] = contentParts({ content: message.content }).map(raw => {
    const block = object({ value: raw })

    if (typeof raw === 'string' || block.type === 'text') {
      return {
        type: 'text',
        text: blockText({ value: raw }),
      }
    }

    if (block.type === 'image' && typeof block.data === 'string') {
      return {
        type: 'image',
        data: block.data,
        ...(typeof block.mimeType === 'string' ? { mediaType: block.mimeType } : {}),
      }
    }

    if (block.type === 'toolCall' && typeof block.id === 'string') {
      return {
        type: 'tool_call',
        id: block.id,
        tool: String(block.name),
        input: block.arguments,
      }
    }

    return {
      type: 'opaque',
      native: String(block.type),
    }
  })

  return {
    kind: 'message',
    role: message.role,
    id,
    at,
    blocks,
  }
}
