import { isManagedTask } from '#tasks/select.ts'
import { workerLine } from './setup/worker-log.ts'
import { beforeAll, expect, onTestFinished, test } from 'vitest'
import { loadTitan } from '#core/store.ts'
import { nativeHome } from '#core/native-home.ts'
import { migrateTaskOrder } from '#tasks/order-migration.ts'
import { projectColumns } from '#web-tasks/project-view.ts'
import { startOthrys, until, type Othrys } from './setup/othrys.ts'

let othrys: Othrys
beforeAll(async () => {
  othrys = await startOthrys()
})

test(
  'manual task order survives status changes, creation, sibling moves and restart',
  async () => {
    const titan = await othrys.titan()

    const columns = () => {
      const state = loadTitan({ titanId: titan.id }).state

      return projectColumns({
        state,
        cards: Object.values(state.cards).filter(card => !isManagedTask({ card })),
        actions: {},
        order: [],
      })
    }

    const order = () => columns()[0]!.cards.map(card => card.key)

    for (const key of [
      'first',
      'second',
      'third',
    ]) {
      await titan.owner({
        args: [
          'task',
          'create',
          '--key',
          key,
          '--title',
          key,
          '--no-start',
        ],
      })
    }

    expect(order()).toEqual([
      'third',
      'second',
      'first',
    ])
    await titan.owner({
      args: [
        'task',
        'arrange',
        'first',
        '--before',
        'second',
      ],
    })
    expect(order()).toEqual([
      'third',
      'first',
      'second',
    ])
    await titan.owner({
      args: [
        'outcome',
        'third',
        'done',
      ],
    })
    await workerLine({
      titan,
      key: 'second',
      line: 'needs-you: Please review',
    })
    expect(order()).toEqual([
      'third',
      'first',
      'second',
    ])
    expect(columns()[0]!.needsYou).toBe(1)

    for (const key of [
      'child-one',
      'child-two',
    ]) {
      await titan.owner({
        args: [
          'task',
          'create',
          '--key',
          key,
          '--title',
          key,
          '--no-start',
          '--parent',
          'first',
        ],
      })
    }

    await titan.owner({
      args: [
        'task',
        'arrange',
        'child-one',
        '--before',
        'child-two',
      ],
    })
    const state = loadTitan({ titanId: titan.id }).state
    expect(state.cards[state.keys['child-one']!]!.rank).toBeLessThan(state.cards[state.keys['child-two']!]!.rank!)
    await othrys.restart({ restored: titan })
    expect(order()).toEqual([
      'third',
      'first',
      'second',
    ])
  },
)

test(
  'upgrading freezes the former displayed groups into durable ranks exactly once',
  async () => {
    const titan = await othrys.titan()

    for (const key of [
      'idle',
      'review',
      'done',
    ]) {
      await titan.owner({
        args: [
          'task',
          'create',
          '--key',
          key,
          '--title',
          key,
          '--no-start',
        ],
      })
    }

    await titan.owner({
      args: [
        'outcome',
        'done',
        'done',
      ],
    })
    await workerLine({
      titan,
      key: 'review',
      line: 'needs-you: Review this',
    })
    const runningFolder = titan.folder({ name: 'running' })
    const held = othrys.claude.plan({
      titan: titan.id,
      hold: true,
      partial: 'Preparing sample',
    })
    onTestFinished(() => held.release())
    await titan.owner({
      args: [
        'task',
        'create',
        '--key',
        'running',
        '--title',
        'Running',
        '--folder',
        runningFolder,
      ],
    })
    await until({
      what: 'working card before upgrade',
      check: async () => (await titan.task({ key: 'running' })).status === 'running',
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--key',
        'family',
        '--title',
        'Family',
        '--no-start',
      ],
    })

    for (const key of [
      'child-review',
      'child-done',
    ]) {
      await titan.owner({
        args: [
          'task',
          'create',
          '--key',
          key,
          '--title',
          key,
          '--parent',
          'family',
          '--no-start',
        ],
      })
    }

    await workerLine({
      titan,
      key: 'child-review',
      line: 'needs-you: Review family work',
    })
    await titan.owner({
      args: [
        'outcome',
        'child-done',
        'done',
      ],
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--key',
        'idle-peer',
        '--title',
        'Idle peer',
        '--no-start',
      ],
    })
    await titan.owner({
      args: [
        'task',
        'arrange',
        'idle-peer',
        '--before',
        'idle',
      ],
    })
    // An old home has no manual-order marker.
    await nativeHome().files.changeTitan({
      titan: titan.id,
      decide: () => [
        {
          by: 'daemon',
          t: 'config',
          id: 'legacy-order-fixture',
          at: new Date().toISOString(),
          change: [
            {
              path: [
                'fields',
                'manualTaskOrder',
              ],
              remove: true,
            },
          ],
        },
      ],
    })
    await othrys.restart({ restored: titan })

    const order = () => {
      const state = loadTitan({ titanId: titan.id }).state

      return projectColumns({
        state,
        cards: Object.values(state.cards).filter(card => !isManagedTask({ card })),
        actions: {},
        order: [],
      })[0]!.cards.map(card => card.key)
    }

    expect(order()).toEqual([
      'family',
      'review',
      'running',
      'idle-peer',
      'idle',
      'done',
    ])
    await titan.owner({
      args: [
        'task',
        'arrange',
        'done',
        '--before',
        'review',
      ],
    })
    await migrateTaskOrder({ titanId: titan.id })
    await othrys.restart({ restored: titan })
    expect(order()).toEqual([
      'family',
      'done',
      'review',
      'running',
      'idle-peer',
      'idle',
    ])
  },
)
