import { randomUUID } from 'node:crypto'
import type { ChildProcess } from 'node:child_process'
import { askedToStop } from '#agents/stop-child.ts'
import type { ProviderId } from '#agents/providers.ts'
import type { HostedInput, HostedSession, Provider } from '#agents/provider.ts'
import { mainAnswers, type SessionRequest } from '#workers/session-seam.ts'
import { errorOf, frameError, type FromRunner, type OpenedSession, type ToRunner } from './frames.ts'

type OpenFrame = Extract<ToRunner, { type: 'open' }>
type InputFrame = Extract<ToRunner, { type: 'input' }>
type AnswerFrame = Extract<ToRunner, { type: 'answer' }>

interface HeldSession {
  stop: AbortController
  inputs: ReturnType<typeof requestedInputs>
  session?: HostedSession
}

// Asks for one input at a time, so Othrys keeps every input the agent cannot take yet.
function requestedInputs({ request }: { request(): void }) {
  let waiting: PromiseWithResolvers<HostedInput | undefined> | undefined

  return {
    receive({
      input,
      error,
    }: Pick<InputFrame, 'input' | 'error'>) {
      if (error) {
        waiting?.reject(errorOf({ error }))
      } else {
        waiting?.resolve(input)
      }
    },
    async* [Symbol.asyncIterator](): AsyncGenerator<HostedInput> {
      for (;;) {
        waiting = Promise.withResolvers()
        request()
        const input = await waiting.promise

        if (!input) {
          return
        }

        yield input
      }
    },
  }
}

// The runner's side of the link: it holds the agents' sessions and knows nothing of tasks or Titans.
export function runnerSessions({
  providers,
  send,
}: {
  providers: Record<ProviderId, Pick<Provider, 'open'>>
  send({ frame }: { frame: FromRunner }): void
}) {
  const held = new Map<string, HeldSession>()
  const processes = new Map<string, Promise<void>>()
  const questions = new Map<string, PromiseWithResolvers<string | undefined>>()

  const ask = ({
    session,
    request,
  }: {
    session: string
    request: SessionRequest
  }) => {
    const question = randomUUID()
    const answer = Promise.withResolvers<string | undefined>()
    questions.set(
      question,
      answer,
    )
    send({
      frame: {
        type: 'ask',
        question,
        session,
        request,
      },
    })

    return answer.promise
  }

  const answered = ({
    question,
    text,
    error,
  }: AnswerFrame) => {
    const answer = questions.get(question)
    questions.delete(question)

    if (error) {
      answer?.reject(errorOf({ error }))
    } else {
      answer?.resolve(text)
    }
  }

  const follow = ({
    session,
    child,
  }: {
    session: string
    child: ChildProcess
  }) => {
    const id = randomUUID()
    processes.set(
      id,
      new Promise(resolve => child.once(
        'exit',
        () => {
          processes.delete(id)
          resolve()
        },
      )),
    )

    const ending = () => {
      if (!askedToStop({ child })) {
        send({
          frame: {
            type: 'process-ending',
            session,
            process: id,
          },
        })
      }
    }

    send({
      frame: {
        type: 'spawned',
        session,
        process: id,
        pid: child.pid,
      },
    })
    // Codex closes its output before its process ends.
    child.stdout?.once(
      'end',
      ending,
    )
    child.once(
      'exit',
      (
        code,
        signal,
      ) => {
        ending()
        send({
          frame: {
            type: 'process-exited',
            process: id,
            code,
            signal,
          },
        })
      },
    )
  }

  const open = async ({
    session,
    provider,
    options,
    answers,
  }: OpenFrame): Promise<OpenedSession> => {
    const entry: HeldSession = {
      stop: new AbortController(),
      inputs: requestedInputs({
        request: () => send({
          frame: {
            type: 'next',
            session,
          },
        }),
      }),
    }
    held.set(
      session,
      entry,
    )

    try {
      const opened = await providers[provider].open({
        ...options,
        signal: entry.stop.signal,
        main: mainAnswers({
          context: answers.includes('context') ? async ({ compacted }) => await ask({
            session,
            request: {
              kind: 'context',
              compacted,
            },
          }) ?? '' : undefined,
          turnEnd: answers.includes('turnEnd') ? () => ask({
            session,
            request: { kind: 'turnEnd' },
          }) : undefined,
        }),
        spawned: ({ child }) => follow({
          session,
          child,
        }),
      })
      const closedMeanwhile = held.get(session) !== entry

      if (closedMeanwhile) {
        opened.close()
        throw new Error('The session was closed while it opened')
      }

      entry.session = opened

      return {
        id: opened.id,
        path: opened.path,
      }
    } catch (error) {
      held.delete(session)
      throw error
    }
  }

  const opened = ({ session: id }: { session: string }) => {
    const entry = held.get(id)

    if (!entry?.session) {
      throw new Error('The session is closed')
    }

    return {
      session: entry.session,
      inputs: entry.inputs,
    }
  }

  const run = async ({ session: id }: { session: string }) => {
    try {
      const {
        session,
        inputs,
      } = opened({ session: id })

      for await (const event of session.run({ input: inputs })) {
        const streamedText = typeof event === 'object' && event.type === 'text'
        send({
          frame: {
            type: 'event',
            session: id,
            event,
            work: streamedText ? undefined : session.snapshot().work,
          },
        })
      }

      send({
        frame: {
          type: 'ended',
          session: id,
        },
      })
    } catch (error) {
      send({
        frame: {
          type: 'ended',
          session: id,
          error: frameError({ error }),
        },
      })
    }
  }

  const close = ({ session }: { session: string }) => {
    const entry = held.get(session)
    held.delete(session)
    entry?.session?.close()
    entry?.stop.abort()
    entry?.inputs.receive({})
  }

  const answerCall = async ({
    call,
    work,
  }: {
    call: string
    work(): unknown
  }) => {
    try {
      send({
        frame: {
          type: 'done',
          call,
          value: await work(),
        },
      })
    } catch (error) {
      send({
        frame: {
          type: 'done',
          call,
          error: frameError({ error }),
        },
      })
    }
  }

  const receive = ({ frame }: { frame: ToRunner }): void => {
    switch (frame.type) {
      case 'open':
        void answerCall({
          call: frame.call,
          work: () => open(frame),
        })
        break
      case 'run':
        void run(frame)
        break
      case 'input':
        held.get(frame.session)?.inputs.receive(frame)
        break
      case 'interrupt':
        void answerCall({
          call: frame.call,
          work: () => opened(frame).session.interrupt({ cancelQueued: frame.cancelQueued }),
        })
        break
      case 'set':
        void answerCall({
          call: frame.call,
          work: () => opened(frame).session.set({
            setting: frame.setting,
            value: frame.value,
          }),
        })
        break
      case 'commands':
        void answerCall({
          call: frame.call,
          work: () => opened(frame).session.commands?.() ?? [],
        })
        break
      case 'answer':
        answered(frame)
        break
      case 'close':
        close(frame)
    }
  }

  return {
    receive,
    // Resolves once every agent's process is gone.
    async closeAll() {
      for (const session of held.keys()) {
        close({ session })
      }

      await Promise.all(processes.values())
    },
  }
}
