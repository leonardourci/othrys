// Runs for: apps/server/runner, apps/server/agents
import { expect, onTestFinished, test } from 'vitest'
import { agentSession, type AgentDriver, type AgentEnd } from '#agents/agent-session.ts'
import { claudeProvider } from '#agents/claude.ts'
import { codexProvider } from '#agents/codex.ts'
import { piProvider } from '#agents/pi.ts'
import type { HostedEvent, HostedInput, Provider } from '#agents/provider.ts'
import { localRunner } from '#runner/local.ts'
import { until } from '../setup/until.ts'

const message = ({
  id,
  text,
}: {
  id: string
  text: string
}): HostedInput => ({
  id,
  text,
  images: [],
})

async function openSession({ send }: { send: AgentDriver['send'] }) {
  const stops = new Set<({ end }: { end: AgentEnd }) => void>()
  const provider: Provider = {
    models: async () => [],
    defaults: async ({ models }) => models,
    open: async () => agentSession({
      driver: {
        id: 'in-the-runner',
        send: async ({
          accepted,
          emit,
          ...rest
        }) => await Promise.race([
          send({
            accepted,
            emit,
            ...rest,
          }),
          new Promise<AgentEnd>(resolve => {
            stops.add(({ end }) => resolve(end))
          }),
        ]),
        set: async () => {},
        interrupt: async () => {
          for (const stop of stops) {
            stop({ end: { status: 'interrupted' } })
          }
        },
        close: () => {},
      },
    }),
  }
  const session = await localRunner({
    providers: {
      agent: provider,
      'claude-code': claudeProvider({}),
      codex: codexProvider({}),
      pi: piProvider(),
    },
    deliver: setImmediate,
  }).open({
    provider: 'agent',
    options: {
      cwd: process.env.TMPDIR!,
      settings: {},
      env: {},
      signal: new AbortController().signal,
    },
  })
  onTestFinished(() => session.close())

  return session
}

test(
  'a Stop right behind a message stops that message instead of overtaking it',
  async () => {
    const session = await openSession({
      send: async ({ accepted }) => {
        accepted()

        return await new Promise<AgentEnd>(() => {})
      },
    })
    const stopping = Promise.withResolvers<void>()

    const input = async function* () {
      const stop = () => void session.interrupt({ cancelQueued: true }).then(stopping.resolve)
      queueMicrotask(() => queueMicrotask(stop))
      yield message({
        id: 'stopped',
        text: 'Do not run this',
      })
      await new Promise(() => {})
    }

    const endings: string[] = []

    const read = async () => {
      for await (const event of session.run({ input: input() })) {
        if (typeof event === 'object' && event.type === 'input' && event.receipt.stopped) {
          endings.push(event.receipt.inputId)
        } else if (typeof event === 'object' && event.type === 'turn-ended') {
          endings.push(event.outcome.status)
        }
      }
    }

    void read()
    await stopping.promise
    expect(await until({
      what: 'the message to stop',
      check: () => endings[0],
    })).toMatch(/^(stopped|interrupted)$/)
  },
)

test(
  'a reply that streams while Othrys is busy arrives whole',
  async () => {
    const words = Array.from(
      { length: 3000 },
      (
        _,
        index,
      ) => `word${index} `,
    )
    const session = await openSession({
      send: async ({
        accepted,
        emit,
      }) => {
        accepted()

        for (const text of words) {
          emit({
            event: {
              type: 'text',
              id: 'reply',
              text,
              append: true,
            },
          })
          await Promise.resolve()
        }

        return { status: 'completed' }
      },
    })

    const once = async function* () {
      yield message({
        id: 'long',
        text: 'Write a lot',
      })
      await new Promise(() => {})
    }

    const events: HostedEvent[] = []

    for await (const event of session.run({ input: once() })) {
      await until({
        what: 'the turn to end',
        check: () => session.snapshot().outcome,
      })
      events.push(event)

      if (typeof event === 'object' && event.type === 'turn-ended') {
        break
      }
    }

    const streamed = events.flatMap(event => typeof event === 'object' && event.type === 'text' ? [event.text] : [])
    expect(streamed.join('')).toBe(words.join(''))
  },
)
