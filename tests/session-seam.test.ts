import { expect, test, vi } from 'vitest'
import { inbox } from '#titan/update-queue.ts'
import type { HostedEvent } from '#workers/provider.ts'
import { mainAnswers, sessionCommand, withCursors } from '#workers/session-seam.ts'

test(
  'main answers only the requests it was given, from its state at the moment of asking',
  async () => {
    let state = 'first'
    const main = mainAnswers({
      context: ({ compacted }) => Promise.resolve(`${state}${compacted ? ' after compaction' : ''}`),
    })

    expect(main.answers({ kind: 'context' })).toBe(true)
    expect(main.answers({ kind: 'turnEnd' })).toBe(false)
    await expect(main.ask({ kind: 'context' })).resolves.toBe('first')
    state = 'second'
    await expect(main.ask({
      kind: 'context',
      compacted: true,
    })).resolves.toBe('second after compaction')

    let reminder: string | undefined = 'write your last line'
    const reminding = mainAnswers({ turnEnd: () => Promise.resolve(reminder) })

    expect(reminding.answers({ kind: 'context' })).toBe(false)
    expect(reminding.answers({ kind: 'turnEnd' })).toBe(true)
    await expect(reminding.ask({ kind: 'turnEnd' })).resolves.toBe('write your last line')
    reminder = undefined
    await expect(reminding.ask({ kind: 'turnEnd' })).resolves.toBeUndefined()
  },
)

test(
  'a session reports its events numbered in the order they came',
  async () => {
    const events = async function* (): AsyncGenerator<HostedEvent> {
      yield 'working'
      yield 'finished'
    }

    const seen = []

    for await (const event of withCursors({ events: events() })) {
      seen.push(event)
    }

    expect(seen).toEqual([
      {
        cursor: 1,
        event: 'working',
      },
      {
        cursor: 2,
        event: 'finished',
      },
    ])
  },
)

test(
  'commands reach the session and its input queue',
  async () => {
    const session = {
      interrupt: vi.fn(() => Promise.resolve()),
      set: vi.fn(() => Promise.resolve()),
      close: vi.fn(),
    }
    const entry = {
      input: inbox(),
      session,
    }

    await sessionCommand({
      entry,
      command: {
        kind: 'send',
        input: {
          id: 'one',
          text: 'hello',
        },
      },
    })
    await sessionCommand({
      entry,
      command: {
        kind: 'interrupt',
        cancelQueued: true,
      },
    })
    await sessionCommand({
      entry,
      command: {
        kind: 'set',
        setting: 'model',
        value: 'fast',
      },
    })
    await sessionCommand({
      entry,
      command: { kind: 'close' },
    })

    expect(entry.input.pending()).toBe(1)
    expect(session.interrupt).toHaveBeenCalledWith({ cancelQueued: true })
    expect(session.set).toHaveBeenCalledWith({
      setting: 'model',
      value: 'fast',
    })
    expect(session.close).toHaveBeenCalledOnce()
  },
)
