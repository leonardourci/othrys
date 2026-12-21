import { randomUUID } from 'node:crypto'
import { nativeSession, type NativeEvent } from '#workers/native-session.ts'
import type { HostedInput, HostedSession, TurnOutcome } from '#workers/provider.ts'

export type AgentEnd = {
  status: TurnOutcome['status']
  error?: string
  errorShown?: true
}
export interface AgentDriver {
  id: string
  path?: string
  ended?: Promise<Error>
  listen({ emit }: { emit({ event }: { event: NativeEvent }): void }): void
  send({
    input,
    accepted,
  }: {
    input: HostedInput
    accepted(): void
  }): Promise<AgentEnd>
  steer?({ input }: { input: HostedInput }): Promise<void>
  set: HostedSession['set']
  interrupt: HostedSession['interrupt']
  close: HostedSession['close']
  commands?: HostedSession['commands']
}

// Drivers own the wire format; turn ownership and input receipts are shared by every CLI.
export function agentSession({ driver }: { driver: AgentDriver }): HostedSession {
  const queued: HostedInput[] = []
  const pending = new Map<string, HostedInput>()
  const cancelled = new Set<string>()
  let stopGeneration = 0
  let closeLoop = () => {}
  const closed = new Promise<{ closed: true }>(resolve => {
    closeLoop = () => resolve({ closed: true })
  })
  const ended = driver.ended?.then(error => ({ failed: error }))
  const exits = [
    closed,
    ...(ended ? [ended] : []),
  ]
  let emit: ({ event }: { event: NativeEvent }) => void = () => {}
  const refuse = ({
    input,
    error,
    stopped,
  }: {
    input: HostedInput
    error?: string
    stopped?: true
  }) => emit({
    event: {
      type: 'input',
      receipt: {
        inputId: input.id,
        phase: 'refused',
        error,
        stopped,
      },
    },
  })

  const session = nativeSession({
    native: {
      id: driver.id,
      path: driver.path,
      close() {
        closeLoop()

        return driver.close()
      },
      set: ({
        setting,
        value,
      }) => driver.set({
        setting,
        value,
      }),
      commands: driver.commands?.bind(driver),
      async interrupt({ cancelQueued }) {
        stopGeneration++

        if (cancelQueued) {
          for (const input of pending.values()) {
            cancelled.add(input.id)
            refuse({
              input,
              stopped: true,
            })
          }

          pending.clear()

          for (const input of queued.splice(0)) {
            cancelled.delete(input.id)
          }
        }

        await driver.interrupt({ cancelQueued })
      },
      async* run({
        input,
        emit: publish,
      }) {
        emit = publish
        driver.listen({ emit })
        const messages = input[Symbol.asyncIterator]()
        let incoming = messages.next()
        let inputEnded = false

        while (!inputEnded || queued.length) {
          const fromQueue = queued.length > 0
          const next = fromQueue ? {
            done: false as const,
            value: queued.shift()!,
          }
            : await Promise.race([
              incoming,
              ...exits,
            ])

          if ('closed' in next) {
            return
          }

          if ('failed' in next) {
            throw next.failed
          }

          if (next.done) {
            return
          }

          if (!fromQueue) {
            incoming = messages.next()
          }

          const message = next.value

          if (cancelled.delete(message.id)) {
            continue
          }

          pending.delete(message.id)
          const generation = stopGeneration
          const turn = randomUUID()
          const inputIds: string[] = []
          emit({
            event: {
              type: 'input',
              receipt: {
                inputId: message.id,
                phase: 'taken',
              },
            },
          })
          yield {
            type: 'turn-started',
            turn,
          }
          yield 'working'

          if (generation !== stopGeneration) {
            refuse({
              input: message,
              stopped: true,
            })
            yield {
              type: 'result',
              turn,
              inputIds,
              status: 'interrupted',
              queued: queued.length,
            }
            yield 'finished'
            continue
          }

          let accepted = false
          const confirm = ({ message }: { message: HostedInput }) => emit({
            event: {
              type: 'input',
              receipt: {
                inputId: message.id,
                phase: 'confirmed',
                turn,
              },
            },
          })
          const result = driver.send({
            input: message,
            accepted: () => {
              accepted = true; inputIds.push(message.id); confirm({ message })
            },
          }).then(
            end => {
              if (!accepted) {
                refuse({
                  input: message,
                  error: end.error ?? 'The command did not accept this input',
                })
              }

              return { end }
            },
            (error: Error) => {
              if (!accepted) {
                refuse({
                  input: message,
                  error: error.message,
                })
              }

              return {
                end: {
                  status: 'failed' as const,
                  error: error.message,
                },
              }
            },
          )
          let end: AgentEnd

          for (;;) {
            const event = await Promise.race([
              result,
              ...exits,
              ...(inputEnded ? [] : [incoming.then(read => ({ read }))]),
            ])

            if ('closed' in event) {
              return
            }

            if ('failed' in event) {
              throw event.failed
            }

            if ('end' in event) {
              end = event.end
              break
            }

            if (event.read.done) {
              inputEnded = true
              continue
            }

            incoming = messages.next()
            const message = event.read.value

            if (cancelled.delete(message.id)) {
              continue
            }

            if (!driver.steer) {
              queued.push(message)
              continue
            }

            pending.delete(message.id)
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
              await driver.steer({ input: message })
              inputIds.push(message.id)
              confirm({ message })
            } catch (error) {
              refuse({
                input: message,
                error: (error as Error).message,
              })
            }
          }

          if (end.error && !end.errorShown) {
            emit({
              event: {
                type: 'text',
                id: `${turn}:error`,
                text: end.error,
              },
            })
          }

          yield {
            type: 'result',
            turn,
            inputIds,
            ...end,
            queued: queued.length,
          }
          yield 'finished'
        }
      },
    },
  })

  return {
    ...session,
    run({
      input,
      observe,
    }) {
      const tracked = async function* () {
        for await (const message of input) {
          pending.set(
            message.id,
            message,
          ); yield message
        }
      }

      return session.run({
        input: tracked(),
        observe,
      })
    },
  }
}
