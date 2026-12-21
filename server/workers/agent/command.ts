import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFileSync, mkdirSync } from 'node:fs'
import { basename, join } from 'node:path'
import { readSettings } from '#settings/store.ts'
import { signalTree } from '#workers/children.ts'
import { lowerAgentPriority } from '#workers/agent-priority.ts'
import type { Provider, TranscriptReader } from '#workers/provider.ts'
import { transcriptText } from '#workers/transcript-content.ts'
import { object } from '#workers/transcript-usage.ts'
import { agentSession, type AgentEnd } from './session.ts'
import type { NativeEvent } from '#workers/native-session.ts'

export interface CommandAgent {
  label: string
  command: string[]
  models: string[]
}
const CLOSE_GRACE_MS = 5000
const STDERR_TAIL = 4000

const profile = ({ env }: { env: NodeJS.ProcessEnv }) => {
  const name = basename(env.OTHRYS_AGENT_HOME ?? '')
  const config = readSettings().settings.agents[name]

  if (!config) {
    throw new Error(`No command agent configured for ${name}`)
  }

  return config
}

export function commandProvider(): Provider {
  return {
    async models({ env }) {
      return profile({ env }).models.map(value => ({
        value,
        label: value,
      }))
    },
    async defaults({ models }) {
      return models
    },
    async open({
      cwd,
      env,
      settings,
      agent,
      instructions,
      signal,
      spawned,
    }) {
      const config = profile({ env })
      const id = agent?.sessionId ?? randomUUID()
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
      let emit: ({ event }: { event: NativeEvent }) => void = () => {}
      let active: ChildProcess | undefined
      let stopped = false
      const remember = ({
        role,
        text,
        id = randomUUID(),
      }: {
        role: string
        text: string
        id?: string
      }) => appendFileSync(
        path,
        `${JSON.stringify({
          othrysAgent: 1,
          id,
          role,
          text,
          at: new Date().toISOString(),
        })}\n`,
      )

      const kill = ({
        child,
        force = false,
      }: {
        child: ChildProcess
        force?: boolean
      }) => {
        const signal = force ? 'SIGKILL' : 'SIGTERM'

        if (child.pid) {
          signalTree({
            pid: child.pid,
            signal,
            groupOnly: child.exitCode !== null || child.signalCode !== null,
          })
        } else {
          child.kill(signal)
        }
      }

      const close = () => {
        if (!active) {
          return
        }

        stopped = true
        const child = active
        kill({ child })
        const timer = setTimeout(
          () => kill({
            child,
            force: true,
          }),
          CLOSE_GRACE_MS,
        )
        timer.unref()
        child.once(
          'close',
          () => clearTimeout(timer),
        )
      }

      signal.addEventListener(
        'abort',
        close,
        { once: true },
      )

      return agentSession({
        driver: {
          id,
          path,
          listen({ emit: listener }) {
            emit = listener
          },
          async send({
            input,
            accepted,
          }) {
            if (signal.aborted) {
              throw new Error('The agent session is closed')
            }

            if (input.images.length) {
              throw new Error('This command agent accepts text only')
            }

            stopped = false
            remember({
              role: 'user',
              text: input.text,
            })
            const values: Record<string, string> = {
              session: id,
              model: settings.model ?? '',
              effort: settings.effort ?? '',
              cwd,
              prompt: input.text,
              instructions: instructions ?? '',
            }
            const [
              command,
              ...args
            ] = config.command.map(part => part.replace(
              /\{(session|model|effort|cwd|prompt|instructions)\}/g,
              (
                _,
                key: string,
              ) => values[key]!,
            ))
            const child = spawn(
              command!,
              args,
              {
                cwd,
                env: {
                  ...env,
                  OTHRYS_INSTRUCTIONS: instructions,
                },
                stdio: 'pipe',
                detached: true,
              },
            )
            active = child
            lowerAgentPriority({ child })
            spawned?.({ child })
            let text = '', stderr = ''
            const message = randomUUID()
            child.stdout.setEncoding('utf8')
            child.stderr.setEncoding('utf8')
            child.stdout.on(
              'data',
              (chunk: string) => {
                text += chunk; emit({
                  event: {
                    type: 'text',
                    id: message,
                    text: chunk,
                    append: true,
                  },
                })
              },
            )
            child.stderr.on(
              'data',
              (chunk: string) => {
                stderr = (stderr + chunk).slice(-STDERR_TAIL)
              },
            )
            const ended = new Promise<AgentEnd>(resolve => {
              child.on(
                'error',
                error => resolve({
                  status: 'failed',
                  error: error.message,
                }),
              )
              child.on(
                'close',
                code => resolve(stopped ? { status: 'interrupted' } : code === 0 ? { status: 'completed' } : {
                  status: 'failed',
                  error: stderr.trim() || `Agent exited with code ${code}`,
                }),
              )
            })
            child.stdin.on(
              'error',
              (error: NodeJS.ErrnoException) => {
                if (error.code !== 'EPIPE') {
                  child.emit('error', error)
                }
              },
            )

            if (!config.command.some(part => part.includes('{prompt}'))) {
              child.stdin.end(input.text)
            } else {
              child.stdin.end()
            }

            child.once(
              'spawn',
              accepted,
            )
            const end = await ended
            active = undefined
            const finalText = [
              text,
              end.error,
            ].filter(Boolean).join('\n')
            remember({
              role: 'assistant',
              id: message,
              text: finalText,
            })

            if (end.error) {
              emit({
                event: {
                  type: 'text',
                  id: message,
                  text: finalText,
                },
              })

              return {
                ...end,
                errorShown: true,
              }
            }

            return end
          },
          async set({
            setting,
            value,
          }) {
            settings[setting] = value
          },
          async interrupt() {
            close()
          },
          close() {
            signal.removeEventListener(
              'abort',
              close,
            ); close()
          },
        },
      })
    },
  }
}

export const readCommandTranscript: TranscriptReader = ({ record }) => {
  const entry = object({ value: record })

  if (entry.othrysAgent !== 1) {
    return undefined
  }

  const role = String(entry.role)

  return {
    role,
    at: String(entry.at),
    activity: role === 'user' ? 'working' : 'finished',
    final: role === 'assistant',
    messages: transcriptText({
      id: String(entry.id),
      messageId: role === 'assistant' ? String(entry.id) : undefined,
      at: String(entry.at),
      texts: [
        {
          text: String(entry.text),
          block: 0,
        },
      ],
    }),
    traces: [],
    calls: [],
    results: [],
    notes: [],
  }
}
