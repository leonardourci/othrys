import { randomUUID } from 'node:crypto'
import type { ChildProcess } from 'node:child_process'
import { askedToStop } from '#agents/stop-child.ts'
import type { ProviderId } from '#agents/providers.ts'
import type { HostedInput, HostedSession, Provider } from '#agents/provider.ts'
import { cachedSessionContext, mainAnswers, type SessionRequest } from '#workers/session-seam.ts'
import { errorOf, frameError, type FromRunner, type HeldSummary, type OpenedSession, type ToRunner } from './frames.ts'
import { sessionHistory } from './history.ts'

// KEEP: Longer than a restart of Othrys, and shorter than the minute a harness gives a hook.
const ANSWER_MS = 45_000

type OpenFrame = Extract<ToRunner, { type: 'open' }>
type InputFrame = Extract<ToRunner, { type: 'input' }>
type AnswerFrame = Extract<ToRunner, { type: 'answer' }>

interface HeldSession {
  provider: ProviderId
  openedAt: string
  stop: AbortController
  inputs: ReturnType<typeof requestedInputs>
  history: ReturnType<typeof sessionHistory>
  attached: boolean
  runs?: true
  session?: HostedSession
  ended?: FromRunner
}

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

      waiting = undefined
    },
    requestAgain() {
      if (waiting) {
        request()
      }
    },
    async* [Symbol.asyncIterator](): AsyncGenerator<HostedInput> {
      for (;;) {
        const next = Promise.withResolvers<HostedInput | undefined>()
        waiting = next
        request()
        const input = await next.promise

        if (!input) {
          return
        }

        yield input
      }
    },
  }
}

