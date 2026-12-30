// Runs for: apps/server/accounts, apps/server/tasks, apps/server/workers, apps/server/messages, apps/server/cli, apps/server/schedules
import { useFakeClock } from '../setup/clock.ts'
import { randomUUID } from 'node:crypto'
import { beforeAll, beforeEach, expect, test } from 'vitest'
import { loadTitan } from '#store/store.ts'
import { startScheduledWorker } from '#schedules/clock.ts'
import { editSettings } from '../setup/settings-file.ts'
import { readSchedules } from '#schedules/read.ts'
import { startOthrys, type Othrys } from '../setup/othrys.ts'

let app: Othrys
beforeAll(async () => {
  app = await startOthrys()
  editSettings({
    change: ({ document }) => {
      document.dispatch.levels!.premium = {
        effort: 'high',
        models: [
          {
            harness: 'codex',
            model: 'gpt-5.6-sol',
          },
        ],
      }
    },
  })
})

beforeEach(() => {
  useFakeClock({
    now: '2026-12-30T12:00:00Z',
    dateOnly: true,
  })
})

const WORDS = 'Use premium for this worker and its schedule'

test(
  'agents need an exact saved owner quote to create, start or move a premium worker',
  async () => {
    const titan = await app.titan()
    const session = await titan.chat({ text: WORDS })
    const messages = loadTitan({ titanId: titan.id }).state.titanMessages!
    const message = messages.find(entry => entry.text === WORDS)!.id
    const quote = [
      '--ask',
      WORDS,
      '--message',
      message,
    ]
    await titan.owner({
      args: [
        'task',
        'create',
        '--key',
        'pending',
        '--title',
        'Pending',
        '--no-start',
      ],
    })
    const commands = [
      [
        'task',
        'create',
        '--key',
        'premium',
        '--title',
        'Premium',
        '--level',
        'premium',
      ],
      [
        'task',
        'start',
        'pending',
        '--level',
        'premium',
      ],
      [
        'task',
        'start',
        'pending',
        '--harness',
        'codex',
        '--model',
        'gpt-5.6-sol',
      ],
      [
        'send',
        '--task',
        'pending',
        '--about',
        'update',
        '--harness',
        'codex',
        '--model',
        'gpt-5.6-sol',
        '--text',
        'Continue',
      ],
      [
        'task',
        'send',
        'pending',
        '--about',
        'update',
        '--harness',
        'codex',
        '--model',
        'gpt-5.6-sol',
        '--text',
        'Continue',
      ],
      [
        'task',
        'create',
        '--key',
        'started',
        '--title',
        'Started',
        '--start',
        '--harness',
        'codex',
        '--model',
        'gpt-5.6-sol',
      ],
    ]

    for (const actor of [
      'titan',
      'helper:test',
      'worker:test',
      'agent:tool',
    ]) {
      const agent = titan.as({
        session,
        env: {
          ...session.env,
          OTHRYS_ACTOR: actor,
        },
      })

      for (const args of commands) {
        const denied = await agent.refused({
          args: [
            ...args,
            '--actor',
            'web',
          ],
        })
        expect(denied.code).toBe('VALIDATION_ERROR')
        expect(denied.error).toContain('--ask')
        expect((await agent.refused({
          args: [
            ...args,
            '--ask',
            'invented words',
            '--message',
            message,
          ],
        })).code).toBe('ASK_SOURCE_MISMATCH')
        expect((await agent.refused({
          args: [
            ...args,
            '--ask',
            WORDS,
            '--message',
            'missing',
          ],
        })).code).toBe('ASK_SOURCE_MISMATCH')
      }
    }

    expect(Object.values(loadTitan({ titanId: titan.id }).state.cards).some(card => card.key === 'premium')).toBe(false)
    const allowed = await titan.as({ session }).run({
      args: [
        ...commands[0]!,
        ...quote,
      ],
    })
    expect(allowed.launch).toBe('started')
    await titan.as({ session }).run({
      args: [
        ...commands[1]!,
        ...quote,
      ],
    })
    const pending = Object.values(loadTitan({ titanId: titan.id }).state.cards).find(card => card.key === 'pending')!
    expect(pending.sessionIds?.length).toBeGreaterThan(0)
    const moved = await titan.as({ session }).run({
      args: [
        ...commands[3]!,
        ...quote,
      ],
    })
    expect(moved.reply).toBeDefined()
  },
)

