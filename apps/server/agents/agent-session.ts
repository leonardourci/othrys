import { randomUUID } from 'node:crypto'
import { nativeSession, type NativeEvent } from './native-session.ts'
import type { HostedInput, HostedSession, InputReceipt, TurnOutcome } from './provider.ts'

export type AgentEnd = {
  status: TurnOutcome['status']
  error?: string
  errorShown?: true
}
export interface AgentDriver {
  id: string
  path?: string
  ended?: Promise<Error>
  send({
    input,
    accepted,
    emit,
  }: {
    input: HostedInput
    accepted(): void
    emit({ event }: { event: NativeEvent }): void
  }): Promise<AgentEnd>
  // `stopped` refuses the input; `carry` keeps it for the next turn, after an interrupt that kept queued inputs.
  steer?({ input }: { input: HostedInput }): Promise<void | { stopped: true } | { carry: true }>
  set: HostedSession['set']
  interrupt: HostedSession['interrupt']
  close: HostedSession['close']
  commands?: HostedSession['commands']
}

export function agentSession({ driver }: { driver: AgentDriver }): HostedSession {
  const prefetched = new Map<string, HostedInput>()
  const cancelled = new Set<string>()
  // Steering inputs an interrupt left queued; each starts the next turn, already taken.
  const carried: HostedInput[] = []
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
  const receipt = ({
    input,
    ...receipt
  }: { input: HostedInput } & Omit<InputReceipt, 'inputId'>) => emit({
    event: {
      type: 'input',
      receipt: {
        inputId: input.id,
        context: receipt.phase === 'refused' ? input.context : undefined,
        ...receipt,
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
      set: driver.set.bind(driver),
      commands: driver.commands?.bind(driver),
      async interrupt({ cancelQueued }) {
        stopGeneration++

        if (cancelQueued) {
          carried.length = 0

          for (const input of prefetched.values()) {
            cancelled.add(input.id)
            receipt({
              input,
              phase: 'refused',
              stopped: true,
            })
          }

          prefetched.clear()
        }

        await driver.interrupt({ cancelQueued })
      },
      async* run({
        input,
        emit: publish,
      }) {
        emit = publish
        const messages = input[Symbol.asyncIterator]()
        let incoming = messages.next()
        let inputEnded = false

        while (!inputEnded || carried.length) {
          const resumed = carried.shift()
          let message: HostedInput

          if (resumed) {
            message = resumed
          } else {
            const next = await Promise.race([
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

            incoming = messages.next()
            message = next.value
          }

          if (cancelled.delete(message.id)) {
            continue
          }

          prefetched.delete(message.id)
          const generation = stopGeneration
          const turn = randomUUID()
          const inputIds: string[] = []

          if (!resumed) {
            receipt({
              input: message,
              phase: 'taken',
            })
          }

          yield {
            type: 'turn-started',
            turn,
          }
          yield 'working'

          if (generation !== stopGeneration) {
            receipt({
              input: message,
              phase: 'refused',
              stopped: true,
            })
            yield {
              type: 'result',
              turn,
              inputIds,
              status: 'interrupted',
              queued: prefetched.size,
            }
            yield 'finished'
            continue
          }

          let accepted = false
          const result = (async () => {
            let end: AgentEnd

            try {
              end = await driver.send({
                input: message,
                emit,
                accepted: () => {
                  accepted = true
                  inputIds.push(message.id)
                  receipt({
                    input: message,
                    phase: 'confirmed',
                    turn,
                  })
                },
              })
            } catch (error) {
              end = {
                status: 'failed',
                error: (error as Error).message,
              }
            }

            if (!accepted) {
              receipt({
                input: message,
                phase: 'refused',
                stopped: end.status === 'interrupted' ? true : undefined,
                error: end.status === 'interrupted' ? undefined : end.error ?? 'The command did not accept this input',
              })
            }

            return { end }
          })()
          let end: AgentEnd

          for (;;) {
            const event = await Promise.race([
              result,
              ...exits,
              ...(driver.steer && !inputEnded ? [incoming.then(read => ({ read }))] : []),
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

            prefetched.delete(message.id)
            receipt({
              input: message,
              phase: 'taken',
            })

            try {
              const disposition = await driver.steer!({ input: message })

              if (disposition && 'stopped' in disposition) {
                receipt({
                  input: message,
                  phase: 'refused',
                  stopped: true,
                })
                continue
              }

              if (disposition && 'carry' in disposition) {
                prefetched.set(
                  message.id,
                  message,
                )
                carried.push(message)
                continue
              }

              inputIds.push(message.id)
              receipt({
                input: message,
                phase: 'confirmed',
                turn,
              })
            } catch (error) {
              receipt({
                input: message,
                phase: 'refused',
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
            queued: prefetched.size,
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
          prefetched.set(
            message.id,
            message,
          )
          yield message
        }
      }

      return session.run({
        input: tracked(),
        observe,
      })
    },
  }
}
