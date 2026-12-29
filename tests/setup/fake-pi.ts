import type { ChildProcess } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { fileURLToPath } from 'node:url'
import type { SpawnPi } from '#agents/pi.ts'
import restoreContext, { PI_CONTEXT_EXTENSION, type PiContextHandlers } from '#agents/pi-context.ts'
import { plans, THOUGHT_MS, type AgentSession } from './agents.ts'

type Record_ = Record<string, unknown>

const MODELS = [
  {
    provider: 'fake',
    id: 'quick',
    name: 'Fake quick',
    reasoning: true,
  },
  {
    provider: 'fake',
    id: 'deep',
    name: 'Fake deep',
    reasoning: true,
    thinkingLevelMap: {
      minimal: null,
      medium: null,
      xhigh: 'xhigh',
      max: 'max',
    },
  },
]

const flag = ({
  args,
  name,
}: {
  args: string[]
  name: string
}) => {
  const at = args.indexOf(name)

  return at === -1 ? undefined : args[at + 1]
}

export function fakePi() {
  const turns = plans()
  const sessions: AgentSession[] = []
  const releases = new Map<string, () => void>()
  const compactions: {
    session: string
    instructions?: string
  }[] = []

  const spawnPi: SpawnPi = ({
    cwd,
    env,
    args,
  }) => {
    const resumed = flag({
      args,
      name: '--session',
    })
    const history = resumed ? readFileSync(
      resumed,
      'utf8',
    ).trim()
      .split('\n')
      .map(line => JSON.parse(line) as Record_) : []
    const previousModel = history.findLast(entry => entry.type === 'model_change')
    const previousEffort = history.findLast(entry => entry.type === 'thinking_level_change')
    const agentFolder = env.PI_CODING_AGENT_DIR ?? process.env.PI_CODING_AGENT_DIR!
    const folder = join(
      agentFolder,
      'sessions',
      'fake',
    )
    const id = resumed
      ? String(JSON.parse(readFileSync(
        resumed,
        'utf8',
      ).split('\n')[0]!).id)
      : flag({
        args,
        name: '--session-id',
      }) ?? randomUUID()
    const file = resumed ?? join(
      folder,
      `2026-01-01T00-00-00_${id}.jsonl`,
    )
    let model = flag({
      args,
      name: '--model',
    }) ?? (previousModel ? `${String(previousModel.provider)}/${String(previousModel.modelId)}` : 'fake/quick')
    let effort = flag({
      args,
      name: '--thinking',
    }) ?? (typeof previousEffort?.thinkingLevel === 'string' ? previousEffort.thinkingLevel : 'medium')
    let contextTokens = 15
    let contextWindow = 200000
    const contexts: string[] = []
    const extensionHooks = new Map<keyof PiContextHandlers, unknown>()
    let projected = false
    let contextAnswer: {
      id: string
      answer: PromiseWithResolvers<string | undefined>
    } | undefined
    const session: AgentSession = {
      id,
      provider: 'pi',
      resumed: Boolean(resumed),
      cwd,
      env,
      received: [],
      contexts,
      uuids: [],
      answered: 0,
      closed: false,
      model,
      effort,
      instructions: flag({
        args,
        name: '--append-system-prompt',
      }),
    }
    const persistent = !args.includes('--no-session')

    if (persistent) {
      sessions.push(session)
    }

    if (persistent && !resumed) {
      mkdirSync(
        folder,
        { recursive: true },
      )
      appendFileSync(
        file,
        `${JSON.stringify({
          type: 'session',
          version: 3,
          id,
          timestamp: new Date().toISOString(),
          cwd,
        })}\n`,
      )
    }

    let parentId: string | null = resumed ? JSON.parse(readFileSync(
      resumed,
      'utf8',
    ).trim()
      .split('\n')
      .at(-1)!).id : null

    const append = ({ entry }: { entry: Record_ }) => {
      if (!persistent || exited) {
        return
      }

      const entryId = randomBytes(4).toString('hex')
      appendFileSync(
        file,
        `${JSON.stringify({
          ...entry,
          id: entryId,
          parentId,
          timestamp: new Date().toISOString(),
        })}\n`,
      )
      parentId = entryId
    }

    const remember = ({ message }: { message: Record_ }) => append({
      entry: {
        type: 'message',
        message,
      },
    })

    const stdin = new PassThrough()
    const stdout = new PassThrough()
    const stderr = new PassThrough()
    let exited = false
    let held: (() => void) | undefined
    const child = Object.assign(
      new EventEmitter(),
      {
        pid: undefined,
        stdin,
        stdout,
        stderr,
        kill: () => {
          if (!exited) {
            exited = true
            session.closed = true
            held?.()
            contextAnswer?.answer.resolve(undefined)
            contextAnswer = undefined
            stdout.end()
            setImmediate(() => child.emit(
              'exit',
              null,
              'SIGTERM',
            ))
          }

          return true
        },
      },
    )

    session.die = async () => {
      if (exited) {
        return
      }

      const ended = new Promise<void>(resolve => child.once(
        'exit',
        () => resolve(),
      ))
      child.kill()
      await ended
    }

    const send = ({ record }: { record: Record_ }) => {
      if (!exited) {
        stdout.write(`${JSON.stringify(record)}\n`)
      }
    }

    const answer = ({
      id: requestId,
      command,
      data,
    }: {
      id: unknown
      command: string
      data?: unknown
    }) => send({
      record: {
        id: requestId,
        type: 'response',
        command,
        success: true,
        ...(data === undefined ? {} : { data }),
      },
    })

    if (flag({
      args,
      name: '--extension',
    }) === fileURLToPath(PI_CONTEXT_EXTENSION)) {
      restoreContext({
        on: extensionHooks.set.bind(extensionHooks),
        // eslint-disable-next-line othrys/object-params -- Pi owns native entry persistence.
        appendEntry: (
          customType,
          data,
        ) => {
          append({
            entry: {
              type: 'custom',
              customType,
              data,
            },
          })
          contexts.push(data.text)
          projected = true
        },
      })
      const start = extensionHooks.get('session_start') as PiContextHandlers['session_start'] | undefined
      start?.(
        {},
        {
          sessionManager: {
            getBranch: () => history.map(entry => ({
              ...entry,
              type: String(entry.type),
            })),
          },
        },
      )
    }

    const run = async ({ text }: { text: string }) => {
      const plan = turns.take({
        text,
        env,
      })
      contextTokens = 15

      if (plan?.window !== undefined) {
        contextWindow = plan.window
      }

      const user = {
        role: 'user',
        content: text,
        timestamp: Date.now(),
      }
      remember({ message: user })
      send({ record: { type: 'agent_start' } })

      if (text.includes('[auto-compact]')) {
        await compact({
          command: {},
          reason: 'threshold',
        })
      }

      if (exited) {
        return
      }

      const entries = persistent ? readFileSync(
        file,
        'utf8',
      ).trim()
        .split('\n')
        .map(line => JSON.parse(line) as Record_) : []
      const messages: Parameters<PiContextHandlers['context']>[0]['messages'] = entries
        .slice(entries.findLastIndex(entry => entry.type === 'compaction') + 1)
        .flatMap(entry => {
          if (entry.type === 'message' && entry.message && typeof entry.message === 'object') {
            return [entry.message as Parameters<PiContextHandlers['context']>[0]['messages'][number]]
          }

          return []
        })

      if (!messages.some(message => message.role === 'user' && message.timestamp === user.timestamp
        && message.content === user.content)) {
        messages.unshift(user)
      }

      const context = extensionHooks.get('context') as PiContextHandlers['context'] | undefined
      const restored = context?.({ messages })

      if (!projected && restored) {
        for (const message of restored.messages) {
          if (message.role === 'custom' && message.customType === 'othrys-context' && typeof message.content === 'string') {
            contexts.push(message.content)
            projected = true
          }
        }
      }

      send({
        record: {
          type: 'message_end',
          message: user,
        },
      })
      let aborted = false
      send({
        record: {
          type: 'message_start',
          message: {
            role: 'assistant',
            content: [],
          },
        },
      })

      if (text.includes('[hold]')) {
        send({
          record: {
            type: 'message_update',
            assistantMessageEvent: {
              type: 'text_delta',
              contentIndex: 0,
              delta: 'Pi: working',
            },
          },
        })
        remember({
          message: {
            role: 'assistant',
            content: [
              {
                type: 'toolCall',
                id: 'fake-tool',
                name: 'bash',
                arguments: { command: 'echo synthetic' },
              },
            ],
            api: 'fake',
            provider: 'fake',
            model,
            usage: {
              input: 0,
              output: 0,
              cacheRead: 0,
              cacheWrite: 0,
              totalTokens: 0,
              cost: {
                input: 0,
                output: 0,
                cacheRead: 0,
                cacheWrite: 0,
                total: 0,
              },
            },
            stopReason: 'toolUse',
          },
        })
        send({
          record: {
            type: 'tool_execution_start',
            toolCallId: 'fake-tool',
            toolName: 'bash',
          },
        })
      }

      if (plan) {
        const interrupted = Promise.withResolvers<void>()

        held = () => {
          aborted = true
          interrupted.resolve()
        }

        const thought = ({ type }: { type: string }) => send({
          record: {
            type: 'message_update',
            assistantMessageEvent: {
              type,
              contentIndex: 0,
              delta: 'step ',
            },
          },
        })
        const thinking = plan.thinks && setInterval(
          () => {
            if (plan.thinks?.()) {
              thought({ type: 'thinking_delta' })
            }
          },
          THOUGHT_MS,
        )

        if (thinking) {
          thought({ type: 'thinking_start' })
        }

        await Promise.race([
          plan.wait,
          interrupted.promise,
        ])
        clearInterval(thinking)
        held = undefined
      }

      if (text.includes('[hold]')) {
        await new Promise<void>(resolve => {
          held = () => {
            aborted = true; resolve()
          }

          releases.set(
            id,
            resolve,
          )
        })
        held = undefined
        releases.delete(id)
        send({
          record: {
            type: 'tool_execution_end',
            toolCallId: 'fake-tool',
            toolName: 'bash',
          },
        })
        remember({
          message: {
            role: 'toolResult',
            toolCallId: 'fake-tool',
            toolName: 'bash',
            content: [
              {
                type: 'text',
                text: 'synthetic',
              },
            ],
            isError: false,
          },
        })
      }

      if (exited) {
        return
      }

      const history = persistent ? readFileSync(
        file,
        'utf8',
      ).trim()
        .split('\n')
        .map(line => JSON.parse(line) as Record_) : []
      const malformed = history.some(entry => {
        const message = entry.message as Record_ | undefined
        const usage = message?.usage as Record_ | undefined
        const cost = usage?.cost as Record_ | undefined

        return message?.role === 'assistant' && [
          usage?.input,
          usage?.output,
          usage?.cacheRead,
          usage?.cacheWrite,
          usage?.totalTokens,
          cost?.input,
          cost?.output,
          cost?.cacheRead,
          cost?.cacheWrite,
          cost?.total,
        ].some(value => typeof value !== 'number')
      })
      const error = malformed ? "Cannot read properties of undefined (reading 'totalTokens')"
        : text.includes('[expired-anthropic]') ? 'OAuth refresh failed for anthropic: { "error": "invalid_grant" }'
          : text.includes('[expired-openai]') ? 'OAuth refresh failed for openai: OpenAI OAuth token request failed (400): { "error": "invalid_grant" }'
            : text.includes('[fail]') ? 'Synthetic Pi provider failure' : undefined
      const reply = aborted || error ? '' : plan?.reply ?? `Pi: done ${session.answered + 1}`
      const assistant = {
        role: 'assistant',
        content: reply ? [
          {
            type: 'text',
            text: reply,
          },
        ] : [],
        api: 'fake',
        provider: 'fake',
        model,
        usage: {
          input: 10,
          output: 5,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 15,
          cost: {
            input: 0.001,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            total: 0.001,
          },
        },
        stopReason: aborted ? 'aborted' : error ? 'error' : 'stop',
        ...(error ? { errorMessage: error } : {}),
        timestamp: Date.now(),
      }

      if (reply) {
        send({
          record: {
            type: 'message_update',
            assistantMessageEvent: {
              type: 'text_delta',
              contentIndex: 0,
              delta: reply,
            },
          },
        })
      }

      send({
        record: {
          type: 'message_end',
          message: assistant,
        },
      })
      remember({ message: assistant })

      session.answered++
      send({
        record: {
          type: 'agent_settled',
          aborted,
        },
      })
    }

    const compact = async ({
      command,
      reason = 'manual',
    }: {
      command: Record_
      reason?: 'manual' | 'threshold'
    }) => {
      projected = false
      const instructions = typeof command.customInstructions === 'string' ? command.customInstructions : undefined

      if (reason === 'manual') {
        compactions.push({
          session: id,
          instructions,
        })
      }

      send({
        record: {
          type: 'compaction_start',
          reason,
        },
      })
      let aborted = false

      if (instructions?.includes('[hold]')) {
        await new Promise<void>(resolve => {
          held = () => {
            aborted = true
            resolve()
          }

          releases.set(
            id,
            resolve,
          )
        })
        held = undefined
        releases.delete(id)
      }

      let error: string | undefined

      if (aborted) {
        error = 'Compaction aborted'
      } else if (parentId === null || instructions?.includes('[fail]')) {
        error = 'Nothing to compact (session too small)'
      }

      if (error) {
        send({
          record: {
            type: 'compaction_end',
            reason,
            aborted,
            willRetry: false,
            ...aborted ? {} : { errorMessage: `Compaction failed: ${error}` },
          },
        })
        send({
          record: {
            id: command.id,
            type: 'response',
            command: 'compact',
            success: false,
            error,
          },
        })

        return
      }

      const result = {
        summary: 'Synthetic Pi memory retained',
        firstKeptEntryId: parentId,
        tokensBefore: 15,
      }
      contextTokens = 5
      append({
        entry: {
          type: 'compaction',
          ...result,
        },
      })

      const restore = extensionHooks.get('session_compact') as PiContextHandlers['session_compact'] | undefined
      await restore?.(
        {},
        {
          ui: {
          // eslint-disable-next-line othrys/object-params -- Pi owns its RPC UI input signature.
            input: async (
              title,
              placeholder,
              options,
            ) => {
              const request = randomUUID()
              const answer = Promise.withResolvers<string | undefined>()
              contextAnswer = {
                id: request,
                answer,
              }
              send({
                record: {
                  type: 'extension_ui_request',
                  id: request,
                  method: 'input',
                  title,
                  placeholder,
                  timeout: options.timeout,
                },
              })

              return answer.promise
            },
          },
        },
      )

      send({
        record: {
          type: 'compaction_end',
          reason,
          result,
          aborted: false,
          willRetry: false,
        },
      })

      if (reason === 'manual') {
        answer({
          id: command.id,
          command: 'compact',
          data: result,
        })
      }
    }

    let buffered = ''
    stdin.setEncoding('utf8')
    stdin.on(
      'data',
      (chunk: string) => {
        buffered += chunk
        let newline = buffered.indexOf('\n')

        while (newline !== -1) {
          const command = JSON.parse(buffered.slice(
            0,
            newline,
          )) as Record_
          buffered = buffered.slice(newline + 1)
          newline = buffered.indexOf('\n')
          const type = String(command.type)

          if (type === 'extension_ui_response' && contextAnswer && command.id === contextAnswer.id) {
            contextAnswer.answer.resolve(typeof command.value === 'string' ? command.value : undefined)
            contextAnswer = undefined
          } else if (type === 'get_state') {
            answer({
              id: command.id,
              command: type,
              data: {
                sessionId: persistent ? id : undefined,
                sessionFile: persistent ? file : undefined,
                model: {
                  provider: model.split('/')[0],
                  id: model.split('/')[1],
                },
                thinkingLevel: effort,
                isStreaming: false,
              },
            })
          } else if (type === 'get_session_stats') {
            const history = persistent ? readFileSync(
              file,
              'utf8',
            ).trim()
              .split('\n')
              .map(line => JSON.parse(line) as Record_) : []
            const costs = history.map(entry => {
              const message = entry.message as Record_ | undefined
              const usage = message?.usage as Record_ | undefined

              return usage?.cost as Record_ | undefined
            })
            answer({
              id: command.id,
              command: type,
              data: {
                cost: costs.reduce(
                  (
                    total,
                    cost,
                  ) => total + Number(cost?.total ?? 0),
                  0,
                ),
                contextUsage: {
                  tokens: contextTokens,
                  contextWindow,
                },
              },
            })
          } else if (type === 'get_available_models') {
            answer({
              id: command.id,
              command: type,
              data: {
                models: existsSync(join(
                  agentFolder,
                  'auth.json',
                )) ? MODELS : [],
              },
            })
          } else if (type === 'get_commands') {
            answer({
              id: command.id,
              command: type,
              data: {
                commands: [
                  {
                    name: 'skill:review',
                    description: 'Review the change',
                  },
                ],
              },
            })
          } else if (type === 'compact') {
            void compact({ command })
          } else if (type === 'prompt' && String(command.message).includes('[refuse]')) {
            send({
              record: {
                id: command.id,
                type: 'response',
                command: type,
                success: false,
                error: 'Synthetic prompt refused before acceptance',
              },
            })
          } else if (type === 'prompt' || type === 'steer') {
            session.received.push(String(command.message))
            answer({
              id: command.id,
              command: type,
              data: { disposition: type === 'prompt' ? 'started' : 'queued' },
            })

            if (type === 'prompt') {
              void run({ text: String(command.message) })
            } else {
              remember({
                message: {
                  role: 'user',
                  content: String(command.message),
                  timestamp: Date.now(),
                },
              })
            }
          } else if (type === 'abort') {
            session.interrupts = (session.interrupts ?? 0) + 1
            held?.()
            answer({
              id: command.id,
              command: type,
            })
          } else if (type === 'set_model') {
            model = `${String(command.provider)}/${String(command.modelId)}`
            session.model = model
            append({
              entry: {
                type: 'model_change',
                provider: command.provider,
                modelId: command.modelId,
              },
            })
            effort = 'medium'
            session.effort = effort
            append({
              entry: {
                type: 'thinking_level_change',
                thinkingLevel: effort,
              },
            })
            answer({
              id: command.id,
              command: type,
            })
          } else if (type === 'set_thinking_level') {
            if (effort !== command.level) {
              append({
                entry: {
                  type: 'thinking_level_change',
                  thinkingLevel: command.level,
                },
              })
            }

            effort = String(command.level)
            session.effort = effort
            answer({
              id: command.id,
              command: type,
            })
          } else {
            answer({
              id: command.id,
              command: type,
            })
          }
        }
      },
    )
    stdin.on(
      'end',
      () => child.kill(),
    )

    return child as unknown as ChildProcess
  }

  return {
    plan: turns.plan,
    sessions,
    compactions,
    spawnPi,
    release({ session }: { session: string }) {
      const release = releases.get(session)

      if (!release) {
        return false
      }

      release()

      return true
    },
  }
}