test(
  'a quote attributed to a local agent cannot authorize premium',
  async () => {
    const titan = await app.titan()
    const session = await titan.chat({ text: 'Hello' })
    await titan.owner({
      args: [
        'send',
        '--actor',
        'agent:tool',
        '--text',
        WORDS,
      ],
    })
    const messages = loadTitan({ titanId: titan.id }).state.titanMessages!
    const message = messages.find(entry => entry.text === WORDS)!.id
    expect((await titan.as({ session }).refused({
      args: [
        'task',
        'create',
        '--key',
        'forged',
        '--title',
        'Forged',
        '--level',
        'premium',
        '--ask',
        WORDS,
        '--message',
        message,
      ],
    })).code).toBe('VALIDATION_ERROR')
  },
)

test(
  'premium schedules need the saved quote on agent saves and edits; owner saves run without one',
  async () => {
    const titan = await app.titan()
    const session = await titan.chat({ text: WORDS })
    const messages = loadTitan({ titanId: titan.id }).state.titanMessages!
    const message = messages.find(entry => entry.text === WORDS)!.id
    const agent = titan.as({ session })
    const id = randomUUID()
    const schedule = {
      title: 'Premium review',
      enabled: true,
      when: {
        kind: 'once',
        at: '2026-12-30T13:00:00.000Z',
      },
      action: {
        kind: 'worker',
        instructions: 'Review this',
        level: 'premium',
      },
    }
    const args = [
      'schedule',
      '--id',
      id,
      '--save',
      JSON.stringify(schedule),
    ]
    expect((await agent.refused({ args })).code).toBe('VALIDATION_ERROR')
    expect(readSchedules().some(saved => saved.id === id)).toBe(false)
    await agent.run({
      args: [
        ...args,
        '--ask',
        WORDS,
        '--message',
        message,
      ],
    })
    await agent.run({
      args: [
        'schedule',
        '--id',
        id,
        '--change',
        JSON.stringify({ title: 'Changed' }),
      ],
    })
    await agent.run({
      args: [
        'schedule',
        '--id',
        id,
        '--enabled',
        'off',
      ],
    })
    expect(readSchedules().find(saved => saved.id === id)!.schedule!.enabled).toBe(false)
    const changes = [
      [
        '--enabled',
        'on',
      ],
      [
        '--change',
        JSON.stringify({
          when: {
            kind: 'once',
            at: '2026-12-30T14:00:00.000Z',
          },
        }),
      ],
      [
        '--change',
        JSON.stringify({
          action: {
            ...schedule.action,
            instructions: 'Another review',
          },
        }),
      ],
    ]

    for (const change of changes) {
      expect((await agent.refused({
        args: [
          'schedule',
          '--id',
          id,
          ...change,
        ],
      })).code).toBe('VALIDATION_ERROR')
    }

    await agent.run({
      args: [
        'schedule',
        '--id',
        id,
        '--enabled',
        'on',
        '--ask',
        WORDS,
        '--message',
        message,
      ],
    })
    expect(readSchedules().find(saved => saved.id === id)!.schedule!.enabled).toBe(true)
    const destination = await app.titan()
    await agent.run({
      args: [
        'schedule',
        '--id',
        id,
        '--move-to',
        destination.id,
      ],
    })
    expect(readSchedules().find(saved => saved.id === id)!.schedule!.titanId).toBe(destination.id)
    await destination.as({ session }).run({
      args: [
        'schedule',
        '--id',
        id,
        '--delete',
      ],
    })
    const ownerId = randomUUID()
    await titan.owner({
      args: [
        'schedule',
        '--id',
        ownerId,
        '--save',
        JSON.stringify(schedule),
      ],
    })
    const ownerSchedule = readSchedules().find(saved => saved.id === ownerId)!.schedule!
    expect(ownerSchedule.action).toEqual(schedule.action)
    const taskId = `task-${randomUUID()}`
    const at = '2026-12-30T12:00:00.000Z'
    await startScheduledWorker({
      schedule: ownerSchedule,
      run: {
        id: randomUUID(),
        scheduleId: ownerId,
        dueAt: at,
        recordedAt: at,
        late: false,
        status: 'pending',
        taskId,
      },
    })
    expect(loadTitan({ titanId: titan.id }).state.cards[taskId]?.agent).toBeDefined()
    await titan.owner({
      args: [
        'schedule',
        '--id',
        ownerId,
        '--delete',
      ],
    })
  },
)

