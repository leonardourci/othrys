import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, onTestFinished, test } from 'vitest'
import { loadTitan } from '#core/store.ts'
import { readEvents } from '#core/event-log.ts'
import { legacyTaskPause } from './setup/legacy.ts'
import { taskFolder } from './setup/task-folder.ts'
import { othrys, startOthrys, until, type Othrys } from './setup/othrys.ts'

let app: Othrys
beforeAll(async () => {
  app = await startOthrys()
})

test(
  'a paused card refuses starts after restart and resumes independently of its Titan',
  async () => {
    const titan = await app.titan()
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'paused',
        '--title',
        'Paused work',
        '--folder',
        titan.folder({ name: 'paused' }),
      ],
    })
    await titan.owner({
      args: [
        'pause',
        '--task',
        'paused',
      ],
    })
    expect((await titan.task({ key: 'paused' })).pause).toMatchObject({ actor: 'cli' })
    await app.restart({ restored: { id: titan.id } })
    expect((await titan.ownerRefused({
      args: [
        'task',
        'start',
        'paused',
      ],
    })).code).toBe('PAUSED')
    await titan.owner({ args: ['pause'] })
    await titan.owner({
      args: [
        'resume',
        '--task',
        'paused',
      ],
    })
    expect((await titan.ownerRefused({
      args: [
        'task',
        'start',
        'paused',
      ],
    })).code).toBe('PAUSED')
    await titan.owner({ args: ['resume'] })
    expect((await titan.owner({
      args: [
        'task',
        'start',
        'paused',
      ],
    })).agent.host).toBe('othrys')
  },
)

test.each([
  { paused: true },
  { paused: false },
])(
  'legacy hold/release history ending paused=$paused survives an upgrade',
  async ({ paused }) => {
    const titan = await app.titan()
    await titan.owner({
      args: [
        'task',
        'create',
        '--hold',
        '--key',
        'legacy',
        '--title',
        'Held work',
        '--folder',
        titan.folder({ name: 'legacy' }),
      ],
    })
    const legacy = await titan.task({ key: 'legacy' })
    await titan.owner({
      args: [
        'resume',
        '--task',
        'legacy',
      ],
    })
    await titan.owner({
      args: [
        'pause',
        '--task',
        'legacy',
        '--reason',
        'Paused by owner',
      ],
    })

    if (!paused) {
      await titan.owner({
        args: [
          'resume',
          '--task',
          'legacy',
        ],
      })
    }

    let oldLog = ''
    await app.restart({
      restored: { id: titan.id },
      whileStopped: async () => {
        oldLog = await legacyTaskPause({
          task: legacy.id,
          titan: titan.id,
        })
      },
    })
    const folder = taskFolder({ task: legacy.id })
    expect(readFileSync(
      join(
        folder,
        'task.log',
      ),
      'utf8',
    ).startsWith(oldLog)).toBe(true)
    expect(Boolean((await titan.task({ key: 'legacy' })).pause)).toBe(paused)
    expect(readEvents({
      titanId: titan.id,
      cardId: legacy.id,
      types: [
        'task.held',
        'task.released',
      ],
    })
      .map(event => event.type)).toEqual([
      'task.released',
      'task.held',
      ...paused ? [] : ['task.released'],
    ])

    if (paused) {
      expect((await titan.ownerRefused({
        args: [
          'task',
          'start',
          'legacy',
        ],
      })).code).toBe('PAUSED')
    }

    await app.restart({ restored: { id: titan.id } })
    expect(Boolean((await titan.task({ key: 'legacy' })).pause)).toBe(paused)
    await titan.owner({
      args: [
        'resume',
        '--task',
        'legacy',
      ],
    })
    await app.restart({ restored: { id: titan.id } })
    expect((await titan.task({ key: 'legacy' })).pause).toBeUndefined()
    expect((await titan.owner({
      args: [
        'task',
        'start',
        'legacy',
      ],
    })).agent.host).toBe('othrys')
  },
)

