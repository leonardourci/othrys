import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import type { AgentProcess, HostedSession, NativeWork, ProcessEnd, Provider, TurnOutcome } from '#agents/provider.ts'
import type { ProviderId } from '#agents/providers.ts'
import { killLeaderOnly } from '#agents/stop-child.ts'
import { log } from '#diagnostics/diagnostics.ts'
import type { MainAnswers } from '#workers/session-seam.ts'
import { eventStream } from './event-stream.ts'
import { errorOf, frameError, type FromRunner, type HeldSummary, type OpenedSession, type ToRunner } from './frames.ts'
import { sessionInputs } from './session-inputs.ts'

type OpenOptions = Parameters<Provider<AgentProcess>['open']>[0]
type Call = Extract<ToRunner, { call: string }>
type SessionFrame = Extract<FromRunner, { session: string }>

const IDLE: NativeWork = {
  runningTurns: [],
  runningTools: [],
  unsettledInputs: [],
  pendingControls: [],
  queue: {
    knowledge: 'known',
    count: 0,
  },
  background: {
    knowledge: 'known',
    tasks: [],
  },
}

class RunnerProcess extends EventEmitter implements AgentProcess {
  pid?: number
  exitCode: number | null = null
  signalCode: NodeJS.Signals | null = null
  ended = Promise.withResolvers<ProcessEnd>()

  constructor({ pid }: { pid?: number }) {
    super()
    this.pid = pid
  }

  exit({
    code,
    signal,
  }: ProcessEnd) {
    this.exitCode = code
    this.signalCode = signal
    this.ended.resolve({
      code,
      signal,
    })
    this.emit('exit')
  }
}

