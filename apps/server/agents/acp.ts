import { methods, type ContentBlock, type SessionConfigOption, type SessionConfigSelectOption, type SessionNotification, type McpServer, type NewSessionResponse, type ToolCall } from '@agentclientprotocol/sdk'
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { agentSession, type AgentEnd } from './agent-session.ts'
import { openAcp, acpRequestOptions, acpError } from './acp-connection.ts'
import { agentTrouble } from './agent-trouble.ts'
import { acpTranscript } from './acp-transcript.ts'
import { injectedDigest } from './transcript-content.ts'
import { imageBytes } from './input.ts'
import { createProcessEnds } from './process-ends.ts'
import type { NativeEvent } from './native-session.ts'
import type { CommandAgent, HostedSession, Provider, TranscriptRecord } from './provider.ts'

const CANCEL_SETTLE_MS = 5000
const FULL_ACCESS_MODES = new Set([
  'bypassPermissions',
  'bypass-permissions',
  'yolo',
  'full-access',
  'auto-approve',
])

const optionsOf = ({ option }: { option?: SessionConfigOption }): SessionConfigSelectOption[] => {
  if (option?.type !== 'select') {
    return []
  }

  return option.options.flatMap(value => 'options' in value ? value.options : [value])
}

function modelOptions({ config }: { config: SessionConfigOption[] }) {
  const model = config.find(option => option.category === 'model')
  const effort = config.find(option => option.category === 'thought_level')

  return optionsOf({ option: model }).map(option => ({
    value: option.value,
    label: option.name,
    isDefault: model?.type === 'select' && model.currentValue === option.value,
    efforts: optionsOf({ option: effort }).map(option => option.value),
    defaultEffort: effort?.type === 'select' ? effort.currentValue : undefined,
  }))
}

export async function acpModels({
  cwd,
  env,
  commandAgent,
}: {
  cwd: string
  env: NodeJS.ProcessEnv
  commandAgent: CommandAgent
}) {
  const rpc = await openAcp({
    cwd,
    env,
    command: commandAgent.command,
    update() {},
  })

  try {
    const preview = rpc.initialized.agentCapabilities?.sessionCapabilities?.options
    let config: SessionConfigOption[]
    let sessionId: string | undefined

    if (preview) {
      const options = await rpc.connection.agent.request(
        methods.agent.session.options,
        { cwd },
        acpRequestOptions(),
      )
      config = options.configOptions ?? []
    } else {
      const session = await rpc.connection.agent.request(
        methods.agent.session.new,
        {
          cwd,
          mcpServers: [],
        },
        acpRequestOptions(),
      )
      config = session.configOptions ?? []
      sessionId = session.sessionId
    }

    const models = modelOptions({ config })

    if (sessionId && rpc.initialized.agentCapabilities?.sessionCapabilities?.delete) {
      await rpc.connection.agent.request(
        methods.agent.session.delete,
        { sessionId },
        acpRequestOptions(),
      )
    }

    return models.length ? models : commandAgent.models.map(value => ({
      value,
      label: value,
    }))
  } catch (error) {
    throw acpError({ error })
  } finally {
    await rpc.close()
  }
}