export function runnerSessions({
  providers,
  send,
}: {
  providers: Record<ProviderId, Pick<Provider, 'open'>>
  send({ frame }: { frame: FromRunner }): void
}) {
  const held = new Map<string, HeldSession>()
  const processes = new Map<string, {
    session: string
    pid?: number
    ended: Promise<void>
  }>()
  const questions = new Map<string, {
    session: string
    request: SessionRequest
    answer: PromiseWithResolvers<string | undefined>
  }>()

  const tell = ({ frame }: { frame: Extract<FromRunner, { session: string }> }) => {
    if (held.get(frame.session)?.attached) {
      send({ frame })
    }
  }

  const ask = async ({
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
      {
        session,
        request,
        answer,
      },
    )
    tell({
      frame: {
        type: 'ask',
        question,
        session,
        request,
      },
    })
    const timer = setTimeout(
      () => answered({
        type: 'answer',
        question,
      }),
      ANSWER_MS,
    )

    try {
      return await answer.promise
    } finally {
      clearTimeout(timer)
    }
  }

  const answered = ({
    question,
    text,
    error,
  }: AnswerFrame) => {
    const answer = questions.get(question)?.answer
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
      {
        session,
        pid: child.pid,
        ended: new Promise(resolve => child.once(
          'exit',
          () => {
            processes.delete(id)
            resolve()
          },
        )),
      },
    )

    const ending = () => {
      if (!askedToStop({ child })) {
        tell({
          frame: {
            type: 'process-ending',
            session,
            process: id,
          },
        })
      }
    }

    tell({
      frame: {
        type: 'spawned',
        session,
        process: id,
        pid: child.pid,
      },
    })
    // KEEP: Codex closes its output before its process ends.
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
      provider,
      openedAt: new Date().toISOString(),
      history: sessionHistory(),
      attached: true,
      stop: new AbortController(),
      inputs: requestedInputs({
        request: () => tell({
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
          context: answers.includes('context') ? cachedSessionContext({
            available: () => entry.attached,
            context: async ({
              compacted,
              snapshot,
            }) => await ask({
              session,
              request: {
                kind: 'context',
                compacted,
                snapshot,
              },
            }) ?? '',
          }) : undefined,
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
      id,
      session: entry.session,
      entry,
    }
  }

  const run = async ({
    id,
    session,
    entry,
  }: {
    id: string
    session: HostedSession
    entry: HeldSession
  }) => {
    let error: unknown

    const report = ({ frame }: { frame: FromRunner }) => {
      if (entry.attached) {
        send({ frame })
      }
    }

    entry.runs = true

    try {
      for await (const event of session.run({ input: entry.inputs })) {
        const streamedText = typeof event === 'object' && event.type === 'text'
        entry.history.add({ event })
        report({
          frame: {
            type: 'event',
            session: id,
            event,
            work: streamedText ? undefined : session.snapshot().work,
          },
        })
      }
    } catch (failure) {
      error = failure
    }

    const ended: FromRunner = {
      type: 'ended',
      session: id,
      error: error === undefined ? undefined : frameError({ error }),
    }
    entry.ended = ended
    report({ frame: ended })
  }

  const give = ({ frame }: { frame: InputFrame }) => {
    const entry = held.get(frame.session)

    if (entry && frame.input) {
      entry.history.add({
        event: {
          type: 'given',
          input: frame.input.id,
          note: frame.input.note,
        },
      })
    }

    entry?.inputs.receive(frame)
  }

  const attach = ({ found }: { found: ReturnType<typeof opened> }) => {
    const {
      id,
      entry,
    } = found
    const { work } = found.session.snapshot()
    entry.attached = true

    for (const event of [
      ...entry.history.unsaved(),
      { type: 'caught-up' as const },
    ]) {
      send({
        frame: {
          type: 'event',
          session: id,
          event,
          work,
        },
      })
    }

    if (entry.ended) {
      send({ frame: entry.ended })
    } else if (entry.runs) {
      entry.inputs.requestAgain()
    } else {
      void run(found)
    }

    for (const [
      question,
      asked,
    ] of questions) {
      if (asked.session === id) {
        send({
          frame: {
            type: 'ask',
            question,
            session: id,
            request: asked.request,
          },
        })
      }
    }
  }

  const close = ({ session }: { session: string }) => {
    const entry = held.get(session)
    held.delete(session)
    entry?.session?.close()
    entry?.stop.abort()
    entry?.inputs.receive({})
  }

  // KEEP: One session that is gone must not take the others down with an error nobody catches.
  const withSession = ({
    session,
    work,
  }: {
    session: string
    work({ found }: { found: ReturnType<typeof opened> }): void
  }) => {
    try {
      work({ found: opened({ session }) })
    } catch (error) {
      send({
        frame: {
          type: 'ended',
          session,
          error: frameError({ error }),
        },
      })
    }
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
        withSession({
          ...frame,
          work: ({ found }) => void run(found),
        })
        break
      case 'input':
        give({ frame })
        break
      case 'attach':
        withSession({
          ...frame,
          work: attach,
        })
        break
      case 'saved':
        held.get(frame.session)?.history.saved(frame)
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
    detach() {
      for (const [
        session,
        entry,
      ] of held) {
        entry.attached = false

        // KEEP: Nobody will claim a session that has no name yet, and one whose agent is gone has nothing to go on with: an older Othrys may have ended the agent and its turn.
        if (!entry.session || entry.ended) {
          close({ session })
        }
      }
    },
    summaries: (): HeldSummary[] => [...held].flatMap(([
      session,
      entry,
    ]) => entry.session ? [
      {
        session,
        provider: entry.provider,
        openedAt: entry.openedAt,
        id: entry.session.id,
        path: entry.session.path,
        given: entry.history.given(),
        processes: [...processes].flatMap(([
          process,
          running,
        ]) => running.session === session ? [
          {
            process,
            pid: running.pid,
          },
        ] : []),
      },
    ] : []),
    // KEEP: Othrys must see only the closed link, which tells it that the runner cut these turns.
    async closeAll() {
      for (const [
        session,
        entry,
      ] of held) {
        entry.attached = false
        close({ session })
      }

      await Promise.all([...processes.values()].map(({ ended }) => ended))
    },
  }
}
