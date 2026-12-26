// Runs for: apps/server/routine-helper
// Holds: the routine helper rereads its per-Titan turn limit for resumed turns, falls back to 10 minutes when unset, and hands expired batches back to Titan with fake timers.
import { beforeAll, expect, onTestFinished, test, vi } from 'vitest'
import { loadTitan } from '#store/store.ts'
import { createRoutineHelper } from '#routine-helper/runner.ts'
import { activeHelperBatches, pendingHelperBatches } from '#routine-helper/state.ts'
import { claudeProvider } from '#agents/claude.ts'
import { editSettings } from '../setup/settings-file.ts'
import { startOthrys, type Othrys } from '../setup/othrys.ts'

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
    configured: 35_791,
    minutes: 35_791,
  },
])(
  'a resumed helper turn uses the updated $minutes-minute limit (configured: $configured) and saves its expired batch',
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
    await vi.waitFor(() => expect(helper.busy()).toBe(false))
    vi.useRealTimers()
    expect(loadTitan({ titanId: titan.id }).state.helper?.runs[batch]).toMatchObject({
      tasks: [task.id],
      error: 'Helper turn reached its time bound',
    })
    expect(loadTitan({ titanId: titan.id }).state.helper?.failures).toBe(1)
  },
)

test(
  'a task stopped while the helper is choosing its agent goes back to Titan instead of staying with the helper',
  async () => {
    const titan = await othrys.titan()
    const { card: task } = await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Stop before the helper starts',
      ],
    })
    const choosing = Promise.withResolvers<void>()
    const chosen = Promise.withResolvers<void>()
    const helper = createRoutineHelper({
      titanId: titan.id,
      provider: () => {
        throw new Error('The helper opened a session for a stopped task')
      },
      environment: () => ({}),
      context: async () => '',
      changed: () => {},
      outcomesReady: () => {},
      agentFor: async () => {
        choosing.resolve()
        await chosen.promise

        return {
          harness: 'claude',
          model: 'sonnet',
        }
      },
    })
    onTestFinished(() => helper.close())
    const offered = helper.offer({
      tasks: [task.id],
      prompt: 'Review the worker update',
      seqs: [],
    })
    await choosing.promise
    await titan.owner({
      args: [
        'pause',
        '--task',
        task.id,
      ],
    })
    chosen.resolve()
    await offered
    await vi.waitFor(() => expect(helper.busy()).toBe(false))
    await titan.owner({
      args: [
        'resume',
        '--task',
        task.id,
      ],
    })
    const state = loadTitan({ titanId: titan.id }).state
    expect(activeHelperBatches({ state })).toEqual([])
    expect(pendingHelperBatches({ state })).toMatchObject([
      {
        tasks: [task.id],
        error: 'Helper turn was stopped',
      },
    ])
  },
)
