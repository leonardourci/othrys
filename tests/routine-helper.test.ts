import { beforeAll, expect, onTestFinished, test, vi } from 'vitest'
import { loadTitan } from '#core/store.ts'
import { createRoutineHelper } from '#routine-helper/runner.ts'
import { claudeProvider } from '#workers/claude.ts'
import { editSettings } from './setup/settings-file.ts'
import { startOthrys, type Othrys } from './setup/othrys.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

test.each([
  {
    configured: undefined,
    minutes: 10,
  },
  {
    configured: 3,
    minutes: 3,
  },
  {
    configured: 35_791,
    minutes: 35_791,
  },
])(
  'a resumed helper turn uses the updated $minutes-minute limit (configured: $configured) and hands an expired batch back to Titan',
  async ({
    configured,
    minutes,
  }) => {
    const titan = await othrys.titan()
    const { card: task } = await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Check helper timeout',
      ],
    })

    await titan.owner({
      args: [
        'settings',
        'set',
        '--json',
        '{"helperTurnMinutes":1}',
      ],
    })
    let plan = othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Granted tasks:'),
      reply: JSON.stringify({
        outcomes: [
          {
            task: task.id,
            audience: 'routine',
            silent: false,
            summary: 'Reviewed the worker update.',
          },
        ],
      }),
    })
    let opened = Promise.withResolvers<void>()
    const handback = vi.fn()
    const provider = claudeProvider({
      query: ({
        prompt,
        options,
      }) => {
        opened.resolve()

        return othrys.claude.query({
          prompt,
          options,
        })
      },
    })
    const helper = createRoutineHelper({
      titanId: titan.id,
      provider: () => {
        vi.useFakeTimers({
          toFake: [
            'setTimeout',
            'clearTimeout',
          ],
        })

        return provider
      },
      environment: () => ({
        ...process.env,
        OTHRYS_TITAN: titan.id,
      }),
      context: async () => '',
      changed: () => {},
      handback,
      outcomesReady: () => {},
      agentFor: () => ({
        harness: 'claude',
        model: 'sonnet',
      }),
    })
    onTestFinished(() => {
      vi.useRealTimers()
      helper.close()
      plan.release()
    })
    expect(await helper.offer({
      tasks: [task.id],
      prompt: 'Review the worker update',
      seqs: [],
    })).toBe(true)
    await opened.promise
    await vi.waitFor(() => expect(helper.busy()).toBe(false))
    expect(handback).not.toHaveBeenCalled()
    vi.useRealTimers()

    if (configured !== undefined) {
      await titan.owner({
        args: [
          'settings',
          'set',
          '--json',
          JSON.stringify({ helperTurnMinutes: configured }),
        ],
      })
    } else {
      editSettings({
        change: ({ document }) => {
          Reflect.deleteProperty(
            document.titans[titan.id],
            'helperTurnMinutes',
          )
        },
      })
    }

    plan = othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Granted tasks:'),
      hold: true,
    })
    opened = Promise.withResolvers<void>()
    expect(await helper.offer({
      tasks: [task.id],
      prompt: 'Check the pending worker update',
      seqs: [],
    })).toBe(true)
    await opened.promise
    const batch = helper.inspect().batchId

    if (!batch) {
      throw new Error('Expected an active helper batch')
    }

    await vi.advanceTimersByTimeAsync(minutes * 60_000 - 1)
    expect(loadTitan({ titanId: titan.id }).state.helper?.runs[batch]?.error).toBeUndefined()
    expect(helper.busy()).toBe(true)

    await vi.advanceTimersByTimeAsync(1)
    await vi.waitFor(() => expect(handback).toHaveBeenCalledWith(expect.objectContaining({
      text: expect.stringContaining('Helper turn reached its time bound'),
    })))
    await vi.waitFor(() => expect(helper.busy()).toBe(false))
    vi.useRealTimers()
    expect(loadTitan({ titanId: titan.id }).state.helper?.runs[batch]).toMatchObject({
      tasks: [task.id],
      error: 'Helper turn reached its time bound',
    })
    expect(loadTitan({ titanId: titan.id }).state.helper?.failures).toBe(1)
  },
)