test.each([
  { harness: 'claude' },
  { harness: 'codex' },
] as const)(
  'pausing interrupts a running $harness worker, keeps it stopped over restart and resumes it once',
  async ({ harness }) => {
    const titan = await app.titan()
    const folder = titan.folder({ name: 'interrupted' })
    const provider = app[harness]
    provider.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Hold this fake worker'),
      hold: true,
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--harness',
        harness,
        '--key',
        'interrupted',
        '--title',
        'Interrupted worker',
        '--brief',
        'Hold this fake worker',
        '--folder',
        folder,
      ],
    })
    const original = await titan.agent({ cwd: folder })
    const otherFolder = titan.folder({ name: 'unrelated-worker' })
    const otherTurn = provider.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Continue unrelated work'),
      hold: true,
    })
    onTestFinished(() => otherTurn.release())
    await titan.owner({
      args: [
        'task',
        'create',
        '--harness',
        harness,
        '--key',
        'unrelated',
        '--title',
        'Unrelated worker',
        '--brief',
        'Continue unrelated work',
        '--folder',
        otherFolder,
      ],
    })
    const unrelated = await titan.agent({ cwd: otherFolder })
    await until({
      what: 'the worker to take its first input',
      check: () => original.received.length > 0 && unrelated.received.length > 0,
    })
    await titan.owner({
      args: [
        'pause',
        '--task',
        'interrupted',
        '--event-id',
        'pause-once',
      ],
    })
    await until({
      what: 'the paused worker to close',
      check: () => original.closed,
    })
    expect(unrelated.closed).toBe(false)
    await app.restart({ restored: { id: titan.id } })
    expect(provider.sessions.filter(session => session.cwd === folder)).toHaveLength(1)
    await titan.owner({
      args: [
        'resume',
        '--task',
        'interrupted',
      ],
    })
    await until({
      what: 'the interrupted worker to receive one resumption',
      check: () => {
        const messages = provider.sessions.filter(session => session.cwd === folder)
          .flatMap(session => session.received)

        return messages.filter(text => text.includes('Resumed after a pause')).length === 1
      },
    })
    const resumed = await titan.agent({ cwd: folder })
    await titan.owner({
      args: [
        'pause',
        '--task',
        'interrupted',
        '--event-id',
        'pause-once',
      ],
    })
    expect(resumed.closed).toBe(false)
    expect((await titan.task({ key: 'interrupted' })).pause).toBeUndefined()
  },
)

test(
  'a project pause applies to every Titan using it and stays independent of card pauses',
  async () => {
    const first = await app.titan()
    const second = await app.titan()
    const folder = first.folder({ name: 'shared-pause' })
    await first.owner({
      args: [
        'project',
        'add',
        folder,
      ],
    })
    await second.owner({
      args: [
        'project',
        'add',
        folder,
      ],
    })

    for (const titan of [
      first,
      second,
    ]) {
      await titan.owner({
        args: [
          'task',
          'create',
          '--no-start',
          '--key',
          'project-work',
          '--title',
          'Shared work',
          '--project',
          'shared-pause',
        ],
      })
    }

    await second.owner({
      args: [
        'pause',
        '--task',
        'project-work',
      ],
    })
    await first.owner({
      args: [
        'pause',
        '--project',
        'shared-pause',
      ],
    })

    for (const titan of [
      first,
      second,
    ]) {
      expect((await titan.ownerRefused({
        args: [
          'task',
          'start',
          'project-work',
        ],
      })).code).toBe('PAUSED')
    }

    await first.owner({
      args: [
        'resume',
        '--project',
        'shared-pause',
      ],
    })
    expect((await second.ownerRefused({
      args: [
        'task',
        'start',
        'project-work',
      ],
    })).code).toBe('PAUSED')
  },
)

