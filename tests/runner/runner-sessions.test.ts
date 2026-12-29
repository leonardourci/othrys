// Runs for: apps/server/runner, apps/server/agents, apps/server/memory
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { expect, onTestFinished, test } from 'vitest'
import { agentSession, type AgentDriver, type AgentEnd } from '#agents/agent-session.ts'
import { claudeProvider } from '#agents/claude.ts'
import { codexProvider } from '#agents/codex.ts'
import { piProvider } from '#agents/pi.ts'
import type { HostedEvent, HostedInput, Provider } from '#agents/provider.ts'
import { localRunner } from '#runner/local.ts'
import { cachedSessionContext, mainAnswers } from '#workers/session-seam.ts'
import { useFakeClock } from '../setup/clock.ts'
import { fakeClaude, fakeCodex } from '../setup/agents.ts'
import { fakePi } from '../setup/fake-pi.ts'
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

async function openSession({
  send,
  main,
}: {
  send: AgentDriver['send']
  main?: ReturnType<typeof mainAnswers>
}) {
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
      main,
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
  'Stop refuses a message at once whose context is still being read, and the agent never gets it',
  async () => {
    const heard: string[] = []
    const memory = Promise.withResolvers<string>()
    const reading = Promise.withResolvers<void>()
    const next = Promise.withResolvers<void>()
    const session = await openSession({
      send: async ({
        accepted,
        input,
      }) => {
        heard.push(input.id)
        accepted()

        return { status: 'completed' }
      },
      main: mainAnswers({
        context: () => {
          reading.resolve()

          return memory.promise
        },
      }),
    })
    const refused: string[] = []

    const input = async function* () {
      yield message({
        id: 'stopped',
        text: 'Do not run this',
      })
      await next.promise
      yield message({
        id: 'after',
        text: 'Go on',
      })
    }

    const read = async () => {
      for await (const event of session.run({ input: input() })) {
        if (typeof event === 'object' && event.type === 'input' && event.receipt.stopped) {
          refused.push(event.receipt.inputId)
        }
      }
    }

    void read()
    await reading.promise
    await session.interrupt({ cancelQueued: true })
    await until({
      what: 'the message to be refused before its context is there',
      check: () => refused.includes('stopped'),
    })
    memory.resolve('Saved memory')
    next.resolve()
    await until({
      what: 'the next message to reach the agent',
      check: () => heard.includes('after'),
    })
    expect(heard).toEqual(['after'])
    expect(refused).toEqual(['stopped'])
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

test.each([
  {
    harness: 'claude-code' as const,
    delivery: 'start',
    steering: false,
  },
  {
    harness: 'pi' as const,
    delivery: 'start',
    steering: false,
  },
  {
    harness: 'pi' as const,
    delivery: 'steer',
    steering: true,
  },
])(
  'Stop prevents a $harness $delivery that is waiting for its memory snapshot',
  async ({
    harness,
    steering,
  }) => {
    const claude = fakeClaude()
    const pi = fakePi()
    const folder = join(
      process.env.TMPDIR!,
      `${harness}-${steering}-context-stop`,
    )
    mkdirSync(folder)
    const supplied = Promise.withResolvers<string>()
    const secondInput = Promise.withResolvers<void>()
    const inputEnded = Promise.withResolvers<void>()
    let waiting = false
    let snapshots = 0
    const session = await localRunner({
      providers: {
        agent: {
          open: async () => {
            throw new Error('Unexpected provider')
          },
        },
        'claude-code': claudeProvider({ query: claude.query }),
        codex: codexProvider({}),
        pi: piProvider({ spawnPi: pi.spawnPi }),
      },
      deliver: setImmediate,
    }).open({
      provider: harness,
      options: {
        cwd: folder,
        settings: { model: harness === 'pi' ? 'fake/quick' : 'haiku' },
        env: {
          ...process.env,
          CLAUDE_CONFIG_DIR: folder,
          PI_CODING_AGENT_DIR: folder,
        },
        signal: new AbortController().signal,
        main: mainAnswers({
          context: async ({ snapshot }) => {
            if (snapshot) {
              snapshots++

              if (snapshots === (steering ? 3 : 2)) {
                waiting = true

                return await supplied.promise
              }
            }

            return 'The current saved context.'
          },
        }),
      },
    })

    const input = async function* () {
      yield message({
        id: 'first',
        text: steering ? '[hold] Keep the first turn open' : 'This input must stop',
      })

      if (steering) {
        await secondInput.promise
        yield message({
          id: 'second',
          text: 'This steering input must stop',
        })
      }

      await inputEnded.promise
    }

    const events: HostedEvent[] = []
    const reading = (async () => {
      for await (const event of session.run({ input: input() })) {
        events.push(event)
      }
    })()

    try {
      if (steering) {
        await until({
          what: 'the first Pi turn to accept its input',
          check: () => pi.sessions[0]?.received.length === 1,
        })
        secondInput.resolve()
      }

      await until({
        what: 'the native input waits for its snapshot',
        check: () => waiting,
      })
      const stopping = session.interrupt({ cancelQueued: true })
      const native = harness === 'pi' ? pi.sessions[0] : claude.sessions[0]
      await until({
        what: 'Stop reaches the native driver while its snapshot is pending',
        check: () => (native?.interrupts ?? 0) > 0,
      })
      supplied.resolve('The saved context returned after Stop.')
      await stopping
      await until({
        what: 'the stopped input receives a refusal',
        check: () => events.some(event => typeof event === 'object' && event.type === 'input'
          && event.receipt.inputId === (steering ? 'second' : 'first') && event.receipt.stopped
          && event.receipt.context === 'The current saved context.'),
      })
      expect(native?.received).toHaveLength(steering ? 1 : 0)
    } finally {
      supplied.resolve('Finished')
      secondInput.resolve()
      inputEnded.resolve()
      session.close()
      await reading
    }
  },
)

test(
  'Pi carries a steering input waiting for its snapshot into the next turn when the interrupt keeps queued inputs',
  async () => {
    const pi = fakePi()
    const folder = join(
      process.env.TMPDIR!,
      'pi-carried-steer',
    )
    mkdirSync(folder)
    const supplied = Promise.withResolvers<string>()
    const secondInput = Promise.withResolvers<void>()
    const inputEnded = Promise.withResolvers<void>()
    let waiting = false
    let snapshots = 0
    let delta = ''
    const session = await localRunner({
      providers: {
        agent: {
          open: async () => {
            throw new Error('Unexpected provider')
          },
        },
        'claude-code': claudeProvider({}),
        codex: codexProvider({}),
        pi: piProvider({ spawnPi: pi.spawnPi }),
      },
      deliver: setImmediate,
    }).open({
      provider: 'pi',
      options: {
        cwd: folder,
        settings: { model: 'fake/quick' },
        env: {
          ...process.env,
          PI_CODING_AGENT_DIR: folder,
        },
        signal: new AbortController().signal,
        main: mainAnswers({
          context: async ({ snapshot }) => {
            if (snapshot && ++snapshots === 3) {
              waiting = true

              return await supplied.promise
            }

            if (snapshot) {
              return 'The current saved context.'
            }

            const text = delta
            delta = ''

            return text
          },
        }),
      },
    })

    const input = async function* () {
      yield message({
        id: 'first',
        text: '[hold] Keep the first turn open',
      })
      await secondInput.promise
      yield message({
        id: 'second',
        text: 'This steering input must carry',
      })
      await inputEnded.promise
    }

    const events: HostedEvent[] = []
    const reading = (async () => {
      for await (const event of session.run({ input: input() })) {
        events.push(event)
      }
    })()
    const receipts = ({ phase }: { phase: string }) => events.filter(event => typeof event === 'object'
      && event.type === 'input' && event.receipt.inputId === 'second' && event.receipt.phase === phase)

    try {
      await until({
        what: 'the first Pi turn to accept its input',
        check: () => pi.sessions[0]?.received.length === 1,
      })
      delta = 'Changed memory line.'
      secondInput.resolve()
      await until({
        what: 'the steering input waits for its snapshot',
        check: () => waiting,
      })
      const stopping = session.interrupt({ cancelQueued: false })
      await until({
        what: 'the interrupt reaches Pi while the snapshot is pending',
        check: () => (pi.sessions[0]?.interrupts ?? 0) > 0,
      })
      supplied.resolve('The saved context returned after the interrupt.')
      await stopping
      await until({
        what: 'the carried input starts the next turn',
        check: () => pi.sessions[0]?.received.length === 2,
      })
      expect(pi.sessions[0].received[1]).toContain('This steering input must carry')
      expect(pi.sessions[0].received[1]).toContain('Changed memory line.')
      await until({
        what: 'the carried input is confirmed once',
        check: () => receipts({ phase: 'confirmed' }).length === 1,
      })
      expect(receipts({ phase: 'taken' })).toHaveLength(1)
      expect(receipts({ phase: 'refused' })).toHaveLength(0)
    } finally {
      supplied.resolve('Finished')
      secondInput.resolve()
      inputEnded.resolve()
      session.close()
      await reading
    }
  },
)

test(
  'Claude returns the memory lines of an input its native queue cancelled',
  async () => {
    const claude = fakeClaude()
    const folder = join(
      process.env.TMPDIR!,
      'claude-queued-context',
    )
    mkdirSync(folder)
    const hold = claude.plan({
      text: 'Keep the first turn open',
      hold: true,
    })
    const inputEnded = Promise.withResolvers<void>()
    const session = await localRunner({
      providers: {
        agent: {
          open: async () => {
            throw new Error('Unexpected provider')
          },
        },
        'claude-code': claudeProvider({ query: claude.query }),
        codex: codexProvider({}),
        pi: piProvider({}),
      },
      deliver: setImmediate,
    }).open({
      provider: 'claude-code',
      options: {
        cwd: folder,
        settings: { model: 'haiku' },
        env: {
          ...process.env,
          CLAUDE_CONFIG_DIR: folder,
        },
        signal: new AbortController().signal,
      },
    })

    const input = async function* () {
      yield message({
        id: 'first',
        text: 'Keep the first turn open',
      })
      yield {
        ...message({
          id: 'second',
          text: 'This queued input will be cancelled',
        }),
        context: 'Changed memory line.',
      }
      await inputEnded.promise
    }

    const events: HostedEvent[] = []
    const reading = (async () => {
      for await (const event of session.run({ input: input() })) {
        events.push(event)
      }
    })()

    try {
      await until({
        what: 'the second input waits in the native queue behind the held turn',
        check: () => claude.sessions[0]?.received.length === 1 && events.some(event => typeof event === 'object'
          && event.type === 'input' && event.receipt.inputId === 'second' && event.receipt.phase === 'taken'),
      })
      await session.interrupt({ cancelQueued: true })
      await until({
        what: 'the cancelled input is refused with its memory lines',
        check: () => events.some(event => typeof event === 'object' && event.type === 'input'
          && event.receipt.inputId === 'second' && event.receipt.phase === 'refused' && event.receipt.stopped
          && event.receipt.context === 'Changed memory line.'),
      })
      expect(claude.sessions[0].received).toHaveLength(1)
    } finally {
      hold.release()
      inputEnded.resolve()
      session.close()
      await reading
    }
  },
)

test(
  'Codex retries full memory on its next input when post-compaction context could not be obtained',
  async () => {
    const codex = fakeCodex()
    const folder = join(
      process.env.TMPDIR!,
      'codex-context-retry',
    )
    mkdirSync(folder)
    const following = Promise.withResolvers<void>()
    const inputEnded = Promise.withResolvers<void>()
    const before = '<othrys-memory task="retry" id="before">Old badge.</othrys-memory>'
    const restored = '<othrys-memory task="retry" id="after">New badge is copper-elm-92.</othrys-memory>'
    let failed = false
    codex.plan({
      text: 'Compact during this turn',
      compactTo: 100,
    })
    const session = await codexProvider({ spawnCodex: codex.spawnCodex }).open({
      cwd: folder,
      env: {
        ...process.env,
        CODEX_HOME: folder,
      },
      settings: {},
      signal: new AbortController().signal,
      main: mainAnswers({
        context: async ({
          compacted,
          snapshot,
        }) => {
          if (compacted && !failed) {
            failed = true
            throw new Error('Synthetic context request failed')
          }

          if (compacted || snapshot) {
            return failed ? restored : before
          }

          return 'Memory has no changes.'
        },
      }),
    })

    const input = async function* () {
      yield {
        ...message({
          id: 'compact',
          text: 'Compact during this turn',
        }),
        context: before,
      }
      await following.promise
      yield {
        ...message({
          id: 'next',
          text: 'Continue after the refresh failed',
        }),
        context: 'Memory has no changes.',
      }
      await inputEnded.promise
    }

    const events: HostedEvent[] = []
    const reading = (async () => {
      for await (const event of session.run({ input: input() })) {
        events.push(event)
      }
    })()

    try {
      await until({
        what: 'the native turn finishes despite a failed context callback',
        check: () => failed && events.some(event => typeof event === 'object' && event.type === 'turn-ended'),
      })
      following.resolve()
      const heard = await until({
        what: 'Codex receives full memory after the failed refresh',
        check: () => codex.sessions[0]?.received.find(text => text.includes('Continue after the refresh failed')),
      })
      expect(heard).toContain('New badge is copper-elm-92.')
    } finally {
      following.resolve()
      inputEnded.resolve()
      session.close()
      await reading
    }
  },
)

test(
  'runner memory caching keeps full snapshots separate from ordinary reminder deltas and survives a detached request',
  async () => {
    const clock = useFakeClock()
    let available = true
    let reply: string | Promise<string> = 'Full memory A'
    const requested: (boolean | undefined)[] = []
    const context = cachedSessionContext({
      available: () => available,
      context: async ({ snapshot }) => {
        requested.push(snapshot)

        return reply
      },
    })
    expect(await context({ snapshot: true })).toBe('Full memory A')
    reply = 'Changed line B'
    expect(await context({})).toBe('')
    expect(requested).toEqual([true])
    available = false
    expect(await context({ compacted: true })).toBe('Full memory A')
    expect(await context({})).toBe('')
    available = true
    reply = ''
    expect(await context({ snapshot: true })).toBe('Full memory A')
    const delayed = Promise.withResolvers<string>()
    reply = delayed.promise
    const pending = context({ snapshot: true })
    available = false
    clock.advance({ ms: 20 })
    expect(await pending).toBe('Full memory A')
    delayed.resolve('Undelivered line C')
    await delayed.promise
    expect(await context({ compacted: true })).toBe('Full memory A')
  },
)