export function runnerClient({
  send,
  sessionEnded = () => {},
}: {
  send({ frame }: { frame: ToRunner }): void
  sessionEnded?(): void
}) {
  let left = false
  let stopped: Error | undefined
  const calls = new Map<string, PromiseWithResolvers<unknown>>()
  const processes = new Map<string, RunnerProcess>()
  const sessions = new Map<string, {
    receive({ frame }: { frame: SessionFrame }): void
    lost({ error }: { error: Error }): void
  }>()

  const forget = ({ session }: { session: string }) => {
    sessions.delete(session)
    sessionEnded()
  }

  const call = async <Value>({ frame }: { frame: Call }): Promise<Value> => {
    if (stopped) {
      throw stopped
    }

    const answer = Promise.withResolvers<unknown>()
    calls.set(
      frame.call,
      answer,
    )
    send({ frame })

    return await answer.promise as Value
  }

  const answerQuestion = async ({
    main,
    frame,
  }: {
    main?: MainAnswers
    frame: Extract<FromRunner, { type: 'ask' }>
  }) => {
    const {
      question,
      request,
    } = frame

    try {
      send({
        frame: {
          type: 'answer',
          question,
          text: await main?.ask(request),
        },
      })
    } catch (error) {
      send({
        frame: {
          type: 'answer',
          question,
          error: frameError({ error }),
        },
      })
    }
  }

  // Reads one session of the runner, whether this Othrys opened it or takes it over.
  const follow = ({
    session,
    main,
    signal,
    spawned,
  }: Pick<OpenOptions, 'main' | 'signal' | 'spawned'> & { session: string }) => {
    const events = eventStream()
    let work = IDLE
    let outcome: TurnOutcome | undefined
    let processEnd: Promise<ProcessEnd> | undefined
    let latestProcess: RunnerProcess | undefined
    let running = false
    const inputs = sessionInputs({
      main,
      refused: ({ input }) => events.push({
        event: {
          type: 'input',
          receipt: {
            inputId: input.id,
            phase: 'refused',
            stopped: true,
          },
        },
      }),
    })

    const sendInput = async () => {
      try {
        const input = await inputs.next()
        send({
          frame: {
            type: 'input',
            session,
            input,
          },
        })
      } catch (error) {
        send({
          frame: {
            type: 'input',
            session,
            error: frameError({ error }),
          },
        })
      }
    }

    const received = ({
      event,
      work: current,
    }: Extract<FromRunner, { type: 'event' }>) => {
      work = current ?? work

      if (typeof event === 'object' && event.type === 'turn-ended') {
        outcome = event.outcome
      }

      if (typeof event === 'object' && event.type === 'input') {
        inputs.reported(event)
      }

      events.push({ event })
    }

    const ended = ({ error }: { error?: Error }) => {
      forget({ session })
      inputs.end()
      events.end({ error })
    }

    const receive = ({ frame }: { frame: SessionFrame }) => {
      switch (frame.type) {
        case 'next':
          void sendInput()
          break
        case 'event':
          received(frame)
          break
        case 'ask':
          void answerQuestion({
            main,
            frame,
          })
          break
        case 'spawned': {
          const child = new RunnerProcess({ pid: frame.pid })
          latestProcess = child
          processes.set(
            frame.process,
            child,
          )
          spawned?.({ child })
          break
        }
        case 'process-ending':
          processEnd = processes.get(frame.process)?.ended.promise
          break
        case 'ended':
          ended({ error: frame.error && errorOf({ error: frame.error }) })
      }
    }

    sessions.set(
      session,
      {
        receive,
        lost: ({ error }) => {
          processEnd = latestProcess?.ended.promise
          ended({ error })
        },
      },
    )

    const close = () => {
      signal.removeEventListener(
        'abort',
        close,
      )

      if (left) {
        ended({})

        return
      }

      if (!running) {
        forget({ session })
      }

      send({
        frame: {
          type: 'close',
          session,
        },
      })
    }

    signal.addEventListener(
      'abort',
      close,
      { once: true },
    )

    const hosted = ({
      start,
      ...opened
    }: OpenedSession & { start: 'run' | 'attach' }): HostedSession => ({
      ...opened,
      processEnd: () => processEnd,
      run({ input }) {
        if (running) {
          throw new Error('The session is already running')
        }

        running = true
        inputs.from({ input })
        send({
          frame: {
            type: start,
            session,
          },
        })

        return events.read()
      },
      snapshot: () => ({
        work: {
          ...work,
          unsettledInputs: [
            ...new Set([
              ...work.unsettledInputs,
              ...inputs.ids(),
            ]),
          ],
        },
        outcome,
      }),
      set: ({
        setting,
        value,
      }) => call({
        frame: {
          type: 'set',
          call: randomUUID(),
          session,
          setting,
          value,
        },
      }),
      async interrupt({ cancelQueued }) {
        await inputs.beforeInterrupt({ cancelQueued })
        await call({
          frame: {
            type: 'interrupt',
            call: randomUUID(),
            session,
            cancelQueued,
          },
        })
      },
      commands: () => call({
        frame: {
          type: 'commands',
          call: randomUUID(),
          session,
        },
      }),
      saved: ({ turn }) => send({
        frame: {
          type: 'saved',
          session,
          turn,
        },
      }),
      close,
    })

    // An open that failed leaves nothing to listen for.
    const abandon = () => {
      signal.removeEventListener(
        'abort',
        close,
      )
      forget({ session })
    }

    return {
      receive,
      hosted,
      close,
      abandon,
    }
  }

  const open = async ({
    provider,
    options: {
      main,
      signal,
      spawned,
      ...options
    },
  }: {
    provider: ProviderId
    options: OpenOptions
  }): Promise<HostedSession> => {
    const session = randomUUID()
    const {
      hosted,
      close,
      abandon,
    } = follow({
      session,
      main,
      signal,
      spawned,
    })
    const opening = call<OpenedSession>({
      frame: {
        type: 'open',
        call: randomUUID(),
        session,
        provider,
        options,
        answers: ([
          'context',
          'turnEnd',
        ] as const).filter(kind => main?.answers({ kind })),
      },
    })

    if (signal.aborted) {
      close()
    }

    try {
      return hosted({
        ...await opening,
        start: 'run',
      })
    } catch (error) {
      abandon()
      throw error
    }
  }

  // Takes over a session an earlier Othrys left in the runner.
  const takeOver = ({
    held,
    main,
    signal,
    spawned,
  }: Pick<OpenOptions, 'main' | 'signal' | 'spawned'> & { held: HeldSummary }): HostedSession => {
    const {
      session,
      id,
      path,
      processes: running,
    } = held
    const {
      receive,
      hosted,
      close,
    } = follow({
      session,
      main,
      signal,
      spawned,
    })

    if (signal.aborted) {
      close()
    }

    for (const { process, pid } of running) {
      receive({
        frame: {
          type: 'spawned',
          session,
          process,
          pid,
        },
      })
    }

    return hosted({
      id,
      path,
      start: 'attach',
    })
  }

  const answered = ({
    call,
    value,
    error,
  }: Extract<FromRunner, { type: 'done' }>) => {
    const answer = calls.get(call)
    calls.delete(call)

    if (error) {
      answer?.reject(errorOf({ error }))
    } else {
      answer?.resolve(value)
    }
  }

  const receive = ({ frame }: { frame: FromRunner }): void => {
    if (frame.type === 'done') {
      answered(frame)
    } else if (frame.type === 'process-exited') {
      processes.get(frame.process)?.exit(frame)
      processes.delete(frame.process)
    } else {
      sessions.get(frame.session)?.receive({ frame })
    }
  }

  const lost = () => {
    const error = new Error('The runner stopped')
    stopped = error

    for (const answer of calls.values()) {
      answer.reject(error)
    }

    calls.clear()

    for (const child of processes.values()) {
      if (child.pid !== undefined) {
        try {
          killLeaderOnly({ pid: child.pid })
        } catch (killError) {
          log({
            level: 'warn',
            operation: 'runner.agent.kill',
            name: String(child.pid),
            error: killError,
          })
        }
      }

      child.exit({
        code: null,
        signal: 'SIGKILL',
      })
    }

    processes.clear()

    for (const session of [...sessions.values()]) {
      session.lost({ error })
    }
  }

  return {
    open,
    takeOver,
    closeSession: ({ session }: { session: string }) => send({
      frame: {
        type: 'close',
        session,
      },
    }),
    sessions: () => sessions.size,
    // KEEP: Its agents go on in the runner, so a session closed from now on ends only here.
    leave() {
      left = true
      stopped = new Error('Othrys is stopping')
    },
    receive,
    lost,
  }
}