test(
  'offline checks follow parent pauses, resume tombstones and a moved task',
  async () => {
    const titan = await app.titan()

    for (const name of [
      'offline-one',
      'offline-two',
    ]) {
      await titan.owner({
        args: [
          'project',
          'add',
          titan.folder({ name }),
        ],
      })
    }

    const created = await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'offline-check',
        '--title',
        'Offline check',
        '--project',
        'offline-one',
      ],
    })
    const task = created.card.id as string
    await titan.owner({
      args: [
        'pause',
        '--task',
        task,
        '--reason',
        'Card offline',
      ],
    })
    await titan.owner({
      args: [
        'pause',
        '--project',
        'offline-one',
        '--reason',
        'Project offline',
      ],
    })
    await titan.owner({
      args: [
        'pause',
        '--reason',
        'Titan offline',
      ],
    })

    const check = async ({ reason }: { reason?: string }) => {
      let saved: Awaited<ReturnType<typeof othrys>> | undefined
      await app.restart({
        restored: { id: titan.id },
        whileStopped: async () => {
          saved = await othrys({
            args: [
              'pause',
              '--task',
              task,
              '--check',
              '--json',
            ],
            env: { ...process.env },
          })
        },
      })
      expect(saved?.status).toBe(reason ? 3 : 0)
      expect(JSON.parse(saved!.stdout)).toEqual(reason
        ? {
          mayRun: false,
          reason,
        } : { mayRun: true })
    }

    await check({ reason: 'Titan offline' })
    await titan.owner({ args: ['resume'] })
    await check({ reason: 'Project offline' })
    await titan.owner({
      args: [
        'resume',
        '--project',
        'offline-one',
      ],
    })
    await check({ reason: 'Card offline' })
    await titan.owner({
      args: [
        'task',
        'project',
        task,
        '--project',
        'offline-two',
      ],
    })
    await check({ reason: 'Card offline' })
    await titan.owner({
      args: [
        'resume',
        '--task',
        task,
      ],
    })
    await check({})
    const missing = await othrys({
      args: [
        'pause',
        '--task',
        'task-missing',
        '--check',
        '--json',
      ],
      env: { ...process.env },
    })
    expect(missing.status).toBe(0)
    expect(JSON.parse(missing.stdout)).toEqual({ mayRun: true })
  },
)
test(
  'an agent pause saves the exact owner quote and rejects a substituted quote',
  async () => {
    const titan = await app.titan()
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'quoted',
        '--title',
        'Quoted pause',
      ],
    })
    const session = await titan.chat({ text: 'Pause the quoted card for review.' })
    const messages = await titan.owner({
      args: [
        'titan',
        'messages',
      ],
    })
    const source = messages.messages.findLast((message: { text: string }) => message.text === 'Pause the quoted card for review.')
    const agent = titan.as({ session })
    expect((await agent.refused({ args: ['pause'] })).code).toBe('VALIDATION_ERROR')
    expect((await agent.refused({
      args: [
        'pause',
        '--task',
        'quoted',
        '--ask',
        'A substituted request',
        '--message',
        source.id,
      ],
    })).code).toBe('VALIDATION_ERROR')
    expect((await titan.task({ key: 'quoted' })).pause).toBeUndefined()
    await agent.run({
      args: [
        'pause',
        '--task',
        'quoted',
        '--ask',
        'Pause the quoted card for review.',
        '--message',
        source.id,
      ],
    })
    expect((await titan.task({ key: 'quoted' })).pause.ask).toEqual({
      text: 'Pause the quoted card for review.',
      message: source.id,
    })
  },
)

