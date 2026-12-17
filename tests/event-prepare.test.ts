import { beforeAll, expect, test, vi } from 'vitest'
import { prepareEvents } from '#core/event-log.ts'
import { withWriter } from '#core/writer.ts'
import { base } from '#core/command-meta.ts'
import { titanConfig } from '#titan/config.ts'
import { startOthrys, type Othrys } from './setup/othrys.ts'

const turns = vi.hoisted(() => ({ yielded: 0 }))

vi.mock(
  'node:timers/promises',
  async () => {
    const original = await vi.importActual<typeof import('node:timers/promises')>('node:timers/promises')

    return {
      ...original,
      // eslint-disable-next-line othrys/object-params -- Node owns the timer signature.
      setImmediate: (...args: Parameters<typeof original.setImmediate>) => {
        turns.yielded += 1

        return original.setImmediate(...args)
      },
    }
  },
)

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

test(
  'indexing a long event history yields to a busy loop by time, not once per batch of rows',
  async () => {
    const titan = await othrys.titan()
    await withWriter({
      titanId: titan.id,
      fn: ({ writer }) => {
        for (let count = 0; count < 3000; count += 1) {
          writer.append({
            event: {
              ...base({
                state: writer.state,
                meta: {
                  id: `history-${count}`,
                  at: new Date().toISOString(),
                  actor: 'web',
                },
                cardId: '$all',
              }),
              type: 'titan.configured',
              data: {
                ...titanConfig({
                  state: writer.state,
                  id: titan.id,
                }),
                name: `history-${count}`,
              },
            },
          })
        }
      },
    })
    turns.yielded = 0
    await prepareEvents({ titanId: titan.id })

    expect(turns.yielded).toBeLessThan(10)
  },
)