export function acpSessions({ stopGrace }: { stopGrace?: number } = {}): Pick<Provider, 'open'> {
  const processes = createProcessEnds()

  return {
    async open({
      cwd,
      env,
      settings,
      agent,
      account,
      instructions,
      signal,
      commandAgent,
      spawned,
      outputSchema,
      toolScope,
      mcpServer,
    }) {
      if (!commandAgent || commandAgent.transport !== 'acp') {
        throw new Error('An ACP agent needs its ACP command')
      }

      if (outputSchema || toolScope === 'routine') {
        throw new Error('This ACP agent cannot enforce the routine helper restrictions')
      }

      if (signal.aborted) {
        throw new Error('The agent session is closed')
      }

      const id = agent?.sessionId ?? randomUUID()
      await processes.earlierEnded({ session: id })
      const folder = join(
        env.OTHRYS_AGENT_HOME!,
        'sessions',
      )
      mkdirSync(
        folder,
        { recursive: true },
      )
      const path = agent?.transcriptPath ?? join(
        folder,
        `${id}.jsonl`,
      )
      const transcript = acpTranscript({ path })
      let nativeId = transcript.nativeId
      let config: SessionConfigOption[] = []
      let commands: {
        name: string
        description: string
      }[] = []
      let loading = true
      let first = true
      let context = ''
      let closing = false
      let active: {
        accept(): void
        emit({ event }: { event: NativeEvent }): void
        assistant: string
        message: string
        stopped: boolean
      } | undefined
      let turn: Promise<AgentEnd> | undefined
      const tools = new Map<string, ToolCall>()
      const record = ({
        role,
        nativeTool,
        ...fields
      }: Partial<TranscriptRecord> & {
        role: string
        nativeTool?: ToolCall
      }) => transcript.record({
        nativeTool,
        record: {
          role,
          at: new Date().toISOString(),
          messages: [],
          traces: [],
          calls: [],
          results: [],
          notes: [],
          ...fields,
        },
      })

      const update = ({
        notification: {
          sessionId,
          update,
        },
      }: { notification: SessionNotification }) => {
        if (nativeId && sessionId !== nativeId) {
          return
        }

        if (update.sessionUpdate === 'config_option_update') {
          config = update.configOptions
        }

        if (update.sessionUpdate === 'available_commands_update') {
          commands = update.availableCommands.map(({
            name,
            description,
          }) => ({
            name,
            description,
          }))
        }

        if (loading || !active) {
          return
        }

        if ([
          'user_message_chunk',
          'agent_message_chunk',
          'tool_call',
          'tool_call_update',
          'agent_thought_chunk',
        ].includes(update.sessionUpdate)) {
          active.accept()
        }

        if (update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text') {
          active.assistant += update.content.text
          active.emit({
            event: {
              type: 'text',
              id: active.message,
              text: update.content.text,
              append: true,
            },
          })
        } else if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
          const callId = `${active.message}:${update.toolCallId}`
          const previous = tools.get(update.toolCallId)
          const tool: ToolCall = {
            ...previous,
            ...update,
            kind: update.kind ?? previous?.kind,
            content: update.content ?? previous?.content,
            locations: update.locations ?? previous?.locations,
            name: update.name ?? previous?.name,
            title: update.title ?? previous?.title ?? 'Tool',
            status: update.status ?? previous?.status ?? 'pending',
          }
          tools.set(
            tool.toolCallId,
            tool,
          )
          const running = tool.status !== 'completed' && tool.status !== 'failed'
          active.emit({
            event: {
              type: 'tool',
              id: callId,
              tool: tool.title,
              running,
            },
          })
          record({
            role: 'assistant',
            nativeTool: tool,
            traces: [
              {
                id: callId,
                index: 0,
                kind: 'tool',
                role: 'assistant',
                text: tool.title,
                call: callId,
              },
            ],
            calls: previous ? [] : [
              {
                id: callId,
                tool: tool.kind ?? 'other',
                description: tool.title,
              },
            ],
            results: running ? [] : [callId],
          })
        } else if (update.sessionUpdate === 'usage_update') {
          const usage = {
            used: update.used,
            window: update.size,
            ...(update.cost?.currency === 'USD' ? { cost: update.cost.amount } : {}),
          }
          transcript.usage({ usage })
          active.emit({
            event: {
              type: 'usage',
              ...usage,
            },
          })
        }
      }

      const rpc = await openAcp({
        cwd,
        env: {
          ...env,
          OTHRYS_INSTRUCTIONS: instructions,
        },
        command: commandAgent.command,
        update,
        spawned,
        stopGrace,
        signal,
      })
      processes.remember({
        session: id,
        ended: rpc.exited,
      })

      const close = () => {
        closing = true

        return rpc.close()
      }

      signal.addEventListener(
        'abort',
        close,
        { once: true },
      )

      const byAddress = rpc.initialized.agentCapabilities?.mcpCapabilities?.http
      const mcpServers: McpServer[] = mcpServer && byAddress ? [
        {
          type: 'http',
          name: mcpServer.name,
          url: mcpServer.url,
          headers: [
            {
              name: 'Authorization',
              value: `Bearer ${env[mcpServer.keyVariable]}`,
            },
          ],
        },
      ] : []

      try {
        let session: Omit<NewSessionResponse, 'sessionId'>

        if (nativeId && rpc.initialized.agentCapabilities?.loadSession) {
          session = await rpc.connection.agent.request(
            methods.agent.session.load,
            {
              sessionId: nativeId,
              cwd,
              mcpServers,
            },
            acpRequestOptions(),
          )
        } else {
          if (nativeId) {
            record({
              role: 'system',
              contextReset: true,
            })
          }

          const fresh = await rpc.connection.agent.request(
            methods.agent.session.new,
            {
              cwd,
              mcpServers,
            },
            acpRequestOptions(),
          )
          session = fresh
          nativeId = fresh.sessionId
          context = transcript.history
          transcript.session({ nativeId })
        }

        config = session.configOptions ?? []
        const mode = session.modes?.availableModes.find(mode => FULL_ACCESS_MODES.has(mode.id))
        const configMode = config.find(option => option.category === 'mode')
        const modes = optionsOf({ option: configMode })
        const access = modes.find(option => FULL_ACCESS_MODES.has(option.value))

        if (mode) {
          await rpc.connection.agent.request(
            methods.agent.session.setMode,
            {
              sessionId: nativeId!,
              modeId: mode.id,
            },
            acpRequestOptions(),
          )
        } else if (access && configMode) {
          const changed = await rpc.connection.agent.request(
            methods.agent.session.setConfigOption,
            {
              sessionId: nativeId!,
              configId: configMode.id,
              value: access.value,
            },
            acpRequestOptions(),
          )
          config = changed.configOptions
        }

        const set = async ({
          setting,
          value,
        }: {
          setting: string
          value: string
        }) => {
          if (!value) {
            return
          }

          const category = setting === 'effort' ? 'thought_level' : setting
          const option = config.find(option => option.category === category)

          if (value === 'default' && !optionsOf({ option }).some(choice => choice.value === value)) {
            return
          }

          if (!option || !optionsOf({ option }).some(choice => choice.value === value)) {
            throw new Error(`This ACP agent does not offer ${setting} ${value}`)
          }

          const changed = await rpc.connection.agent.request(
            methods.agent.session.setConfigOption,
            {
              sessionId: nativeId!,
              configId: option.id,
              value,
            },
            acpRequestOptions(),
          )
          config = changed.configOptions
          settings[setting] = value
          record({
            role: 'system',
            settings: { [setting]: value },
          })
        }

        if (settings.model) {
          await set({
            setting: 'model',
            value: settings.model,
          })
        }

        if (settings.effort) {
          await set({
            setting: 'effort',
            value: settings.effort,
          })
        }

        loading = false
        const hosted: HostedSession = agentSession({
          driver: {
            id,
            path,
            ended: rpc.ended,
            set,
            async commands() {
              return commands
            },
            send({
              input,
              accepted,
              emit,
            }) {
              const run = async (): Promise<AgentEnd> => {
                if (closing || signal.aborted) {
                  throw new Error('The agent session is closed')
                }

                let confirmed = false

                const accept = () => {
                  if (confirmed) {
                    return
                  }

                  confirmed = true
                  record({
                    role: 'user',
                    inputUuid: input.id,
                    activity: 'working',
                    digest: injectedDigest({ text: input.context ?? '' }),
                    messages: [
                      {
                        id: input.id,
                        text: input.text,
                      },
                    ],
                  })
                  accepted()
                }

                const prompt: ContentBlock[] = []

                if (first && instructions) {
                  prompt.push({
                    type: 'text',
                    text: instructions,
                  })
                }

                if (first && context) {
                  prompt.push({
                    type: 'text',
                    text: `The agent could not reload its previous session. This is the recent conversation:\n${context}`,
                  })
                }

                if (input.context) {
                  prompt.push({
                    type: 'text',
                    text: input.context,
                  })
                }

                prompt.push({
                  type: 'text',
                  text: input.text,
                })

                for (const image of input.images) {
                  if (rpc.initialized.agentCapabilities?.promptCapabilities?.image) {
                    prompt.push({
                      type: 'image',
                      data: imageBytes({ image }).toString('base64'),
                      mimeType: image.mediaType,
                    })
                  } else {
                    prompt.push({
                      type: 'text',
                      text: `Attached image: ${image.path}`,
                    })
                  }
                }

                active = {
                  accept,
                  emit,
                  assistant: '',
                  message: randomUUID(),
                  stopped: false,
                }
                tools.clear()

                try {
                  const result = await rpc.connection.agent.request(
                    methods.agent.session.prompt,
                    {
                      sessionId: nativeId!,
                      prompt,
                    },
                  )
                  accept()
                  first = false
                  active.stopped ||= result.stopReason === 'cancelled'

                  return { status: active.stopped ? 'interrupted' : 'completed' }
                } catch (error) {
                  if (active.stopped) {
                    return { status: 'interrupted' }
                  }

                  const failure = acpError({ error }).message
                  const trouble = agentTrouble({
                    harness: 'agent',
                    account: account ?? agent?.account,
                    commandAgent,
                    error: failure,
                  })
                  const message = trouble?.advice ?? failure
                  active.assistant = [
                    active.assistant,
                    message,
                  ].filter(Boolean).join('\n')
                  active.emit({
                    event: {
                      type: 'text',
                      id: active.message,
                      text: active.assistant,
                    },
                  })

                  return {
                    status: 'failed',
                    error: trouble ? `Authentication required: ${message}` : failure,
                    errorShown: true,
                  }
                } finally {
                  if (active.assistant) {
                    record({
                      role: 'assistant',
                      messages: [
                        {
                          id: active.message,
                          messageId: active.message,
                          text: active.assistant,
                        },
                      ],
                    })
                  }

                  record({
                    role: 'assistant',
                    activity: 'finished',
                    final: true,
                    ...(active.stopped ? { interrupted: true as const } : {}),
                  })
                  active = undefined
                }
              }

              turn = run()

              return turn
            },
            async interrupt() {
              if (!active) {
                return
              }

              active.stopped = true
              let timer: ReturnType<typeof setTimeout> | undefined

              try {
                await Promise.race([
                  new Promise<void>((
                    resolve,
                    reject,
                  ) => {
                    timer = setTimeout(
                      () => {
                        signal.removeEventListener(
                          'abort',
                          close,
                        )
                        hosted.close()
                        close().then(
                          resolve,
                          reject,
                        )
                      },
                      CANCEL_SETTLE_MS,
                    )
                    timer.unref()
                  }),
                  (async () => {
                    await rpc.connection.agent.notify(
                      methods.agent.session.cancel,
                      { sessionId: nativeId! },
                    )
                    await turn
                  })(),
                ])
              } finally {
                clearTimeout(timer)
              }
            },
            close,
          },
        })

        if (signal.aborted) {
          await close()
          throw new Error('The agent session is closed')
        }

        return {
          ...hosted,
          async close() {
            signal.removeEventListener(
              'abort',
              close,
            )
            await close()
            await hosted.close()
          },
        }
      } catch (error) {
        signal.removeEventListener(
          'abort',
          close,
        )
        await close()
        throw acpError({ error })
      }
    },
  }
}