test(
  'owner premium starts and agent nonpremium starts need no quote',
  async () => {
    const titan = await app.titan()
    const session = await titan.chat({ text: 'Hello' })
    const owner = await titan.owner({
      args: [
        'task',
        'create',
        '--key',
        'owner-premium',
        '--title',
        'Owner premium',
        '--level',
        'premium',
      ],
    })
    expect(owner.launch).toBe('started')
    const regular = await titan.as({ session }).run({
      args: [
        'task',
        'create',
        '--key',
        'regular',
        '--title',
        'Regular',
        '--level',
        'simple',
      ],
    })
    expect(regular.launch).toBe('started')
  },
)

test(
  'an agent sending only an effort to an owner-started premium worker needs no quote',
  async () => {
    const titan = await app.titan()
    const session = await titan.chat({ text: 'Hello' })
    const owner = await titan.owner({
      args: [
        'task',
        'create',
        '--key',
        'owner-effort',
        '--title',
        'Owner effort',
        '--level',
        'premium',
      ],
    })
    expect(owner.launch).toBe('started')
    const sent = await titan.as({ session }).run({
      args: [
        'send',
        '--task',
        'owner-effort',
        '--about',
        'update',
        '--harness',
        'codex',
        '--effort',
        'high',
        '--text',
        'Continue',
      ],
    })
    expect(sent.reply).toBeDefined()
  },
)

test(
  'an agent restoring a deleted premium schedule needs the saved quote',
  async () => {
    const titan = await app.titan()
    const session = await titan.chat({ text: WORDS })
    const messages = loadTitan({ titanId: titan.id }).state.titanMessages!
    const message = messages.find(entry => entry.text === WORDS)!.id
    const agent = titan.as({ session })
    const id = randomUUID()
    const save = [
      'schedule',
      '--id',
      id,
      '--save',
      JSON.stringify({
        title: 'Restored review',
        enabled: true,
        when: {
          kind: 'once',
          at: '2026-12-30T13:00:00.000Z',
        },
        action: {
          kind: 'worker',
          instructions: 'Review this',
          level: 'premium',
        },
      }),
    ]
    const quote = [
      '--ask',
      WORDS,
      '--message',
      message,
    ]
    await titan.owner({ args: save })
    await agent.run({
      args: [
        'schedule',
        '--id',
        id,
        '--delete',
      ],
    })
    expect((await agent.refused({ args: save })).code).toBe('VALIDATION_ERROR')
    await agent.run({
      args: [
        ...save,
        ...quote,
      ],
    })
    expect(readSchedules().some(saved => saved.id === id)).toBe(true)
    await titan.owner({
      args: [
        'schedule',
        '--id',
        id,
        '--delete',
      ],
    })
  },
)

test(
  'agents cannot schedule a premium model by name or change a regular schedule to premium',
  async () => {
    const titan = await app.titan()
    const session = await titan.chat({ text: WORDS })
    const agent = titan.as({ session })
    const id = randomUUID()
    const schedule = {
      title: 'Review',
      enabled: true,
      when: {
        kind: 'once',
        at: '2026-12-30T13:00:00.000Z',
      },
      action: {
        kind: 'worker',
        instructions: 'Review',
        agent: {
          harness: 'codex',
          model: 'gpt-5.6-sol',
        },
      },
    }
    expect((await agent.refused({
      args: [
        'schedule',
        '--id',
        id,
        '--save',
        JSON.stringify(schedule),
      ],
    })).code).toBe('VALIDATION_ERROR')
    await agent.run({
      args: [
        'schedule',
        '--id',
        id,
        '--save',
        JSON.stringify({
          ...schedule,
          action: {
            kind: 'worker',
            instructions: 'Review',
            level: 'simple',
          },
        }),
      ],
    })
    expect((await agent.refused({
      args: [
        'schedule',
        '--id',
        id,
        '--change',
        JSON.stringify({ action: schedule.action }),
      ],
    })).code).toBe('VALIDATION_ERROR')
    expect(readSchedules().find(saved => saved.id === id)!.schedule!.action).toEqual({
      kind: 'worker',
      instructions: 'Review',
      level: 'simple',
    })
    await titan.owner({
      args: [
        'schedule',
        '--id',
        id,
        '--delete',
      ],
    })
  },
)
