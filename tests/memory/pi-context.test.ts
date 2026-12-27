// Runs for: apps/server/agents, apps/server/memory
// Holds: Pi's actual extension callbacks, durable snapshots, retry order and native process recovery.
/* eslint-disable othrys/object-params -- Pi owns these callback signatures. */
import { expect, test, vi } from 'vitest'
import restoreContext, { type PiContextHandlers } from '#agents/pi-context.ts'
import { readPiTranscript } from '#agents/pi-transcript.ts'
import { useFakeClock } from '../setup/clock.ts'

test(
  'Pi saves each snapshot before continuation, projects only the newest one before later deltas, and restores it after process loss',
  async () => {
    const clock = useFakeClock({
      now: '1970-01-01T00:00:00.100Z',
      dateOnly: true,
    })
    const hooks = new Map<string, unknown>()
    const entries: {
      type: string
      customType: string
      timestamp: string
      data: {
        text: string
        contextAt: number
      }
    }[] = []
    const appendEntry = vi.fn((
      customType,
      data: {
        text: string
        contextAt: number
      },
    ) => {
      entries.push({
        type: 'custom',
        customType,
        data,
        timestamp: new Date(data.contextAt).toISOString(),
      })
    })
    restoreContext({
      on: (
        event,
        handler,
      ) => hooks.set(
        event,
        handler,
      ),
      appendEntry,
    })
    const compact = hooks.get('session_compact') as PiContextHandlers['session_compact']
    const project = hooks.get('context') as PiContextHandlers['context']
    const first = '<othrys-memory task="synthetic" id="first" full="true">\nProject badge is bronze-reed-19.\n</othrys-memory>'
    await compact(
      {},
      { ui: { input: vi.fn().mockResolvedValue(first) } },
    )
    expect(entries).toHaveLength(1)
    expect(entries[0].data).toEqual({
      text: first,
      contextAt: 100,
    })
    expect(readPiTranscript({ record: entries[0] })?.digest).toBe(first)
    expect(readPiTranscript({ record: entries[0] })?.messages).toEqual([])
    const original = [
      {
        role: 'user',
        content: 'Continue the same turn',
        timestamp: 90,
      },
    ]

    for (const projected of [
      project({ messages: original }),
      project({ messages: original }),
    ]) {
      expect(projected?.messages.filter(message => message.customType === 'othrys-context'))
        .toEqual([expect.objectContaining({ content: first })])
      expect(entries).toHaveLength(1)
    }

    clock.set({ at: '1970-01-01T00:00:00.200Z' })
    const second = '<othrys-memory task="synthetic" id="second" full="true">\nProject badge is copper-elm-92.\n</othrys-memory>'
    await compact(
      {},
      { ui: { input: vi.fn().mockResolvedValue(second) } },
    )
    expect(entries).toHaveLength(2)
    const later = {
      role: 'user',
      content: '<othrys-memory task="synthetic" id="later">\nAdded: Project badge is blue-fir-28.\n</othrys-memory>',
      timestamp: 300,
    }
    const projected = project({
      messages: [
        ...original,
        {
          role: 'custom',
          customType: 'othrys-context',
          content: first,
          timestamp: 100,
        },
        later,
        {
          role: 'custom',
          customType: 'othrys-context',
          content: second,
          timestamp: 200,
        },
      ],
    })
    expect(projected?.messages.filter(message => message.customType === 'othrys-context'))
      .toEqual([expect.objectContaining({ content: second })])
    expect(projected?.messages.at(-1)).toBe(later)
    expect(project({ messages: projected!.messages })).toBeUndefined()

    const resumed = new Map<string, unknown>()
    const nativeUser = {
      type: 'message',
      id: 'later-input',
      parentId: 'snapshot',
      timestamp: new Date(300).toISOString(),
      message: later,
    }
    restoreContext({
      on: (
        event,
        handler,
      ) => resumed.set(
        event,
        handler,
      ),
      appendEntry: vi.fn(),
    })
    const start = resumed.get('session_start') as PiContextHandlers['session_start']
    start(
      {},
      {
        sessionManager: {
          getBranch: () => [
            ...entries,
            nativeUser,
          ],
        },
      },
    )
    const restored = (resumed.get('context') as PiContextHandlers['context'])({ messages: [later] })
    expect(restored?.messages[0]).toMatchObject({
      content: second,
      timestamp: 200,
    })
    expect(restored?.messages.at(-1)).toBe(later)
    expect(readPiTranscript({ record: nativeUser })?.digest).toContain('id="later"')

    const full = {
      ...nativeUser,
      message: {
        ...later,
        content: second,
        timestamp: 400,
      },
    }
    start(
      {},
      {
        sessionManager: {
          getBranch: () => [
            ...entries,
            full,
          ],
        },
      },
    )
    expect((resumed.get('context') as PiContextHandlers['context'])({ messages: [full.message] }))
      .toBeUndefined()
  },
)
