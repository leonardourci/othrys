// Runs for: apps/server/tasks, apps/web/src/tasks
import { emptyTitan } from '#store/empty-titan.ts'
import { withWriter } from '#store/writer.ts'
import { base } from '#cli/command-meta.ts'
import { compareTasks, shownTasks } from '#tasks/order.ts'
import { isManagedTask, liveTask } from '#tasks/select.ts'
import { hideDone } from '#tasks/retention.ts'
import { workerLine } from '../setup/worker-log.ts'
import { beforeAll, expect, onTestFinished, test } from 'vitest'
import { loadTitan } from '#store/store.ts'
import { readEvents } from '#store/event-log.ts'
import { nativeHome } from '#store/native-home.ts'
import { legacyTaskRanks, migrateTaskOrder } from '#tasks/order-migration.ts'
import { projectColumns, taskRollup } from '#web-tasks/project-view.ts'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'

let othrys: Othrys
beforeAll(async () => {
  othrys = await startOthrys()
})

test(
  'a dragged list moves only the card that needs the owner and the one that is done, through creation, sibling moves and restart',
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
      'second',
      'first',
      'third',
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
      'second',
      'first',
      'third',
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
    const familyId = (await titan.task({ key: 'family' })).id
    await withWriter({
      titanId: titan.id,
      fn: ({ writer }) => {
        for (const fixture of [
          {
            id: 'task-ffffffff-ffff-4fff-8fff-ffffffffffff',
            key: 'root-tie-first',
            at: '2026-01-01T00:00:00.000Z',
          },
          {
            id: 'task-00000000-0000-4000-8000-000000000000',
            key: 'root-tie-second',
            at: '2026-01-02T00:00:00.000Z',
          },
          {
            id: 'task-ffffffff-ffff-4fff-8fff-fffffffffff1',
            key: 'child-tie-first',
            at: '2026-01-01T00:00:00.000Z',
            parentId: familyId,
          },
          {
            id: 'task-00000000-0000-4000-8000-000000000001',
            key: 'child-tie-second',
            at: '2026-01-02T00:00:00.000Z',
            parentId: familyId,
          },
        ]) {
          writer.append({
            event: {
              ...base({
                state: writer.state,
                cardId: fixture.id,
                meta: {
                  actor: 'owner',
                  at: fixture.at,
                },
              }),
              type: 'task.created',
              data: {
                key: fixture.key,
                title: fixture.key,
                parentId: fixture.parentId,
                rank: 100,
              },
            },
          })
        }
      },
    })
    const template = loadTitan({ titanId: titan.id }).state.cards[familyId]!
    const ties = emptyTitan()
    ties.cards = {
      'z-root': {
        ...template,
        id: 'z-root',
        key: 'z-root',
        rank: 100,
      },
      'a-root': {
        ...template,
        id: 'a-root',
        key: 'a-root',
        rank: 100,
      },
      'z-child': {
        ...template,
        id: 'z-child',
        key: 'z-child',
        rank: 100,
        parentId: 'z-root',
      },
      'a-child': {
        ...template,
        id: 'a-child',
        key: 'a-child',
        rank: 100,
        parentId: 'z-root',
      },
    }
    expect(legacyTaskRanks({ state: ties })).toEqual({
      'a-root': 0,
      'z-root': 1,
      'z-child': 0,
      'a-child': 1,
    })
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
      'root-tie-second',
      'root-tie-first',
      'done',
    ])
    const upgraded = loadTitan({ titanId: titan.id }).state
    expect(upgraded.cards[upgraded.keys['child-done']!]!.arranged).toBeUndefined()
    const children = taskRollup({
      state: upgraded,
      card: upgraded.cards[familyId]!,
      actions: {},
    }).children
    expect(children.toSorted((
      a,
      b,
    ) => compareTasks({
      a,
      b,
    })).map(card => card.key)).toEqual([
      'child-review',
      'child-tie-second',
      'child-tie-first',
      'child-done',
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
      'root-tie-second',
      'root-tie-first',
    ])
  },
)