test(
  'an owner message resumes stopped work once, queues behind a parent pause and leaves idle workers idle',
  async () => {
    const titan = await app.titan()
    const folder = titan.folder({ name: 'owner-resumes' })
    const idleFolder = titan.folder({ name: 'leave-idle' })
    app.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Keep this fake turn open'),
      hold: true,
      background: ['pause-job'],
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--key',
        'active',
        '--title',
        'Active work',
        '--brief',
        'Keep this fake turn open',
        '--folder',
        folder,
      ],
    })
    const active = await titan.agent({ cwd: folder })
    await until({
      what: 'active turn to start',
      check: () => active.received.length > 0,
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--key',
        'idle',
        '--title',
        'Idle work',
        '--folder',
        idleFolder,
      ],
    })
    const idle = await titan.agent({ cwd: idleFolder })
    await until({
      what: 'idle worker to finish',
      check: () => idle.answered === 1,
    })
    await titan.owner({
      args: [
        'pause',
        '--task',
        'active',
      ],
    })
    await titan.owner({ args: ['pause'] })
    await until({
      what: 'the stopped workers to close',
      check: () => active.closed && idle.closed,
    })
    const ownerTurn = app.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Continue with the saved result'),
      hold: true,
    })
    onTestFinished(() => ownerTurn.release())
    const queued = await titan.owner({
      args: [
        'task',
        'send',
        'active',
        '--text',
        'Continue with the saved result',
        '--harness',
        'claude',
        '--event-id',
        'queued-owner-resume',
      ],
    })
    expect(queued.state).toBe('queued')
    expect((await titan.task({ key: 'active' })).pause).toBeUndefined()
    expect(loadTitan({ titanId: titan.id }).state.pause).toBeDefined()
    await app.restart({ restored: { id: titan.id } })
    expect(app.claude.sessions.filter(session => session.cwd === folder)).toHaveLength(1)
    await titan.owner({
      args: [
        'send',
        '--text',
        'Resume the stopped work now',
      ],
    })
    const session = await until({
      what: 'Titan to receive the owner message and resume recap together',
      check: () => app.claude.sessions.findLast(session => session.env.OTHRYS_TITAN === titan.id
        && session.env.OTHRYS_ACTOR === 'titan'
        && session.received.some(text => text.includes('Resume the stopped work now'))),
    })
    await until({
      what: 'the queued owner message to reach its worker',
      check: () => app.claude.sessions.filter(session => session.cwd === folder)
        .some(session => session.received.some(text => text.includes('Continue with the saved result'))),
    })
    const messages = app.claude.sessions.filter(session => session.cwd === folder)
      .flatMap(session => session.received)
    expect(messages.filter(text => text.includes('Resumed after a pause'))).toHaveLength(1)
    expect(messages.filter(text => text.includes('Continue with the saved result')))
      .toEqual([expect.stringContaining('Resumed after a pause')])
    expect(messages.at(-1)).toContain('pause-job')
    expect(app.claude.sessions.filter(session => session.cwd === idleFolder)).toHaveLength(1)
    expect(session.received.filter(text => text.includes('Resume the stopped work now'))).toHaveLength(1)
    const ownerInput = session.received.find(text => text.includes('Resume the stopped work now'))
    expect(ownerInput).toContain('Work resumed.')
    ownerTurn.release()
    await until({
      what: 'the confirmed resumption to clear the interrupted work marker',
      check: () => {
        const state = loadTitan({ titanId: titan.id }).state

        return !state.cards[queued.task as string]?.interruptedWork
      },
    })
  },
)

test.each([
  { target: 'worker' },
  { target: 'Titan' },
] as const)(
  'old $target compaction inputs cannot resume a newer pause after restart',
  async ({ target }) => {
    const titan = await app.titan()
    const working = target === 'Titan' ? app.claude.plan({
      titan: titan.id,
      text: 'Read the compaction example',
      hold: true,
    }) : undefined
    onTestFinished(() => working?.release())
    const session = target === 'worker'
      ? (await titan.startTask({ key: 'compacting-pause' })).worker
      : await titan.chat({ text: 'Read the compaction example' })
    const task = target === 'worker' ? (await titan.task({ key: 'compacting-pause' })).id : '$titan'
    const send = ({ text }: { text: string }) => titan.owner({
      args: target === 'worker' ? [
        'reply',
        task,
        '--text',
        text,
      ] : [
        'send',
        '--text',
        text,
      ],
    })
    const compact = app.claude.plan({
      titan: titan.id,
      text: '/compact',
      compacting: true,
      hold: true,
    })
    onTestFinished(() => compact.release())
    await send({ text: '/compact' })

    if (target === 'worker') {
      await until({
        what: 'the fake compaction to run',
        check: () => loadTitan({ titanId: titan.id }).state.cards[task]?.compaction?.operations.some(operation => operation.state === 'running'),
      })
    }

    const held = await send({ text: 'This message predates the pause' })
    const input = target === 'worker' ? held.reply.reply : held.message
    working?.release()
    await until({
      what: 'the old message to wait for compaction',
      check: () => loadTitan({ titanId: titan.id }).state.cards[task]?.compaction?.inputs
        .some(queued => queued.id === input),
    })
    await titan.owner({
      args: target === 'worker' ? [
        'pause',
        '--task',
        task,
      ] : ['pause'],
    })
    await until({
      what: 'the paused compaction session to close',
      check: () => session.closed,
    })
    await app.restart({ restored: { id: titan.id } })
    const state = loadTitan({ titanId: titan.id }).state
    expect(target === 'worker' ? state.cards[task]?.pause : state.pause).toBeDefined()
    const received = () => app.claude.sessions.filter(known => known.cwd === session.cwd)
      .flatMap(known => known.received)
    expect(received().filter(text => text.includes('This message predates the pause'))).toHaveLength(0)
    await titan.owner({
      args: target === 'worker' ? [
        'resume',
        '--task',
        task,
      ] : ['resume'],
    })
    await until({
      what: 'the held input to arrive after explicit resume',
      check: () => received().filter(text => text.includes('This message predates the pause')).length === 1,
    })
  },
)

