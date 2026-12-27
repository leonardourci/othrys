// Runs for: apps/server/app, apps/server/connection, apps/server/store
import { draft, keysWhere } from '#store/draft.ts'
import { expect, test } from 'vitest'
import type { TitanEvent, TitanState } from '#store/model.ts'
import { nativeChanges, nativeFact, reduceNative, type NativeState } from '#store/native-state.ts'
import { emptyTitan } from '#store/empty-titan.ts'
import type { LogEntry } from '#store/log.ts'

function deepFreeze({ value }: { value: unknown }): void {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)

    for (const item of Object.values(value)) {
      deepFreeze({ value: item })
    }
  }
}

const fact = ({
  n,
  ...fields
}: {
  n: number
  [key: string]: unknown
}) => ({
  n,
  at: '2026-12-22T00:00:00.000Z',
  by: 'owner',
  t: 'say',
  id: `fact-${n}`,
  ...fields,
}) as unknown as LogEntry

test(
  'looking for entries of a draft shows what the draft already changed and copies nothing itself',
  () => {
    const state = {
      tasks: {
        done: { work: { state: 'open' } },
        gone: { work: { state: 'open' } },
        open: { work: { state: 'open' } },
      } as Record<string, { work: { state: string } }>,
    }
    const open = ({ tasks }: Pick<typeof state, 'tasks'>) => keysWhere({
      record: tasks,
      matches: ({ value }) => value.work.state === 'open',
    })
    const found: string[][] = []
    const untouched = draft({
      state,
      change: ({ state }) => {
        found.push(open(state))
      },
    })
    const changed = draft({
      state,
      change: ({ state }) => {
        state.tasks.done!.work.state = 'done'
        delete state.tasks.gone
        state.tasks.added = { work: { state: 'open' } }
        found.push(open(state))
      },
    })

    expect(found).toEqual([
      [
        'done',
        'gone',
        'open',
      ],
      [
        'open',
        'added',
      ],
    ])
    expect(open(changed)).toEqual([
      'open',
      'added',
    ])
    expect(untouched).toBe(state)
    expect(changed.tasks.open).toBe(state.tasks.open)
    expect(open(state)).toEqual([
      'done',
      'gone',
      'open',
    ])
  },
)

test(
  'a new object built around parts of the state holds plain values at every depth, and a later change leaves both earlier states as they were',
  () => {
    const state: Record<string, Record<string, unknown>> = {
      saved: {
        kept: { words: ['kept'] },
        changed: { words: ['old'] },
        list: [
          { words: ['first'] },
          { words: ['second'] },
        ],
      },
    }
    const first = structuredClone(state)
    const wrapped = draft({
      state,
      change: ({ state }) => {
        const {
          kept,
          changed,
          list,
        } = state.saved as {
          kept: { words: string[] }
          changed: { words: string[] }
          list: { words: string[] }[]
        }
        changed.words.push('changed before')
        state.around = {
          one: {
            two: [
              { three: { kept } },
              [...list],
            ],
          },
          byName: { changed },
        }
        changed.words.push('changed after')
      },
    })
    const second = structuredClone(wrapped)
    const later = draft({
      state: wrapped,
      change: ({ state }) => {
        const { one } = state.around as { one: { two: [{ three: { kept: { words: string[] } } }] } }
        one.two[0].three.kept.words.push('later')
      },
    })

    expect(second.around).toEqual({
      one: {
        two: [
          { three: { kept: { words: ['kept'] } } },
          [
            { words: ['first'] },
            { words: ['second'] },
          ],
        ],
      },
      byName: {
        changed: {
          words: [
            'old',
            'changed before',
            'changed after',
          ],
        },
      },
    })
    expect(state).toEqual(first)
    expect(wrapped).toEqual(second)
    expect(structuredClone(later.around)).toHaveProperty(
      'one.two.0.three.kept.words',
      [
        'kept',
        'later',
      ],
    )
    expect(later.saved).toBe(wrapped.saved)
  },
)

