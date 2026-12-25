// Runs for: apps/server/accounts, apps/server/agents, apps/server/app, apps/server/connection, apps/server/messages, apps/server/store, apps/server/workers
import { quietNativeWatch } from '../setup/watch.ts'
import { watchPath } from '#store/watch.ts'
import { workerLogPollMs } from '#messages/worker-log.ts'
import type { Card } from '#tasks/model.ts'
import { writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { until } from '../setup/othrys.ts'

test(
  'a failed file notification is reconciled without another write',
  async () => {
    const path = join(
      process.env.TMPDIR!,
      'reconciled-file',
    )
    let failNext = false
    let observed: string | undefined
    writeFileSync(
      path,
      'before append',
    )
    const native = quietNativeWatch({ root: path })
    const watcher = watchPath({
      path,
      interval: 20,
      poll: true,
      changed: () => {
        if (failNext) {
          failNext = false
          throw new Error('writer temporarily unavailable')
        }

        observed = readFileSync(
          path,
          'utf8',
        )
      },
    })

    try {
      writeFileSync(
        path,
        'one append',
      )
      await until({
        what: 'the first write to be observed without a native notification',
        check: () => observed === 'one append',
      })
      observed = undefined
      failNext = true
      native.change({ path })
      await until({
        what: 'the unchanged file to be reconciled',
        check: () => observed === 'one append',
      })
    } finally {
      watcher.close()
    }
  },
)

test(
  'closing a watcher cancels notifications already queued for its subscriber',
  async () => {
    const path = join(
      process.env.TMPDIR!,
      'closed-watcher',
    )
    writeFileSync(
      path,
      '',
    )
    let notifications = 0
    const watcher = watchPath({
      path,
      changed: () => {
        notifications += 1
      },
    })
    watcher.reconcile()
    watcher.close()
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(notifications).toBe(0)
  },
)

test(
  'a done or cancelled task is no longer polled fast, while a task whose turn just ended still is',
  () => {
    const card = {
      agent: {
        provider: 'claude-code',
        sessionId: 'turn',
      },
      sessionIds: [],
    } as unknown as Card
    const polled = ({
      activity,
      outcome,
    }: {
      activity?: Card['activity']
      outcome?: 'done' | 'cancelled'
    }) => workerLogPollMs({
      card: {
        ...card,
        activity,
        ...(outcome ? { outcome: { state: outcome } as Card['outcome'] } : {}),
      },
      sessions: {},
    })

    const working = polled({ activity: 'working' })
    expect(polled({ activity: 'finished' })).toBe(working)

    for (const settled of [
      {
        activity: 'finished',
        outcome: 'done',
      },
      {
        activity: 'finished',
        outcome: 'cancelled',
      },
      { activity: 'ended' },
      {},
    ] as const) {
      expect(polled(settled)).toBeGreaterThan(working)
    }
  },
)
