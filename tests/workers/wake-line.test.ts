// Runs for: apps/server/accounts, apps/server/agents, apps/server/messages, apps/server/workers
import { expect, test } from 'vitest'
import { createWakeLine, WAKE_ORDER } from '#workers/wake-line.ts'
import { useFakeClock } from '../setup/clock.ts'

test(
  'a task that joins the waiting line leaves time for a message to go first, also while others already wait there',
  () => {
    const clock = useFakeClock()
    const line = createWakeLine({ retry: () => {} })
    const mayGo = ({
      id,
      order,
    }: Parameters<typeof line.mayWake>[0]) => line.mayWake({
      id,
      order,
    })
    const task = {
      id: 'joins now',
      order: WAKE_ORDER.onlyAccount,
    }
    const message = {
      id: 'written to',
      order: WAKE_ORDER.asked,
    }
    expect(mayGo({
      id: 'waits already',
      order: WAKE_ORDER.rest,
    })).toBe(false)
    clock.advance({ ms: 1000 })
    expect(mayGo(task)).toBe(false)
    expect(mayGo(message)).toBe(false)
    clock.advance({ ms: 1000 })
    expect(mayGo(task)).toBe(false)
    expect(mayGo(message)).toBe(true)
  },
)