test(
  'a session that did not change is saved with Titan when its task leaves',
  () => {
    const before = {
      ...emptyTitan(),
      cards: { gone: { id: 'gone' } },
      sessions: {
        left: {
          id: 'left',
          taskId: 'gone',
        },
        own: { id: 'own' },
      },
    } as unknown as TitanState
    const saved = nativeFact({
      event: {
        id: 'left-event',
        seq: 1,
        at: '2026-12-25T07:00:00Z',
        actor: 'titan',
        cardId: 'gone',
        type: 'task.moved-out',
        data: { to: 'other' },
      } as unknown as TitanEvent,
      before,
      after: {
        ...before,
        cards: {},
      },
    })

    expect(saved.change).toEqual([
      {
        path: [
          'sessions',
          'left',
        ],
        value: {
          id: 'left',
          taskId: 'gone',
        },
      },
    ])
  },
)

test(
  'a fact never changes the state it is applied to and leaves the branches it does not touch shared',
  () => {
    const facts = [
      fact({
        n: 1,
        change: [
          {
            path: [
              'card',
              'title',
            ],
            value: 'One',
          },
          {
            path: [
              'card',
              'tags',
            ],
            value: [
              'a',
              'b',
            ],
          },
          {
            path: [
              'sessions',
              's1',
              'turn',
            ],
            value: 1,
          },
          {
            path: [
              'sessions',
              's2',
              'turn',
            ],
            value: 1,
          },
        ],
      }),
      fact({
        n: 2,
        change: [
          {
            path: [
              'card',
              'tags',
            ],
            splice: {
              at: 1,
              remove: 0,
              values: ['x'],
            },
          },
        ],
      }),
      fact({
        n: 3,
        change: [
          {
            path: [
              'card',
              'title',
            ],
            remove: true,
          },
        ],
      }),
      fact({
        n: 4,
        change: [
          {
            path: [
              'sessions',
              's1',
              'turn',
            ],
            value: 2,
          },
        ],
      }),
      fact({
        n: 5,
        receipt: {
          id: 'r1',
          digest: 'd',
          value: { ok: true },
        },
      }),
      fact({
        n: 6,
        event: { undoes: 'fact-1' },
      }),
      fact({
        n: 7,
        inscribe: {
          key: 'k',
          phase: 'started',
          acknowledged: 1,
        },
      }),
      fact({
        n: 8,
        t: 'moved',
        from: 'a',
        to: 'b',
      }),
    ]
    let state: NativeState = {}

    for (const entry of facts) {
      deepFreeze({ value: state })
      const before = JSON.stringify(state)
      const next = reduceNative({
        state,
        entry,
        id: 'scope',
      })
      expect(
        JSON.stringify(state),
        `fact ${entry.n}`,
      ).toBe(before)

      if (entry.n === 4) {
        expect(next.card).toBe(state.card)
        expect(next.sessions?.s2).toBe(state.sessions?.s2)
      }

      state = next
    }

    expect(state.card).toEqual({
      tags: [
        'a',
        'x',
        'b',
      ],
    })
    expect(state.sessions).toEqual({
      s1: { turn: 2 },
      s2: { turn: 1 },
    })
    expect(state.receipts?.r1).toEqual({
      digest: 'd',
      value: { ok: true },
    })
    expect(state.undone).toEqual({ 'fact-1': 'fact-6' })
    expect(state.inscriptions).toHaveLength(1)
    expect(state.moves).toHaveLength(1)
  },
)

interface LoggedItem {
  task: string
  summary: string
}

test(
  'an array that lost items from its middle and gained items at its end is written as small splices that rebuild it',
  () => {
    const before: LoggedItem[] = []

    for (let index = 0; index < 500; index += 1) {
      before.push({
        task: `task-${index}`,
        summary: `A summary that takes room in the log for item ${index}`,
      })
    }

    const removed = new Set(['task-300'])

    for (let index = 100; index < 130; index += 1) {
      removed.add(`task-${index}`)
    }

    const after = [
      ...before.filter(item => !removed.has(item.task)),
      {
        task: 'task-new',
        summary: 'A new one',
      },
    ]

    const changes = nativeChanges({
      before: { list: before },
      after: { list: after },
    })
    expect(changes.length).toBe(3)
    expect(JSON.stringify(changes).length).toBeLessThan(500)
    const rebuilt = reduceNative({
      state: { fields: { list: before } } as unknown as NativeState,
      entry: {
        n: 1,
        at: '2026-12-22T00:00:00.000Z',
        by: 'owner',
        t: 'say',
        id: 'fact-1',
        change: changes.map(change => ({
          ...change,
          path: [
            'fields',
            ...change.path,
          ],
        })),
      } as unknown as LogEntry,
      id: 'scope',
    })
    expect((rebuilt.fields as { list: unknown[] }).list).toEqual(after)
  },
)

