import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { compactCommand } from '#agents/compact-command.ts'
import type { AgentProcess, HostedEvent, HostedInput, HostedSession, InputReceipt, NativeWork, ProcessEnd, Provider, TurnOutcome } from '#agents/provider.ts'
import type { ProviderId } from '#agents/providers.ts'
import { killProcess } from '#agents/stop-child.ts'
import type { MainAnswers } from '#workers/session-seam.ts'
import { errorOf, frameError, type FromRunner, type HeldSummary, type OpenedSession, type ToRunner } from './frames.ts'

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

// Keeps every event until its one reader takes it; text that streams while the reader is busy joins into one event.
function eventStream() {
  const waiting: HostedEvent[] = []
  let wake = () => {}
  let ended = false
  let failure: Error | undefined

  const joins = ({
    last,
    event,
  }: {
    last?: HostedEvent
    event: HostedEvent
  }) => typeof last === 'object' && last.type === 'text' && typeof event === 'object'
    && event.type === 'text' && event.append && event.id === last.id
    ? {
      ...last,
      text: last.text + event.text,
    } : undefined

  return {
    push({ event }: { event: HostedEvent }) {
      if (ended) {
        return
      }

      const joined = joins({
        last: waiting.at(-1),
        event,
      })

      if (joined) {
        waiting.pop()
      }

      waiting.push(joined ?? event)
      wake()
    },
    end({ error }: { error?: Error } = {}) {
      ended = true
      failure ??= error
      wake()
    },
    async* read(): AsyncGenerator<HostedEvent> {
      try {
        for (;;) {
          const event = waiting.shift()

          if (event !== undefined) {
            yield event
          } else if (ended) {
            break
          } else {
            await new Promise<void>(resolve => {
              wake = resolve
            })
          }
        }
      } finally {
        ended = true
        waiting.length = 0
      }

      if (failure) {
        throw failure
      }
    },
  }
}

function sessionInputs({
  main,
  refused,
}: {
  main?: MainAnswers
  refused({ input }: { input: HostedInput }): void
}) {
  let source: AsyncIterator<HostedInput> | undefined
  let stops = 0
  // A context rendered for an input the agent never got already counts as sent, so the next input carries it.
  let unsentContext: string | undefined
  // Inputs on their way to the agent, until the runner reports that it queued them.
  const onTheWay = new Map<string, PromiseWithResolvers<void> | undefined>()

  const keepContext = ({ context }: { context?: string }) => {
    unsentContext = [
      unsentContext,
      context,
    ].filter(Boolean).join('\n\n') || undefined
  }

  // What the agent hears before this input; a compaction takes its command alone.
  const takeContext = () => {
    const context = unsentContext
    unsentContext = undefined

    return context
  }

  return {
    from({ input }: { input: AsyncIterable<HostedInput> }) {
      source = input[Symbol.asyncIterator]()
    },
    async next(): Promise<HostedInput | undefined> {
      for (;;) {
        const taken = await source!.next()

        if (taken.done) {
          return undefined
        }

        const input = taken.value
        const takesContext = main?.answers({ kind: 'context' }) && !compactCommand({ text: input.text })
        const contextSource = takesContext ? main : undefined
        const stopsBefore = stops
        onTheWay.set(
          input.id,
          undefined,
        )

        if (contextSource) {
          keepContext({ context: await contextSource.ask({ kind: 'context' }) })
        }

        if (stopsBefore === stops) {
          onTheWay.set(
            input.id,
            Promise.withResolvers(),
          )

          return contextSource ? {
            ...input,
            context: takeContext(),
          } : input
        }

        onTheWay.delete(input.id)
        refused({ input })
      }
    },
    reported({ receipt }: { receipt: InputReceipt }) {
      onTheWay.get(receipt.inputId)?.resolve()
      onTheWay.delete(receipt.inputId)
      keepContext({ context: receipt.context })
    },
    ids: () => [...onTheWay.keys()],
    // An interrupt that overtook a sent input would miss it, so it waits until the runner queued every one.
    async beforeInterrupt({ cancelQueued }: { cancelQueued: boolean }) {
      if (cancelQueued) {
        stops += 1
      }

      await Promise.all([...onTheWay.values()].map(sent => sent?.promise))
    },
    end() {
      for (const sent of onTheWay.values()) {
        sent?.resolve()
      }

      onTheWay.clear()
    },
  }
}

// Othrys's side of the link: each session it opens lives in the runner and reads here like one of its own.
export function runnerClient({ send }: { send({ frame }: { frame: ToRunner }): void }) {
  const calls = new Map<string, PromiseWithResolvers<unknown>>()
  const processes = new Map<string, RunnerProcess>()
  const sessions = new Map<string, {
    receive({ frame }: { frame: SessionFrame }): void
    lost({ error }: { error: Error }): void
  }>()

  const call = async <Value>({ frame }: { frame: Call }): Promise<Value> => {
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
      sessions.delete(session)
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

      // A session that runs reports its own end; one that never ran has nothing more to say.
      if (!running) {
        sessions.delete(session)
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

    if (signal.aborted) {
      close()
    }

    const hosted = ({
      start,
      ...opened
    }: OpenedSession & { start: Extract<ToRunner, { type: 'run' | 'attach' }>['type'] }): HostedSession => ({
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
          unsettledInputs: [...new Set([
            ...work.unsettledInputs,
            ...inputs.ids(),
          ])],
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

    return {
      receive,
      hosted,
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
    const { hosted } = follow({
      session,
      main,
      signal,
      spawned,
    })
    const opened = await call<OpenedSession>({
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

    return hosted({
      ...opened,
      start: 'run',
    })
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
    } = follow({
      session,
      main,
      signal,
      spawned,
    })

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

  // Without the runner nobody reads its agents any more, so each stops and its session ends.
  const lost = () => {
    const error = new Error('The runner stopped')

    for (const answer of calls.values()) {
      answer.reject(error)
    }

    calls.clear()

    for (const child of processes.values()) {
      if (child.pid !== undefined) {
        killProcess({ pid: child.pid })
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
    receive,
    lost,
  }
}
