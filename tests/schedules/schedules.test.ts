// Runs for: apps/server/schedules, apps/server/cli/commands/schedule.ts
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { appendLog } from '#store/log.ts'
import { othrysHome, privateDir } from '#store/storage.ts'
import { startOthrys } from '../setup/othrys.ts'

const SCHEDULE = '11111111-1111-4111-8111-111111111111'
const RUN = '22222222-2222-4222-8222-222222222222'
const AT = '2026-12-28T03:00:00.000Z'

test(
  'schedule reads use the log across a restart and an older home needs no schedule folder',
  async () => {
    const app = await startOthrys()
    const titan = await app.titan()
    const root = join(
      othrysHome(),
      'schedules',
    )
    expect(existsSync(root)).toBe(false)
    expect(await titan.owner({ args: ['schedule'] })).toMatchObject({ schedules: [] })
    expect(existsSync(root)).toBe(false)
    const folder = join(
      root,
      `2026-12-28-0300--${SCHEDULE}`,
    )
    privateDir({ dir: folder })
    const path = join(
      folder,
      'schedule.log',
    )
    const schedule = {
      id: SCHEDULE,
      title: 'Review the guide',
      titanId: titan.id,
      enabled: true,
      action: {
        kind: 'reminder',
        text: 'Read the updated guide',
      },
      when: {
        kind: 'once',
        at: AT,
      },
    }
    let position = appendLog({
      path,
      after: {
        bytes: 0,
        n: 0,
      },
      entries: [
        {
          at: AT,
          by: 'owner',
          t: 'schedule.saved',
          id: 'create',
          schedule,
        },
      ],
    })
    writeFileSync(
      join(
        folder,
        'schedule.json',
      ),
      JSON.stringify({
        ...schedule,
        title: 'Stale cache',
      }),
    )
    const pending = {
      id: RUN,
      scheduleId: SCHEDULE,
      dueAt: AT,
      recordedAt: AT,
      late: false,
      status: 'pending',
    }
    position = appendLog({
      path,
      after: position,
      entries: [
        {
          at: AT,
          by: 'daemon',
          t: 'schedule.run',
          id: 'prepare',
          run: pending,
        },
        {
          at: AT,
          by: 'daemon',
          t: 'schedule.run',
          id: 'notify',
          run: {
            ...pending,
            status: 'due',
            notification: 'queued',
          },
        },
      ],
    })
    const expected = {
      schedule,
      runs: [
        {
          ...pending,
          status: 'due',
          notification: 'queued',
        },
      ],
    }
    expect(await titan.owner({
      args: [
        'schedule',
        '--id',
        SCHEDULE,
      ],
    })).toEqual(expected)
    await app.restart({ restored: titan })
    expect(await titan.owner({
      args: [
        'schedule',
        '--id',
        SCHEDULE,
      ],
    })).toEqual(expected)
    const other = await app.titan()
    expect(await other.owner({ args: ['schedule'] })).toMatchObject({ schedules: [] })
    position = appendLog({
      path,
      after: position,
      entries: [
        {
          at: AT,
          by: 'owner',
          t: 'schedule.saved',
          id: 'disable',
          schedule: {
            ...schedule,
            enabled: false,
            action: {
              kind: 'worker',
              instructions: 'Check the guide',
              level: 'medium',
            },
          },
        },
      ],
    })
    expect(await titan.owner({
      args: [
        'schedule',
        '--id',
        SCHEDULE,
      ],
    })).toMatchObject({
      schedule: {
        enabled: false,
        action: {
          kind: 'worker',
          instructions: 'Check the guide',
          level: 'medium',
        },
      },
    })
    position = appendLog({
      path,
      after: position,
      entries: [
        {
          at: AT,
          by: 'owner',
          t: 'schedule.deleted',
          id: 'delete',
          scheduleId: SCHEDULE,
        },
      ],
    })
    expect(await titan.owner({ args: ['schedule'] })).toMatchObject({ schedules: [] })
    expect(await titan.ownerRefused({
      args: [
        'schedule',
        '--id',
        SCHEDULE,
      ],
    })).toMatchObject({ code: 'NOT_FOUND' })
    appendLog({
      path,
      after: position,
      entries: [
        {
          at: AT,
          by: 'owner',
          t: 'schedule.saved',
          id: 'wrong-folder',
          schedule: {
            ...schedule,
            id: '33333333-3333-4333-8333-333333333333',
          },
        },
      ],
    })
    expect(await titan.ownerRefused({ args: ['schedule'] })).toMatchObject({ code: 'SCHEDULE_LOG' })
  },
)