test(
  'numeric path steps update existing array items without mutating state and reject invalid paths',
  () => {
    const state = {
      fields: {
        list: [
          { text: 'first' },
          { text: 'second' },
        ],
      },
    } as unknown as NativeState
    deepFreeze({ value: state })
    const apply = ({ path }: { path: (string | number)[] }) => reduceNative({
      state,
      entry: fact({
        n: 1,
        change: [
          {
            path,
            value: 'updated',
          },
        ],
      }),
      id: 'scope',
    })

    const updated = apply({
      path: [
        'fields',
        'list',
        0,
        'text',
      ],
    })
    expect((updated.fields as { list: { text: string }[] }).list).toEqual([
      { text: 'updated' },
      { text: 'second' },
    ])
    expect((state.fields as { list: { text: string }[] }).list[0]?.text).toBe('first')

    const changed = reduceNative({
      state,
      entry: fact({
        n: 2,
        change: [
          {
            path: [
              'fields',
              'list',
              0,
              'text',
            ],
            remove: true,
          },
          {
            path: [
              'fields',
              'list',
              1,
              'text',
            ],
            value: 'changed',
          },
        ],
      }),
      id: 'scope',
    })
    expect((changed.fields as { list: unknown[] }).list).toEqual([
      {},
      { text: 'changed' },
    ])
    expect((state.fields as { list: { text: string }[] }).list).toEqual([
      { text: 'first' },
      { text: 'second' },
    ])

    for (const path of [
      [
        0,
        'text',
      ],
      [
        'fields',
        'list',
        0,
      ],
      [
        'fields',
        'list',
        -1,
        'text',
      ],
      [
        'fields',
        'list',
        2,
        'text',
      ],
      [
        'fields',
        'list',
        0.5,
        'text',
      ],
      [
        'fields',
        'missing',
        0,
        'text',
      ],
      [
        'fields',
        'list',
        0,
        'text',
        0,
        'value',
      ],
    ]) {
      expect(() => apply({ path })).toThrow('native change')
    }
  },
)

test(
  'an item changed in place writes only its changed fields, an item removed as another is added stays a splice, an append or a replaced word is one change, and all rebuild the array',
  () => {
    const message = ({ id }: { id: string }) => ({
      id,
      text: `The owner's words in message ${id}`,
      quotaWaiting: true,
    })
    const before = [
      message({ id: 'a' }),
      message({ id: 'b' }),
      message({ id: 'c' }),
    ]

    const record = ({
      from = before,
      after,
    }: {
      from?: unknown[]
      after: unknown[]
    }) => {
      const changes = nativeChanges({
        before: { list: from },
        after: { list: after },
      }).map(change => ({
        ...change,
        path: [
          'fields',
          ...change.path,
        ],
      }))
      const rebuilt = reduceNative({
        state: { fields: { list: from } } as unknown as NativeState,
        entry: fact({
          n: 1,
          change: changes,
        }),
        id: 'scope',
      })
      expect((rebuilt.fields as { list: unknown[] }).list).toEqual(after)

      return changes
    }

    expect(JSON.stringify(record({
      after: [
        before[0]!,
        {
          id: 'b',
          text: before[1]!.text,
          received: '2026-12-23T00:00:00.000Z',
        },
        before[2]!,
      ],
    }))).not.toContain('words')
    expect(record({
      after: [
        before[0]!,
        before[2]!,
        message({ id: 'd' }),
      ],
    }).every(change => change.splice)).toBe(true)

    for (const {
      after,
      splice,
    } of [
        {
          after: [
            'a',
            'b',
            'c',
            'd',
          ],
          splice: {
            at: 3,
            remove: 0,
            values: ['d'],
          },
        },
        {
          after: [
            'a',
            'x',
            'c',
          ],
          splice: {
            at: 1,
            remove: 1,
            values: ['x'],
          },
        },
      ]) {
      const changes = record({
        from: [
          'a',
          'b',
          'c',
        ],
        after,
      })
      expect(changes).toHaveLength(1)
      expect(changes[0]?.splice).toEqual(splice)
    }
  },
)