test(
  'a list nobody dragged follows state, and the first drag keeps the order it shows',
  async () => {
    const titan = await othrys.titan()

    const order = () => {
      const state = loadTitan({ titanId: titan.id }).state

      return projectColumns({
        state,
        cards: Object.values(state.cards).filter(card => !isManagedTask({ card })),
        actions: {},
        order: [],
      })[0]!.cards.map(card => card.key)
    }

    const create = ({ key }: { key: string }) => titan.owner({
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

    for (const key of [
      'review',
      'idle',
      'finished',
    ]) {
      await create({ key })
    }

    await titan.owner({
      args: [
        'outcome',
        'finished',
        'done',
      ],
    })
    await workerLine({
      titan,
      key: 'review',
      line: 'needs-you: Please review',
    })
    expect(order()).toEqual([
      'review',
      'idle',
      'finished',
    ])
    await workerLine({
      titan,
      key: 'idle',
      line: 'waiting: owner: your answer',
    })
    expect(order()).toEqual([
      'idle',
      'review',
      'finished',
    ])
    expect((await titan.ownerRefused({
      args: [
        'task',
        'arrange',
        'finished',
        '--before',
        'nobody',
      ],
    })).code).toBe('CONFLICT')
    const drag = [
      'task',
      'arrange',
      'finished',
      '--before',
      'review',
      '--event-id',
      'first-drag',
    ]
    await titan.owner({ args: drag })
    await titan.owner({ args: drag })
    const undo = [
      'undo',
      'first-drag',
      '--event-id',
      'undo-drag',
    ]
    await titan.owner({ args: undo })
    await titan.owner({ args: undo })
    expect(order()).toEqual([
      'idle',
      'review',
      'finished',
    ])
    expect((await titan.ownerRefused({
      args: [
        'undo',
        'first-drag',
      ],
    })).code).toBe('CONFLICT')
    await titan.owner({
      args: [
        'task',
        'arrange',
        'finished',
        '--before',
        'review',
      ],
    })
    expect(order()).toEqual([
      'idle',
      'finished',
      'review',
    ])

    const rank = async ({ key }: { key: string }) => {
      const state = loadTitan({ titanId: titan.id }).state

      return state.cards[(await titan.task({ key })).id]!.rank!
    }

    await titan.owner({
      args: [
        'task',
        'arrange',
        'review',
        '--before',
        'finished',
      ],
    })
    expect(await rank({ key: 'review' })).toBeGreaterThan(await rank({ key: 'idle' }))
    expect(await rank({ key: 'review' })).toBeLessThan(await rank({ key: 'finished' }))
    await titan.owner({
      args: [
        'task',
        'arrange',
        'review',
      ],
    })
    await workerLine({
      titan,
      key: 'review',
      line: 'note: Looked at it',
    })
    await titan.owner({
      args: [
        'outcome',
        'idle',
        'done',
      ],
    })
    await create({ key: 'new' })
    await othrys.restart({ restored: titan })
    expect(order()).toEqual([
      'new',
      'finished',
      'review',
      'idle',
    ])
  },
)

test(
  'moving a sub-task out of its parent does not turn a state-sorted list into a hand-ordered one',
  async () => {
    const titan = await othrys.titan()

    for (const args of [
      [
        '--key',
        'review',
      ],
      [
        '--key',
        'finished',
      ],
      [
        '--key',
        'part',
        '--parent',
        'review',
      ],
    ]) {
      await titan.owner({
        args: [
          'task',
          'create',
          ...args,
          '--title',
          args[1]!,
          '--no-start',
        ],
      })
    }

    await titan.owner({
      args: [
        'outcome',
        'finished',
        'done',
      ],
    })
    await workerLine({
      titan,
      key: 'review',
      line: 'needs-you: Please review',
    })
    await titan.owner({
      args: [
        'task',
        'parent',
        'part',
        'none',
      ],
    })
    const state = loadTitan({ titanId: titan.id }).state
    const columns = projectColumns({
      state,
      cards: Object.values(state.cards).filter(card => !isManagedTask({ card })),
      actions: {},
      order: [],
    })
    expect(columns[0]!.cards.map(card => card.key)).toEqual([
      'review',
      'part',
      'finished',
    ])
  },
)

test(
  'upgrading keeps the ranks of lists dragged before, and a card that already needs the owner leads its list once',
  async () => {
    const titan = await othrys.titan()

    const create = async ({ args }: { args: string[] }) => titan.owner({
      args: [
        'task',
        'create',
        '--title',
        args[1]!,
        '--no-start',
        ...args,
      ],
    })

    for (const key of [
      'review',
      'idle',
      'last',
    ]) {
      await create({
        args: [
          '--key',
          key,
        ],
      })
    }

    for (const key of [
      'first',
      'second',
    ]) {
      await create({
        args: [
          '--key',
          key,
          '--parent',
          'idle',
        ],
      })
    }

    for (const key of [
      'review',
      'second',
    ]) {
      await workerLine({
        titan,
        key,
        line: 'needs-you: Please review',
      })
    }

    const idOf = async ({ key }: { key: string }) => (await titan.task({ key })).id
    const first = await idOf({ key: 'first' })
    // A drag as the version before saved it: one rank on the dragged card, and no mark on it.
    await withWriter({
      titanId: titan.id,
      fn: ({ writer }) => {
        writer.append({
          event: {
            ...base({
              state: writer.state,
              cardId: first,
              meta: {
                actor: 'web',
                at: '2099-01-05T10:00:00.000Z',
              },
            }),
            type: 'task.edited',
            data: {
              key: 'first',
              rank: -100,
              before: { rank: writer.state.cards[first]!.rank ?? null },
            },
          },
        })
      },
    })
    await nativeHome().files.changeTitan({
      titan: titan.id,
      decide: () => [
        {
          by: 'daemon',
          t: 'config',
          id: 'drag-history-fixture',
          at: '2026-01-05T10:00:00.000Z',
          change: [
            'rankBaseline',
            'chosenOrder',
          ].map(field => ({
            path: [
              'fields',
              field,
            ],
            remove: true,
          })),
        },
      ],
    })
    await othrys.restart({ restored: titan })
    const state = loadTitan({ titanId: titan.id }).state
    const shown = ({ parent }: { parent?: string }) => shownTasks({
      state,
      cards: Object.values(state.cards).filter(card => !isManagedTask({ card })
        && card.parentId === parent),
    }).map(card => card.key)

    const read = readEvents({ titanId: titan.id }).findLast(event => event.actor === 'drag-history')
    expect(read?.type === 'titan.task-order-migrated' && read.data.ranks).toEqual({ [first]: -100 })
    expect(shown({})).toEqual([
      'idle',
      'review',
      'last',
    ])
    expect(shown({ parent: await idOf({ key: 'idle' }) })).toEqual([
      'second',
      'first',
    ])
  },
)

test(
  'upgrading keeps a list placed by create --before or by an old move out of a parent',
  async () => {
    const titan = await othrys.titan()

    const create = async ({
      key,
      extra = [],
    }: {
      key: string
      extra?: string[]
    }) => titan.owner({
      args: [
        'task',
        'create',
        '--key',
        key,
        '--title',
        key,
        '--no-start',
        ...extra,
      ],
    })

    await create({ key: 'oldest' })
    await create({ key: 'middle' })
    await create({
      key: 'between',
      extra: [
        '--before',
        'oldest',
      ],
    })

    const card = async ({ key }: { key: string }) => {
      const state = loadTitan({ titanId: titan.id }).state

      return state.cards[(await titan.task({ key })).id]!
    }

    expect((await card({ key: 'between' })).arranged).toBe(true)
    await create({ key: 'parent' })
    await create({
      key: 'child',
      extra: [
        '--parent',
        'parent',
      ],
    })
    await titan.owner({
      args: [
        'task',
        'parent',
        'child',
        'none',
        '--before',
        'oldest',
      ],
    })
    expect((await card({ key: 'child' })).arranged).toBe(true)
  },
)

test(
  'pinning a list saved order keeps its ranks and can be undone',
  async () => {
    const titan = await othrys.titan()

    for (const key of [
      'review',
      'idle',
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

    await workerLine({
      titan,
      key: 'review',
      line: 'needs-you: Please review',
    })

    const order = () => {
      const state = loadTitan({ titanId: titan.id }).state

      return shownTasks({
        state,
        cards: Object.values(state.cards).filter(card => !isManagedTask({ card })),
      }).map(card => card.key)
    }

    expect(order()).toEqual([
      'review',
      'idle',
    ])
    await titan.owner({
      args: [
        'task',
        'arrange',
        'idle',
        '--saved',
        '--event-id',
        'pin',
      ],
    })
    expect(order()).toEqual([
      'idle',
      'review',
    ])
    await titan.owner({
      args: [
        'undo',
        'pin',
      ],
    })
    expect(order()).toEqual([
      'review',
      'idle',
    ])
  },
)

test(
  'a drag made by the version before, after a rollback, is kept at the next start',
  async () => {
    const titan = await othrys.titan()

    for (const key of [
      'review',
      'idle',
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

    const id = (await titan.task({ key: 'idle' })).id
    await nativeHome().files.changeTask({
      titan: titan.id,
      task: id,
      decide: () => [
        {
          by: 'daemon',
          t: 'config',
          id: 'rollback-drag-fixture',
          at: '2026-01-05T10:00:00.000Z',
          change: [
            {
              path: [
                'card',
                'rank',
              ],
              value: -100,
            },
          ],
        },
      ],
    })
    await othrys.restart({ restored: titan })
    const state = loadTitan({ titanId: titan.id }).state
    expect(state.chosenOrder?.[id]).toBe(true)
  },
)

test(
  'a pinned task leads its list and stays on the board after it is done, until its pin is taken off',
  async () => {
    const titan = await othrys.titan()

    const shown = () => {
      const { state } = loadTitan({ titanId: titan.id })

      return projectColumns({
        state,
        cards: Object.values(state.cards)
          .filter(card => !isManagedTask({ card }) && liveTask({ card })),
        actions: {},
        order: [],
      })[0]!.cards.map(card => card.key)
    }

    for (const key of [
      'pinned',
      'finished',
      'review',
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

    for (const key of [
      'pinned',
      'finished',
    ]) {
      await titan.owner({
        args: [
          'outcome',
          key,
          'done',
        ],
      })
    }

    await workerLine({
      titan,
      key: 'review',
      line: 'needs-you: Please review',
    })
    const pin = ({ action }: { action: 'pin' | 'unpin' }) => titan.owner({
      args: [
        'task',
        action,
        'pinned',
        '--event-id',
        `${action}-once`,
      ],
    })

    const doneHoursOver = () => hideDone({
      titanId: titan.id,
      at: '2099-01-01T00:00:00.000Z',
    })

    expect(shown()).toEqual([
      'review',
      'finished',
      'pinned',
    ])
    await pin({ action: 'pin' })
    await pin({ action: 'pin' })
    expect(shown()).toEqual([
      'pinned',
      'review',
      'finished',
    ])

    await titan.owner({
      args: [
        'task',
        'arrange',
        'finished',
        '--before',
        'review',
      ],
    })
    await othrys.restart({ restored: titan })
    expect(shown()).toEqual([
      'pinned',
      'finished',
      'review',
    ])

    await doneHoursOver()
    expect(shown()).toEqual([
      'pinned',
      'review',
    ])

    await pin({ action: 'unpin' })
    await doneHoursOver()
    expect(shown()).toEqual(['review'])

    await titan.owner({
      args: [
        'task',
        'pin',
        'finished',
        '--event-id',
        'pin-old',
      ],
    })
    expect(shown()).toEqual([
      'finished',
      'review',
    ])
    await titan.owner({
      args: [
        'undo',
        'pin-old',
      ],
    })
    expect(shown()).toEqual(['review'])
  },
)

test(
  'a drag keeps the order the list shows, and only what a card does afterwards moves it',
  async () => {
    const titan = await othrys.titan()

    const order = () => {
      const { state } = loadTitan({ titanId: titan.id })

      return shownTasks({
        state,
        cards: Object.values(state.cards).filter(card => !isManagedTask({ card })),
      }).map(card => card.key)
        .join(' ')
    }

    const drag = ({
      key,
      before,
      event,
    }: {
      key: string
      before: string
      event?: string
    }) => titan.owner({
      args: [
        'task',
        'arrange',
        key,
        '--before',
        before,
        ...event ? [
          '--event-id',
          event,
        ] : [],
      ],
    })

    for (const key of [
      'four',
      'three',
      'two',
      'one',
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

    await drag({
      key: 'four',
      before: 'two',
    })
    expect(order()).toBe('one four two three')

    await workerLine({
      titan,
      key: 'three',
      line: 'needs-you: Which color?',
    })
    await titan.owner({
      args: [
        'outcome',
        'one',
        'done',
      ],
    })
    expect(order()).toBe('three four two one')

    await drag({
      key: 'one',
      before: 'two',
      event: 'drag-done',
    })
    expect(order()).toBe('three four one two')
    await drag({
      key: 'three',
      before: 'two',
    })
    expect(order()).toBe('four one three two')

    await workerLine({
      titan,
      key: 'three',
      line: 'needs-you: And which size?',
    })
    expect(order()).toBe('three four one two')
    await workerLine({
      titan,
      key: 'three',
      line: 'done: Painted it',
    })
    expect(order()).toBe('four one three two')

    await workerLine({
      titan,
      key: 'two',
      line: 'needs-you: Ready?',
    })
    await drag({
      key: 'one',
      before: 'four',
      event: 'drag-again',
    })
    expect(order()).toBe('two one four three')
    await titan.owner({
      args: [
        'undo',
        'drag-again',
      ],
    })
    expect(order()).toBe('two four one three')
    await othrys.restart({ restored: titan })
    expect(order()).toBe('two four one three')
  },
)

test(
  'a card that arrives in a list leaves the others in place, goes where its own state puts it, and sub-tasks follow the same rules',
  async () => {
    const titan = await othrys.titan()
    const folder = titan.folder({ name: 'arrivals' })
    await titan.owner({
      args: [
        'project',
        'add',
        folder,
      ],
    })

    const order = ({
      project,
      parentId,
    }: {
      project?: string
      parentId?: string
    }) => {
      const { state } = loadTitan({ titanId: titan.id })

      return shownTasks({
        state,
        cards: Object.values(state.cards).filter(card => !isManagedTask({ card })
          && card.project === project && card.parentId === parentId),
      }).map(card => card.key)
        .join(' ')
    }

    const create = ({
      key,
      extra = [],
    }: {
      key: string
      extra?: string[]
    }) => titan.owner({
      args: [
        'task',
        'create',
        '--key',
        key,
        '--title',
        key,
        '--no-start',
        ...extra,
      ],
    })

    const drag = ({
      key,
      before,
    }: {
      key: string
      before: string
    }) => titan.owner({
      args: [
        'task',
        'arrange',
        key,
        '--before',
        before,
      ],
    })

    for (const key of [
      'asks',
      'plain',
      'finished',
    ]) {
      await create({
        key,
        extra: [
          '--project',
          folder,
        ],
      })
    }

    await drag({
      key: 'plain',
      before: 'finished',
    })
    await workerLine({
      titan,
      key: 'asks',
      line: 'needs-you: Which color?',
    })
    await titan.owner({
      args: [
        'outcome',
        'finished',
        'done',
      ],
    })
    const project = (await titan.task({ key: 'plain' })).project as string
    expect(order({ project })).toBe('asks plain finished')

    for (const key of [
      'idea',
      'question',
      'other',
    ]) {
      await create({ key })
    }

    await workerLine({
      titan,
      key: 'question',
      line: 'needs-you: Is this worth it?',
    })
    await drag({
      key: 'question',
      before: 'idea',
    })
    expect(order({})).toBe('other question idea')

    for (const key of [
      'idea',
      'question',
    ]) {
      await titan.owner({
        args: [
          'task',
          'project',
          key,
          '--project',
          folder,
        ],
      })
    }

    const arrived = order({ project }).split(' ')
    expect(arrived.slice(
      0,
      2,
    ).sort()).toEqual([
      'asks',
      'question',
    ])
    expect(arrived.at(-1)).toBe('finished')

    for (const key of [
      'part-two',
      'part-one',
    ]) {
      await create({
        key,
        extra: [
          '--parent',
          'plain',
        ],
      })
    }

    const parentId = (await titan.task({ key: 'plain' })).id
    const parts = () => order({
      project: loadTitan({ titanId: titan.id }).state.cards[parentId]!.project,
      parentId,
    }) || order({ parentId })
    expect(parts()).toBe('part-one part-two')
    await workerLine({
      titan,
      key: 'part-two',
      line: 'needs-you: How deep?',
    })
    expect(parts()).toBe('part-two part-one')
    await titan.owner({
      args: [
        'task',
        'pin',
        'part-one',
      ],
    })
    expect(parts()).toBe('part-one part-two')
  },
)
