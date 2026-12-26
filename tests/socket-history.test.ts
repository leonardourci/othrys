// Runs for: apps/server/app, apps/server/connection, apps/server/store
import { expect, test } from 'vitest'
import { createSocketHistory } from '#connection/socket-history.ts'

test(
  'a reconnect gets every retained change in order, until the byte or count limit drops one, and an omitted large change still advances the cursor',
  () => {
    const history = createSocketHistory<string>({
      epoch: 'bounded',
      byteLimit: 6,
      measure: ({ frame }) => frame.value.length,
    })
    const initial = history.cursor()
    const first = history.append({ value: 'one' })
    const second = history.append({ value: 'two' })
    history.append({ value: 'six' })
    expect(history.since({ cursor: initial })).toBeUndefined()
    expect(history.since({ cursor: first })?.map(frame => frame.value)).toEqual([
      'two',
      'six',
    ])
    const omitted = history.append({ value: 'too large' })
    expect(omitted.seq).toBe(second.seq + 2)
    expect(history.since({ cursor: second })).toBeUndefined()
    expect(history.since({ cursor: omitted })).toEqual([])
    history.append({ value: 'new' })
    expect(history.since({ cursor: omitted })?.map(frame => frame.value)).toEqual(['new'])

    const counted = createSocketHistory<string>({
      epoch: 'counted',
      limit: 2,
    })
    const start = counted.cursor()
    counted.append({ value: 'first' })
    counted.append({ value: 'second' })
    expect(counted.since({ cursor: start })?.map(frame => frame.value)).toEqual([
      'first',
      'second',
    ])
    expect(counted.since({ cursor: counted.cursor() })).toEqual([])
    counted.append({ value: 'third' })
    expect(counted.since({ cursor: start })).toBeUndefined()
  },
)

test(
  'a different daemon or invalid cursor requires a fresh home snapshot',
  () => {
    const history = createSocketHistory({ epoch: 'daemon-two' })
    history.append({ value: 'saved' })

    for (const cursor of [
      {
        epoch: 'daemon-one',
        seq: 1,
      },
      {
        epoch: 'daemon-two',
        seq: -1,
      },
      {
        epoch: 'daemon-two',
        seq: 2,
      },
      {
        epoch: 'daemon-two',
        seq: 0.5,
      },
    ]) {
      expect(history.since({ cursor })).toBeUndefined()
    }

    expect(history.since({})).toBeUndefined()
  },
)

test(
  'published values and replay replies cannot change retained home history',
  () => {
    const history = createSocketHistory<{ title: string }>({ epoch: 'daemon' })
    const value = { title: 'Saved owner words' }
    const initial = history.cursor()
    expect(() => history.append({
      value: {
        get title(): string {
          throw new Error('Cannot read the change')
        },
      },
    })).toThrow('Cannot read the change')
    const published = history.append({ value })
    expect(published.seq).toBe(initial.seq + 1)
    value.title = 'Changed after publication'
    published.value.title = 'Changed by sender'
    const replay = history.since({ cursor: initial })!
    expect(replay[0]?.value.title).toBe('Saved owner words')
    replay[0]!.value.title = 'Changed by receiver'
    expect(history.since({ cursor: initial })?.[0]?.value.title).toBe('Saved owner words')
  },
)