test(
  'project aliases share one pause and stop every matching active worker',
  async () => {
    const first = await app.titan()
    const second = await app.titan()
    const firstProject = first.folder({ name: 'My_App' })
    const secondProject = second.folder({ name: 'my-app' })
    await first.owner({
      args: [
        'project',
        'add',
        firstProject,
      ],
    })
    await second.owner({
      args: [
        'project',
        'add',
        secondProject,
      ],
    })
    app.claude.plan({
      titan: first.id,
      match: ({ text }) => text.includes('First alias turn'),
      hold: true,
    })
    app.claude.plan({
      titan: second.id,
      match: ({ text }) => text.includes('Second alias turn'),
      hold: true,
    })
    const firstStarted = await first.owner({
      args: [
        'task',
        'create',
        '--key',
        'alias',
        '--title',
        'First alias',
        '--brief',
        'First alias turn',
        '--project',
        firstProject,
        '--folder',
        first.folder({ name: 'first-worker' }),
      ],
    })
    const secondStarted = await second.owner({
      args: [
        'task',
        'create',
        '--key',
        'alias',
        '--title',
        'Second alias',
        '--brief',
        'Second alias turn',
        '--project',
        secondProject,
        '--folder',
        second.folder({ name: 'second-worker' }),
      ],
    })
    const one = await first.agent({ cwd: firstStarted.agent.folder })
    const two = await second.agent({ cwd: secondStarted.agent.folder })
    await until({
      what: 'both alias turns to start',
      check: () => one.received.length > 0 && two.received.length > 0,
    })
    const paused = await first.owner({
      args: [
        'pause',
        '--project',
        'My_App',
      ],
    })
    expect(paused.titans).toEqual([
      first.id,
      second.id,
    ])
    await until({
      what: 'both alias workers to stop',
      check: () => one.closed && two.closed,
    })
    await app.restart({ restored: { id: second.id } })
    expect((await second.ownerRefused({
      args: [
        'task',
        'start',
        'alias',
      ],
    })).code).toBe('PAUSED')
    await second.owner({
      args: [
        'resume',
        '--project',
        'my-app',
      ],
    })
    expect((await first.task({ key: 'alias' })).pause).toBeUndefined()
    await until({
      what: 'both aliases to resume one worker',
      check: () => app.claude.sessions.filter(session => session.cwd === one.cwd).length === 2
        && app.claude.sessions.filter(session => session.cwd === two.cwd).length === 2,
    })
    const prototypeProject = first.folder({ name: 'constructor' })
    await first.owner({
      args: [
        'project',
        'add',
        prototypeProject,
      ],
    })
    await first.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'prototype',
        '--title',
        'A normal project name',
        '--project',
        prototypeProject,
      ],
    })
    expect((await first.owner({
      args: [
        'task',
        'start',
        'prototype',
      ],
    })).agent.host).toBe('othrys')
  },
)
