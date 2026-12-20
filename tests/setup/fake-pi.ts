import type { ChildProcess } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import type { SpawnPi } from '#workers/pi.ts'
import type { AgentSession } from './agents.ts'

type Record_ = Record<string, unknown>

const MODELS = [
  {
    provider: 'fake',
    id: 'quick',
    name: 'Fake quick',
  },
  {
    provider: 'fake',
    id: 'deep',
    name: 'Fake deep',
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
  const sessions: AgentSession[] = []

  const spawnPi: SpawnPi = ({
    cwd,
    env,
    args,
  }) => {
    const resumed = flag({
      args,
      name: '--session',
    })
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
    }) ?? 'fake/quick'
    let effort = flag({
      args,
      name: '--thinking',
    }) ?? 'medium'
    const session: AgentSession = {
      id,
      provider: 'pi',
      resumed: Boolean(resumed),
      cwd,
      env,
      received: [],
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

    let parentId: string | null = null

    const remember = ({ message }: { message: Record_ }) => {
      if (!persistent) {
        return
      }

      const entryId = randomBytes(4).toString('hex')
      appendFileSync(
        file,
        `${JSON.stringify({
          type: 'message',
          id: entryId,
          parentId,
          timestamp: new Date().toISOString(),
          message,
        })}\n`,
      )
      parentId = entryId
    }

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

    const run = async ({ text }: { text: string }) => {
      const user = {
        role: 'user',
        content: text,
        timestamp: Date.now(),
      }
      remember({ message: user })
      send({ record: { type: 'agent_start' } })
      send({
        record: {
          type: 'message_end',
          message: user,
        },
      })
      let aborted = false

      if (text.includes('[hold]')) {
        await new Promise<void>(resolve => {
          held = () => {
            aborted = true
            resolve()
          }
        })
        held = undefined
      }

      const reply = aborted ? '' : `Pi: done ${session.answered + 1}`
      const assistant = {
        role: 'assistant',
        content: reply ? [
          {
            type: 'text',
            text: reply,
          },
        ] : [],
        provider: 'fake',
        model,
        usage: {
          input: 10,
          output: 5,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 15,
          cost: { total: 0.001 },
        },
        stopReason: aborted ? 'aborted' : 'stop',
        timestamp: Date.now(),
      }
      send({
        record: {
          type: 'message_start',
          message: {
            role: 'assistant',
            content: [],
          },
        },
      })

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

          if (type === 'get_state') {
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
          } else if (type === 'get_available_models') {
            answer({
              id: command.id,
              command: type,
              // Like Pi, list models only for a folder that is signed in.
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
          } else if (type === 'prompt' || type === 'steer') {
            session.received.push(String(command.message))
            answer({
              id: command.id,
              command: type,
              data: { disposition: type === 'prompt' ? 'started' : 'queued' },
            })

            if (type === 'prompt') {
              void run({ text: String(command.message) })
            }
          } else if (type === 'abort') {
            held?.()
            answer({
              id: command.id,
              command: type,
            })
          } else if (type === 'set_model') {
            model = `${String(command.provider)}/${String(command.modelId)}`
            session.model = model
            answer({
              id: command.id,
              command: type,
            })
          } else if (type === 'set_thinking_level') {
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
    sessions,
    spawnPi,
  }
}
