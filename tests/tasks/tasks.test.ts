// Runs for: apps/server/tasks, apps/web/src/tasks
// Holds: the Titan's tasks, dependencies, holds, undo and `apply`.
import { withWriter } from '#store/writer.ts'
import { loadTitan } from '#store/store.ts'
import { workerLine } from '../setup/worker-log.ts'
import { emptyTitan } from '#store/empty-titan.ts'
import { reduce, replay } from '#store/reducer.ts'
import { cardDoneDeadline } from '#tasks/retention-rules.ts'
import { settles } from '#projects/copies.ts'
import type { Card } from '#tasks/model.ts'
import { readEvents } from '#store/event-log.ts'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, test } from 'vitest'
import { useFakeClock } from '../setup/clock.ts'
import { operation, startOthrys, until, type Othrys } from '../setup/othrys.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

test(
  'a task uses factual state as its worker and Titan report, a second start steers its worker unless a start flag is invalid, and its dependent becomes ready once it is done',
  async () => {
    const titan = await othrys.titan()
    const folder = titan.folder({ name: 'export' })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Build the export',
        '--key',
        'build',
        '--folder',
        folder,
        '--brief',
        'Write the CSV export',
      ],
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Ship the export',
        '--key',
        'ship',
      ],
    })
    await titan.owner({
      args: [
        'task',
        'depend',
        'ship',
        '--on',
        'build',
      ],
    })
    expect((await titan.task({ key: 'ship' })).readiness).toMatchObject({
      ready: false,
      unmet: [expect.objectContaining({ title: 'Build the export' })],
    })

    const started = await titan.owner({
      args: [
        'task',
        'start',
        'build',
      ],
    })
    expect(started.agent).toMatchObject({
      harness: 'claude',
      host: 'othrys',
    })
    const worker = await titan.agent({
      cwd: folder,
      received: true,
    })
    expect(worker.received).toHaveLength(1)
    expect(worker.received[0]).toContain('Write the CSV export')

    expect((await titan.ownerRefused({
      args: [
        'task',
        'start',
        'build',
        '--via',
        'nowhere',
        '--prompt',
        'Export the archive too',
      ],
    })).code).toBe('VALIDATION_ERROR')

    const again = await titan.owner({
      args: [
        'task',
        'start',
        'build',
        '--model',
        'opus',
        '--prompt',
        'Also export the refunds',
      ],
    })
    expect(again).toMatchObject({
      launch: 'steered',
      worker: (await titan.task({ key: 'build' })).worker,
      unapplied: ['--account, --model, --effort or --fast'],
    })
    await until({
      what: 'the worker to hear the start prompt',
      check: () => worker.received.some(text => text.includes('Also export the refunds')),
    })
    expect(worker.received.some(text => text.includes('Export the archive too'))).toBe(false)
    expect(othrys.claude.sessions.filter(session => session.cwd === folder)).toEqual([worker])

    const session = await titan.chat({ text: 'what does the export need?' })
    await workerLine({
      titan,
      key: 'build',
      line: 'done: export written',
    })
    const dependent = await titan.task({ key: 'ship' })
    expect(dependent.readiness.ready).toBe(false)
    expect((await titan.task({ key: 'build' })).status).not.toBe('done')

    await titan.owner({
      args: [
        'outcome',
        'build',
        'done',
        '--note',
        'Export written',
        '--actor',
        'titan',
      ],
    })
    await until({
      what: 'Titan to hear that the dependent task is ready',
      check: () => session.received.some(message => message.includes(`othrys-task:${dependent.id}`)
        && message.includes('prerequisites cleared; ready for dispatch')),
    })
    expect(await titan.task({ key: 'build' })).toMatchObject({
      status: 'done',
    })
    expect((await titan.task({ key: 'ship' })).readiness).toEqual({
      ready: true,
      reasons: [],
      unmet: [],
    })
  },
)

test(
  'dependencies refuse a cycle or an unknown task and leave independent work ready',
  async () => {
    const titan = await othrys.titan()

    for (const key of [
      'first',
      'second',
      'alone',
    ]) {
      await titan.owner({
        args: [
          'task',
          'create',
          '--no-start',
          '--title',
          key,
          '--key',
          key,
        ],
      })
    }

    await titan.owner({
      args: [
        'task',
        'depend',
        'second',
        '--on',
        'first',
      ],
    })
    expect((await titan.ownerRefused({
      args: [
        'task',
        'depend',
        'first',
        '--on',
        'second',
      ],
    })).code).toBe('DEPENDENCY_CYCLE')
    expect((await titan.ownerRefused({
      args: [
        'task',
        'depend',
        'first',
        '--on',
        'no-such-task',
      ],
    })).code).toBe('NOT_FOUND')
    expect((await titan.task({ key: 'first' })).readiness.ready).toBe(true)
    expect((await titan.task({ key: 'alone' })).readiness.ready).toBe(true)
    expect((await titan.task({ key: 'second' })).readiness.ready).toBe(false)

    await titan.owner({
      args: [
        'task',
        'undepend',
        'second',
        '--on',
        'first',
      ],
    })
    expect((await titan.task({ key: 'second' })).readiness.ready).toBe(true)
  },
)

test(
  'a paused task refuses starts until resumed and a repeated start still delivers only once',
  async () => {
    const titan = await othrys.titan()
    const folder = titan.folder({ name: 'held' })
    await titan.owner({
      args: [
        'task',
        'create',
        '--title',
        'Rename the API',
        '--key',
        'rename',
        '--folder',
        folder,
        '--hold',
      ],
    })
    const start = [
      'task',
      'start',
      'rename',
      '--prompt',
      'Rename the public API',
      '--event-id',
      'rename-start',
    ]
    expect((await titan.ownerRefused({ args: start })).code).toBe('PAUSED')
    expect(othrys.claude.sessions.some(session => session.cwd === folder)).toBe(false)
    await titan.owner({
      args: [
        'resume',
        '--task',
        'rename',
      ],
    })
    await titan.owner({ args: start })
    const worker = await titan.agent({
      cwd: folder,
      received: true,
    })
    expect(worker.received).toHaveLength(1)
    expect(await titan.owner({ args: start })).toMatchObject({ event: 'none: duplicate' })
    expect(worker.received).toHaveLength(1)
  },
)

test(
  'a hold releases with a recorded message and refuses a missing message',
  async () => {
    const titan = await othrys.titan()
    const before = await titan.owner({
      args: [
        'titan',
        'send',
        '--text',
        'Maybe rename the API',
      ],
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--title',
        'Rename the API',
        '--key',
        'still-held',
        '--hold',
      ],
    })
    const byTitan = await titan.owner({
      args: [
        'titan',
        'send',
        '--text',
        'Go ahead with the rename',
        '--actor',
        'titan',
        '--reason',
        'Titan decides to go',
      ],
    })

    for (const message of [
      before.message,
      byTitan.message,
      undefined,
    ]) {
      const source = message ?? (await titan.owner({
        args: [
          'titan',
          'send',
          '--text',
          'Proceed with the rename',
        ],
      })).message
      await titan.owner({
        args: [
          'task',
          'release',
          'still-held',
          '--from-message',
          source,
          '--reason',
          'Released',
        ],
      })
      expect((await titan.task({ key: 'still-held' })).pause).toBeUndefined()
      expect((await titan.ownerRefused({
        args: [
          'task',
          'release',
          'still-held',
          '--from-message',
          'missing-release-message',
        ],
      })).code).toBe('NOT_FOUND')
      await titan.owner({
        args: [
          'task',
          'hold',
          'still-held',
          '--reason',
          'Discuss the rename',
        ],
      })
    }

    const go = await titan.owner({
      args: [
        'titan',
        'send',
        '--text',
        'Go ahead with the rename',
      ],
    })
    await titan.owner({
      args: [
        'task',
        'release',
        'still-held',
        '--from-message',
        go.message,
        '--reason',
        'The owner said go',
      ],
    })
    expect((await titan.task({ key: 'still-held' })).pause).toBeUndefined()
  },
)

test(
  'a create files the owner ask and brief and starts its worker in one call, a replay starts nothing more, a task left unstarted shows why or that no reason was given, one set to wait on Titan itself files nothing, and a start cannot steer Titan itself',
  async () => {
    const titan = await othrys.titan()
    const folder = titan.folder({ name: 'ring' })
    const sent = await titan.owner({
      args: [
        'titan',
        'send',
        '--text',
        'Please fix the usage ring, it is not accurate',
      ],
    })
    const create = [
      'task',
      'create',
      '--title',
      'Fix the usage ring',
      '--folder',
      folder,
      '--ask',
      'fix the usage ring',
      '--message',
      sent.message,
      '--brief',
      'Show the usage the agent reports',
      '--actor',
      'titan',
      '--reason',
      'The owner asked for the fix',
      '--if-revision',
      '0',
      '--event-id',
      'ring-create',
    ]
    const first = await titan.owner({ args: create })
    expect(first).toMatchObject({
      launch: 'started',
      level: 'medium',
      agent: {
        harness: 'claude',
        host: 'othrys',
      },
    })
    const worker = await titan.agent({
      cwd: folder,
      received: true,
    })
    expect(worker.received).toHaveLength(1)
    expect(worker.received[0]).toContain('fix the usage ring')
    expect(worker.received[0]).toContain('Show the usage the agent reports')
    expect((await titan.task({ key: first.card.id })).worker).toBe(first.worker)

    await titan.owner({
      args: [
        'task',
        'hold',
        first.card.id,
        '--reason',
        'Review the description before resuming',
      ],
    })
    const changedBrief = [
      'task',
      'brief',
      first.card.id,
      '--brief',
      'Show the usage and its context window',
      '--event-id',
      'ring-description',
    ]
    await titan.owner({ args: changedBrief })
    await titan.owner({ args: changedBrief })
    await titan.owner({
      args: [
        'task',
        'brief',
        first.card.id,
        '--brief',
        '',
      ],
    })
    const inbox = await titan.owner({
      args: [
        'task',
        'inbox',
        'read',
        first.card.id,
        '--all',
      ],
    })
    expect(inbox.messages.filter((message: { text: string }) => message.text.includes('Description updated:'))).toHaveLength(2)
    expect(worker.received.some(text => text.includes('Description updated:'))).toBe(false)
    await titan.owner({
      args: [
        'task',
        'release',
        first.card.id,
      ],
    })
    const received = () => othrys.claude.sessions.filter(session => session.cwd === folder)
      .flatMap(session => session.received)
      .join('\n')
    await until({
      what: 'both paused description edits reaching the resumed worker',
      check: () => received().includes('Description updated:\n\nShow the usage and its context window')
        && received().includes('Description updated:\n\n(Description cleared.)'),
    })
    const instructions = received()
    expect(instructions.match(/Description updated:/g)).toHaveLength(2)
    expect(instructions.indexOf('Description updated:\n\nShow the usage and its context window'))
      .toBeLessThan(instructions.indexOf('Description updated:\n\n(Description cleared.)'))

    expect(await titan.owner({ args: create })).toMatchObject({
      launch: 'started',
      worker: first.worker,
    })
    const sessions = othrys.claude.sessions.filter(session => session.cwd === folder)
    expect(sessions).toHaveLength(2)
    expect(sessions[0]).toBe(worker)
    expect(worker.closed).toBe(true)

    const later = await titan.owner({
      args: [
        'task',
        'create',
        '--title',
        'Polish the usage ring',
        '--no-start',
        '--actor',
        'titan',
        '--reason',
        'The owner wants the fix to land first',
      ],
    })
    expect(later).toMatchObject({
      launch: 'not started',
      reason: 'The owner wants the fix to land first',
    })
    expect((await titan.task({ key: later.card.id })).worker).toBe('none: not started: The owner wants the fix to land first')

    const saved = await titan.owner({
      args: [
        'task',
        'create',
        '--title',
        'Redraw the usage ring',
        '--no-start',
      ],
    })
    expect((await titan.task({ key: saved.card.id })).worker).toBe('none: not started')

    const session = await titan.chat({ text: 'Also add a legend to the usage ring' })
    expect((await operation({
      args: [
        'apply',
        '--file',
        '-',
        '--titan',
        titan.id,
      ],
      env: session.env,
      input: JSON.stringify({
        version: 1,
        changes: [
          {
            op: 'task.create',
            key: 'legend',
            title: 'Add a legend to the usage ring',
            reason: 'The owner asked for a legend',
          },
        ],
      }),
    })).status).toBe(0)
    expect((await titan.task({ key: 'legend' })).worker).toBe('none: not started')

    expect((await titan.ownerRefused({
      args: [
        'task',
        'create',
        '--title',
        'Wait for Titan',
        '--on',
        '$titan',
      ],
    })).code).toBe('VALIDATION_ERROR')
    expect((await titan.owner({
      args: [
        'task',
        'list',
      ],
    })).tasks.some((task: { title: string }) => task.title === 'Wait for Titan')).toBe(false)

    expect((await titan.ownerRefused({
      args: [
        'task',
        'start',
        '$titan',
        '--prompt',
        'Drop the legend',
      ],
    })).code).toBe('NOT_FOUND')
  },
)

test(
  'a create behind a worker it cannot share starts its own worker and says why it was not queued, one with an unknown target, an unknown start route or both --start and --no-start files nothing, a queue or reorder that cannot happen explains instead of refusing, and the Titan card cannot queue',
  async () => {
    const titan = await othrys.titan()
    const { folder } = await titan.startTask({ key: 'export' })
    const importFolder = titan.folder({ name: 'import' })
    const behind = await titan.owner({
      args: [
        'task',
        'create',
        '--title',
        'Build the import',
        '--folder',
        importFolder,
        '--brief',
        'Read the exported CSV back',
        '--behind',
        'export',
      ],
    })
    expect(behind).toMatchObject({
      launch: 'started',
      queued: expect.stringContaining('is in Ideas'),
    })
    expect(behind.help.join('\n')).toContain('task.log session records')
    expect((await titan.agent({
      cwd: importFolder,
      received: true,
    })).received[0]).toContain('Read the exported CSV back')
    expect(othrys.claude.sessions.filter(session => session.cwd === folder)).toHaveLength(1)

    const refusals = [
      {
        flags: [
          '--behind',
          'no-such-task',
        ],
        code: 'NOT_FOUND',
      },
      {
        flags: [
          '--via',
          'nowhere',
        ],
        code: 'VALIDATION_ERROR',
      },
      {
        flags: [
          '--start',
          '--harness',
          'claude',
          '--no-start',
        ],
        code: 'VALIDATION_ERROR',
      },
      {
        flags: [
          '--start',
          '--harness',
          'claude',
          '--hold',
        ],
        code: 'VALIDATION_ERROR',
      },
    ]

    for (const {
      flags,
      code,
    } of refusals) {
      expect((await titan.ownerRefused({
        args: [
          'task',
          'create',
          '--title',
          'Import the refunds',
          ...flags,
        ],
      })).code).toBe(code)
    }

    expect((await titan.owner({
      args: [
        'task',
        'list',
      ],
    })).tasks.some((task: { title: string }) => task.title === 'Import the refunds')).toBe(false)

    const idea = await titan.owner({
      args: [
        'task',
        'create',
        '--title',
        'Archive the export',
        '--no-start',
      ],
    })
    const later = await titan.owner({
      args: [
        'task',
        'create',
        '--title',
        'Compress the archive',
        '--no-start',
      ],
    })
    const answers = [
      {
        action: 'queue',
        anchor: 'export',
        reason: 'worker’s project',
      },
      {
        action: 'queue',
        anchor: later.card.id,
        reason: 'no live task worker',
      },
      {
        action: 'reorder',
        anchor: 'export',
        reason: 'is not queued',
      },
    ]

    for (const {
      action,
      anchor,
      reason,
    } of answers) {
      expect(await titan.owner({
        args: [
          'task',
          action,
          idea.card.id,
          '--behind',
          anchor,
        ],
      })).toMatchObject({
        queued: false,
        reason: expect.stringContaining(reason),
      })
    }

    expect((await titan.task({ key: idea.card.id })).queue).toBeUndefined()
    expect((await titan.ownerRefused({
      args: [
        'task',
        'queue',
        '$titan',
        '--behind',
        'export',
      ],
    })).code).toBe('VALIDATION_ERROR')
  },
)

test(
  'Titan holds work for the owner, a held or dependent create stays unstarted with its reason, and a start on the dependent goes ahead and lists the dependency',
  async () => {
    const titan = await othrys.titan()
    const folder = titan.folder({ name: 'talk-first' })
    const docsFolder = titan.folder({ name: 'rename-docs' })
    const sent = await titan.owner({
      args: [
        'titan',
        'send',
        '--text',
        'Let us talk about renaming the API before anyone builds it, and document it after',
      ],
    })
    const held = await titan.owner({
      args: [
        'task',
        'create',
        '--title',
        'Rename the API',
        '--folder',
        folder,
        '--ask',
        'talk about renaming the API before anyone builds it',
        '--message',
        sent.message,
        '--brief',
        'Rename the public API',
        '--hold',
        '--actor',
        'titan',
        '--reason',
        'The owner wants to talk first',
        '--event-id',
        'rename-held',
      ],
    })
    expect(held).toMatchObject({
      launch: 'held',
      hold: 'The owner wants to talk first',
    })
    expect(othrys.claude.sessions.some(session => session.cwd === folder)).toBe(false)
    const waiting = await titan.owner({
      args: [
        'task',
        'create',
        '--title',
        'Document the rename',
        '--folder',
        docsFolder,
        '--ask',
        'document it after',
        '--message',
        sent.message,
        '--brief',
        'Update the API docs',
        '--on',
        held.card.id,
        '--actor',
        'titan',
        '--reason',
        'The docs follow the rename',
        '--event-id',
        'rename-docs',
      ],
    })
    expect(waiting).toMatchObject({
      launch: 'waiting',
      on: [held.card.id],
    })
    expect(othrys.claude.sessions.some(session => session.cwd === docsFolder)).toBe(false)

    const docs = await titan.owner({
      args: [
        'task',
        'start',
        waiting.card.id,
      ],
    })
    expect(docs.open).toEqual([
      expect.objectContaining({
        clear: expect.stringContaining(held.card.id),
      }),
    ])
    expect((await titan.agent({ cwd: docsFolder })).received).toHaveLength(1)
  },
)

test(
  'a create that cannot start notes why once however often it is retried',
  async () => {
    const titan = await othrys.titan()
    const sketches = titan.folder({ name: 'sketches' })
    await titan.owner({
      args: [
        'project',
        'add',
        sketches,
      ],
    })
    await titan.owner({
      args: [
        'project',
        'set',
        sketches,
        '--copy',
        'exit 1',
      ],
    })
    const idea = [
      'task',
      'create',
      '--title',
      'Sketch the invoice archive',
      '--project',
      'sketches',
      '--actor',
      'titan',
      '--reason',
      'The owner asked for a sketch',
      '--event-id',
      'archive-sketch',
    ]

    for (let attempt = 0; attempt < 2; attempt++) {
      expect(await titan.owner({ args: idea })).toMatchObject({ launch: 'not started' })
    }

    const sketch = (await titan.owner({
      args: [
        'task',
        'list',
      ],
    })).tasks.find((task: { title: string }) => task.title === 'Sketch the invoice archive')
    expect((await titan.owner({
      args: [
        'task',
        'show',
        sketch.id,
        '--full',
      ],
    })).task.notes).toEqual([expect.objectContaining({ source: 'othrys:create' })])
  },
)

test(
  'arrangement can be undone and apply --check previews task creation without writing',
  async () => {
    const titan = await othrys.titan()
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Later work',
        '--key',
        'later',
      ],
    })

    const first = await titan.owner({
      args: [
        'task',
        'create',
        '--key',
        'first-in-ideas',
        '--title',
        'First in Ideas',
      ],
    })
    await titan.owner({
      args: [
        'task',
        'arrange',
        first.card.id,
      ],
    })
    const arranged = await titan.owner({
      args: [
        'task',
        'arrange',
        first.card.id,
        '--before',
        'later',
      ],
    })
    expect((await titan.ownerRefused({
      args: [
        'task',
        'rename',
        first.card.id,
        '--title',
        'Renamed',
        '--event-id',
        arranged.event.id,
      ],
    })).code).toBe('IDEMPOTENCY_CONFLICT')
    const { task: placed } = await titan.owner({
      args: [
        'task',
        'show',
        first.card.id,
        '--full',
      ],
    })
    const { task: later } = await titan.owner({
      args: [
        'task',
        'show',
        'later',
        '--full',
      ],
    })
    expect(placed.rank).toBeLessThan(later.rank ?? later.createdSeq)
    await titan.owner({
      args: [
        'undo',
        arranged.event.id,
      ],
    })
    const { task: restored } = await titan.owner({
      args: [
        'task',
        'show',
        first.card.id,
        '--full',
      ],
    })
    expect(restored.rank ?? restored.createdSeq).toBeGreaterThan(later.rank ?? later.createdSeq)

    const earlierArrangement = await titan.owner({
      args: [
        'task',
        'arrange',
        first.card.id,
        '--before',
        'later',
      ],
    })
    await titan.owner({
      args: [
        'task',
        'arrange',
        first.card.id,
      ],
    })
    expect((await titan.ownerRefused({
      args: [
        'undo',
        earlierArrangement.event.id,
      ],
    })).code).toBe('CONFLICT')

    await titan.owner({
      args: [
        'task',
        'create',
        '--key',
        'created-before',
        '--title',
        'Created before Later',
        '--before',
        'later',
      ],
    })
    const { task: createdBefore } = await titan.owner({
      args: [
        'task',
        'show',
        'created-before',
        '--full',
      ],
    })
    expect(createdBefore.rank).toBeLessThan(later.rank ?? later.createdSeq)

    const seq = () => loadTitan({ titanId: titan.id }).state.seq
    const before = seq()
    const preview = await titan.owner({
      args: [
        'apply',
        '--check',
        '--file',
        '-',
      ],
      input: JSON.stringify({
        version: 1,
        changes: [
          {
            op: 'task.create',
            title: 'Only a preview',
            key: 'preview',
          },
        ],
      }),
    })
    expect(preview).toMatchObject({
      applied: false,
      operations: [
        {
          op: 'task.create',
          state: 'planned',
        },
      ],
    })
    expect(seq()).toBe(before)
    expect((await titan.ownerRefused({
      args: [
        'task',
        'show',
        'preview',
      ],
    })).code).toBe('NOT_FOUND')
  },
)

test(
  'tasks can be nested, moved between parents and detached with one level enforced',
  async () => {
    const titan = await othrys.titan()
    const parent = await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Export',
      ],
    })
    const other = await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Import',
      ],
    })
    const child = await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'CSV',
      ],
    })
    const leaf = await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Headers',
      ],
    })
    await titan.owner({
      args: [
        'task',
        'parent',
        child.card.id,
        parent.card.id,
      ],
    })
    expect((await titan.task({ key: child.card.id })).parent).toBe(parent.card.id)
    expect((await titan.ownerRefused({
      args: [
        'task',
        'parent',
        parent.card.id,
        child.card.id,
      ],
    })).code).toBe('VALIDATION_ERROR')
    expect((await titan.ownerRefused({
      args: [
        'task',
        'parent',
        leaf.card.id,
        child.card.id,
      ],
    })).code).toBe('VALIDATION_ERROR')
    expect((await titan.ownerRefused({
      args: [
        'task',
        'parent',
        parent.card.id,
        other.card.id,
      ],
    })).code).toBe('VALIDATION_ERROR')
    await titan.owner({
      args: [
        'task',
        'parent',
        child.card.id,
        other.card.id,
      ],
    })
    expect((await titan.task({ key: child.card.id })).parent).toBe(other.card.id)
    await titan.owner({
      args: [
        'task',
        'parent',
        child.card.id,
        'none',
      ],
    })
    expect((await titan.task({ key: child.card.id })).parent).toBe('none')
    expect((await titan.ownerRefused({
      args: [
        'task',
        'parent',
        child.card.id,
        child.card.id,
      ],
    })).code).toBe('VALIDATION_ERROR')
  },
)

test(
  'only Titan or the owner marks a task done: worker done lines, merged pull requests, turns and unfinished sub-tasks leave the state alone',
  async () => {
    const titan = await othrys.titan()
    const full = async () => (await titan.owner({
      args: [
        'task',
        'show',
        'release',
        '--full',
      ],
    })).task
    const status = async () => (await titan.task({ key: 'release' })).status
    const activity = async ({ value }: { value: string }) => titan.owner({
      args: [
        'push',
        '--key',
        'release',
        '--file',
        '-',
      ],
      input: JSON.stringify({
        agent: {
          provider: 'claude',
          sessionId: 'release-worker',
        },
        activity: value,
      }),
    })

    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'release',
        '--title',
        'Release',
      ],
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'release-part',
        '--title',
        'Export',
        '--parent',
        'release',
      ],
    })
    await activity({ value: 'finished' })
    expect(await status()).toBe('idle')

    const reported = await workerLine({
      titan,
      key: 'release',
      line: 'done: release shipped',
    })
    expect(reported.doneAt).toBeUndefined()
    expect(await status()).toBe('finished')

    await titan.owner({
      args: [
        'link',
        'release',
        '--url',
        'https://github.com/o/release/pull/3',
        '--state',
        'merged',
      ],
    })
    expect((await full()).doneAt).toBeUndefined()
    expect(await status()).toBe('finished')

    await titan.owner({
      args: [
        'outcome',
        'release',
        'done',
        '--note',
        'Released',
        '--actor',
        'titan',
      ],
    })
    const done = await full()
    expect(done.doneAt).toBeTypeOf('string')
    expect(await status()).toBe('done')
    expect((await titan.task({ key: 'release-part' })).status).not.toBe('done')

    await activity({ value: 'working' })
    expect(await status()).toBe('running')
    await activity({ value: 'finished' })
    expect(await status()).toBe('done')
    expect((await full()).doneAt).toBe(done.doneAt)

    await titan.owner({
      args: [
        'outcome',
        'release',
        'cancelled',
      ],
    })
    expect(await status()).toBe('cancelled')
    const markedDoneAgain = await titan.owner({
      args: [
        'outcome',
        'release',
        'done',
      ],
    })
    const doneAgain = readEvents({
      titanId: titan.id,
      types: ['card.outcome'],
    }).find(event => event.id === markedDoneAgain.event.id)
    expect((await full()).doneAt).toBe(doneAgain?.at)

    const cleared = await titan.owner({
      args: [
        'outcome',
        'release',
        '--clear',
      ],
    })
    expect((await full()).doneAt).toBeUndefined()
    await othrys.restart()
    expect((await full()).doneAt).toBeUndefined()
    expect(await status()).toBe('idle')

    await titan.owner({
      args: [
        'undo',
        cleared.event.id,
      ],
    })
    expect(await status()).toBe('done')
  },
)

test(
  'a retried rename answers for its own operation from the task as it is now, and with the task id alone once the task moved to another Titan',
  async () => {
    const titan = await othrys.titan()
    const other = await othrys.titan()
    const created = await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'retried',
        '--title',
        'Retried',
      ],
    })
    const taskId = created.card.id as string
    const declare = [
      'task',
      'rename',
      'retried',
      '--title',
      'First pass',
      '--event-id',
      'retried-declaration',
    ]
    const first = await titan.owner({ args: declare })
    const later = await titan.owner({
      args: [
        'task',
        'rename',
        taskId,
        '--title',
        'Waiting on access',
      ],
    })
    expect(later.card.revision).toBeGreaterThan(first.card.revision)

    const retried = await titan.owner({ args: declare })
    expect(retried.duplicate).toBe('event id already applied; nothing appended')
    expect(retried.event).toEqual(first.event)
    expect(retried.card).toEqual(later.card)

    await titan.owner({
      args: [
        'task',
        'move',
        taskId,
        '--to-titan',
        other.id,
      ],
    })
    const moved = await titan.owner({ args: declare })
    expect(moved.duplicate).toBe('event id already applied; nothing appended')
    expect(moved.event).toEqual(first.event)
    expect(moved.card).toEqual({ id: taskId })
  },
)

test(
  'arrange retries remain duplicates after their peer changes family',
  async () => {
    const titan = await othrys.titan()
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'a',
        '--title',
        'Atlas',
      ],
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'b',
        '--title',
        'Boreal',
      ],
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'p',
        '--title',
        'Parent',
      ],
    })
    await titan.owner({
      args: [
        'task',
        'arrange',
        'a',
      ],
    })
    const args = [
      'task',
      'arrange',
      'a',
      '--before',
      'b',
      '--event-id',
      'constructor',
    ]
    await titan.owner({ args })
    await titan.owner({
      args: [
        'task',
        'parent',
        'b',
        'p',
      ],
    })
    expect((await titan.owner({ args })).duplicate).toBe('event id already applied; nothing appended')
    await titan.owner({
      args: [
        'task',
        'arrange',
        'a',
        '--before',
        'p',
        '--event-id',
        'manual:lifecycle',
      ],
    })
    expect(readEvents({ titanId: titan.id }).some(event => event.id === 'manual:lifecycle')).toBe(true)
  },
)

test(
  'untracked pushes refuse grandchildren and hook observations remain separate sessions',
  async () => {
    const id = 'unconfigured-depth'

    const events = [
      {
        seq: 1,
        id: 'root-push',
        cardId: 'untracked-root',
        data: {
          key: 'untracked-root',
          title: 'Root',
        },
      },
      {
        seq: 2,
        id: 'child-push',
        cardId: 'untracked-child',
        data: {
          key: 'untracked-child',
          title: 'Child',
          parentId: 'untracked-root',
        },
      },
    ].map(event => JSON.stringify({
      v: 1,
      type: 'task.edited',
      at: '2026-11-17T00:00:00Z',
      actor: 'cli',
      ...event,
    })).join('\n')
    await withWriter({
      titanId: id,
      create: true,
      fn: ({ writer }) => {
        for (const line of events.split('\n')) {
          writer.append({
            event: {
              ...JSON.parse(line),
              seq: writer.state.seq + 1,
            },
          })
        }
      },
    })
    const titan = await othrys.titan({
      id,
      create: false,
    })
    expect((await titan.ownerRefused({
      args: [
        'push',
        '--key',
        'untracked-leaf',
        '--file',
        '-',
      ],
      input: JSON.stringify({
        title: 'Leaf',
        parent: 'untracked-child',
      }),
    })).code).toBe('VALIDATION_ERROR')
    await titan.owner({
      args: [
        'push',
        '--key',
        'hook-leaf',
        '--file',
        '-',
      ],
      input: JSON.stringify({
        title: 'Hook leaf',
        parent: 'untracked-child',
        agent: {
          provider: 'claude',
          sessionId: 'hook-leaf',
        },
        source: {
          adapter: 'hooks',
          objectId: 'hook-leaf',
          observedAt: '2026-11-17T00:00:00Z',
        },
      }),
    })
    expect((await titan.ownerRefused({
      args: [
        'task',
        'show',
        'untracked-leaf',
      ],
    })).code).toBe('NOT_FOUND')
    expect((await titan.ownerRefused({
      args: [
        'task',
        'show',
        'hook-leaf',
      ],
    })).code).toBe('NOT_FOUND')
  },
)

test(
  'a due reminder shows in the chat with its task and does not wake Titan, and a repeating one comes again',
  async () => {
    const clock = useFakeClock({
      now: '2099-01-01T08:00:00Z',
      dateOnly: true,
    })
    const titan = await othrys.titan()
    const session = await titan.chat({ text: 'Remind me of the invoice' })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'invoice',
        '--title',
        'Pay the invoice',
      ],
    })
    await titan.owner({
      args: [
        'task',
        'remind',
        'invoice',
        '2099-01-01T09:00:00Z',
        '--every',
        '1 hour',
        '--until',
        'task-done',
      ],
    })
    const reminders = () => loadTitan({ titanId: titan.id }).state.titanMessages
      ?.filter(message => message.text.includes('Reminder: ') && message.text.includes('Pay the invoice')).length ?? 0
    expect(reminders()).toBe(0)

    for (const [
      count,
      at,
    ] of [
        '2099-01-01T09:00:01Z',
        '2099-01-01T10:00:01Z',
      ].entries()) {
      clock.set({ at })
      await titan.owner({
        args: [
          'task',
          'rename',
          'invoice',
          '--title',
          `Pay the invoice ${count}`,
        ],
      })
      await until({
        what: `reminder ${count + 1} in the chat`,
        check: () => reminders() === count + 1,
      })
    }

    expect(session.received.some(text => text.includes('Reminder: '))).toBe(false)
  },
)

test(
  'a done task leaves the board once the chosen hours are over',
  async () => {
    const clock = useFakeClock({
      now: '2099-02-01T08:00:00Z',
      dateOnly: true,
    })
    const titan = await othrys.titan()
    const { doneAfterHours } = (await titan.owner({
      args: [
        'settings',
        'show',
      ],
    })).settings
    const create = async ({ key }: { key: string }) => (await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        key,
        '--title',
        key,
      ],
    })).card.id as string
    const finished = await create({ key: 'finished' })
    await titan.owner({
      args: [
        'outcome',
        'finished',
        'done',
      ],
    })
    const hidden = () => Boolean(loadTitan({ titanId: titan.id }).state.cards[finished]!.hidden)
    const later = ({ hours }: { hours: number }) => new Date(Date.parse('2099-02-01T08:00:00Z') + hours * 3_600_000).toISOString()

    clock.set({ at: later({ hours: doneAfterHours - 1 }) })
    await create({ key: 'before' })
    await othrys.restart({ restored: titan })
    expect(hidden()).toBe(false)

    clock.set({ at: later({ hours: doneAfterHours + 1 }) })
    await create({ key: 'after' })
    await until({
      what: 'the done task to leave the board',
      check: hidden,
    })
  },
)

test(
  'a reminder-only task stays out of project and Titan waiting counts',
  async () => {
    const id = 'reminder-summary'

    const path = join(
      process.env.TMPDIR!,
      'repository',
    )
    mkdirSync(path)
    const events = [
      {
        seq: 2,
        id: 'task',
        cardId: 'reminded-task',
        type: 'task.edited',
        data: {
          key: 'reminded',
          title: 'Check the reminder',
          project: path,
        },
      },
      {
        seq: 3,
        id: 'reminder',
        cardId: 'reminded-task',
        type: 'task.reminder',
        data: {
          before: null,
          after: '2026-11-16T00:00:00Z',
        },
      },
      {
        seq: 4,
        id: 'due',
        cardId: 'reminded-task',
        type: 'task.reminder-due',
        data: {
          reminder: 'reminder',
          grouped: true,
          message: {
            action: 'send',
            text: 'Reminder due',
          },
        },
      },
    ].map(event => JSON.stringify({
      v: 1,
      at: '2026-11-16T00:00:00Z',
      actor: 'cli',
      ...event,
    })).join('\n')
    await withWriter({
      titanId: id,
      create: true,
      fn: ({ writer }) => {
        for (const line of events.split('\n')) {
          writer.append({
            event: {
              ...JSON.parse(line),
              seq: writer.state.seq + 1,
            },
          })
        }
      },
    })
    const titan = await othrys.titan({
      id,
      create: false,
    })
    await titan.owner({
      args: [
        'project',
        'add',
        path,
      ],
    })
    await titan.owner({
      args: [
        'task',
        'show',
        'reminded',
      ],
    })
    expect(await until({
      what: 'the reminder-only Titan summary',
      check: () => {
        const summary = othrys.home().titans.find(summary => summary.id === id)

        if (summary?.projects.length === 1) {
          return summary
        }
      },
    })).toMatchObject({
      needsYou: 0,
      projects: [expect.objectContaining({ needsYou: 0 })],
    })
  },
)

test(
  'a done time saved by older homes without Titan\'s outcome starts no hide clock and settles no copy',
  () => {
    const doneAt = '2026-11-01T00:00:00.000Z'
    const legacy = {
      doneAt,
      copy: { state: 'active' },
    } as unknown as Card
    expect(cardDoneDeadline({ card: legacy })).toBeUndefined()
    expect(settles({ card: legacy })).toBe(false)

    const marked = {
      ...legacy,
      outcome: { state: 'done' as const },
    }
    expect(cardDoneDeadline({ card: marked })).toBe(Date.parse(doneAt) + 60 * 60 * 1000)
    expect(settles({ card: marked })).toBe(true)
    expect(settles({
      card: {
        ...marked,
        activity: 'finished',
        sessionActivity: 'working',
      },
    })).toBe(false)
  },
)

test(
  'predicting prototype-named events leaves the previous Titan untouched',
  () => {
    for (const id of [
      'constructor',
      '__proto__',
    ]) {
      const before = emptyTitan()
      const event = {
        v: 1 as const,
        seq: 1,
        id,
        at: '2026-11-17T00:00:00Z',
        actor: 'cli',
        cardId: 'predicted-task',
        type: 'task.edited' as const,
        data: {
          key: 'predicted-task',
          title: 'Prediction',
        },
      }
      const after = reduce({
        state: before,
        event,
      })
      expect(before.eventIds).toEqual({})
      expect(before.cards).toEqual({})
      expect(before.seq).toBe(0)
      expect(after.eventIds[id]).toBe(1)
      expect(after.cards['predicted-task']?.title).toBe('Prediction')
      expect(reduce({
        state: before,
        event,
      })).toEqual(after)
    }
  },
)

async function placementFamily() {
  const titan = await othrys.titan()
  const entries = [
    { key: 'first' },
    { key: 'parent' },
    {
      key: 'child',
      parent: 'parent',
    },
    { key: 'last' },
    {
      key: 'sibling',
      parent: 'parent',
    },
  ]

  for (const entry of entries) {
    const args = [
      'task',
      'create',
      '--no-start',
      '--key',
      entry.key,
      '--title',
      entry.key,
    ]

    if (entry.parent) {
      args.push(
        '--parent',
        entry.parent,
      )
    }

    await titan.owner({ args })
  }

  const parent = (await titan.task({ key: 'parent' })).id
  const child = (await titan.task({ key: 'child' })).id
  const order = ({ parent }: { parent?: string } = {}) => Object.values(loadTitan({
    titanId: titan.id,
  }).state.cards).filter(card => {
    const inParent = (card.parentId ?? null) === (parent ?? null)

    return inParent && entries.some(entry => entry.key === card.key)
  })
    .sort((
      a,
      b,
    ) => (a.rank ?? a.createdSeq) - (b.rank ?? b.createdSeq))
    .map(card => ({ key: card.key }))
    .map(card => card.key)

  return {
    titan,
    parent,
    child,
    order,
  }
}

test(
  'detaching before a root records one change, retries once and undoes the complete sibling placement',
  async () => {
    const {
      titan,
      parent,
      child,
      order,
    } = await placementFamily()
    await titan.owner({
      args: [
        'task',
        'arrange',
        'child',
      ],
    })
    const siblings = order({ parent })
    expect(siblings).toEqual([
      'sibling',
      'child',
    ])
    const before = readEvents({ titanId: titan.id })
    const args = [
      'task',
      'parent',
      'child',
      'none',
      '--before',
      'first',
      '--event-id',
      'parent-before-root',
    ]
    const placed = await titan.owner({ args })
    expect((await titan.task({ key: 'child' })).parent).toBe('none')
    expect(order()).toEqual([
      'last',
      'parent',
      'child',
      'first',
    ])
    const events = readEvents({ titanId: titan.id })
    expect(events).toHaveLength(before.length + 1)
    expect((await titan.owner({ args })).duplicate).toBe('event id already applied; nothing appended')
    expect(readEvents({ titanId: titan.id })).toHaveLength(events.length)
    await titan.owner({
      args: [
        'undo',
        placed.event.id,
      ],
    })
    expect((await titan.task({ key: 'child' })).parent).toBe(parent)
    expect(order({ parent })).toEqual(siblings)
    const event = events.at(-1)!

    if (event.type !== 'task.edited') {
      throw new Error('Expected the parent event')
    }

    expect(event.data.rank).toBeTypeOf('number')
    const legacy = {
      ...event,
      data: {
        ...event.data,
        before: { ...event.data.before },
      },
    }
    delete legacy.data.rank
    delete legacy.data.before.rank
    const state = replay({
      state: emptyTitan(),
      events: events.slice(
        0,
        -1,
      ),
    })
    const rank = state.cards[child]!.rank
    const restored = reduce({
      state,
      event: legacy,
    }).cards[child]!
    expect(restored.parentId).toBeUndefined()
    expect(restored.rank).toBe(rank)
  },
)

test(
  'a refused root placement changes neither parent nor rank, raw pushes cannot supply rank, and detaching without a target puts the child last',
  async () => {
    const {
      titan,
      parent,
      child,
      order,
    } = await placementFamily()
    const repository = titan.folder({ name: 'Other-project' })
    await titan.owner({
      args: [
        'project',
        'add',
        repository,
      ],
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'other',
        '--title',
        'Other root',
        '--project',
        repository,
      ],
    })
    const snapshot = () => Object.values(loadTitan({
      titanId: titan.id,
    }).state.cards).filter(card => card.id === child)
      .map(card => ({
        parent_id: card.parentId ?? null,
        rank: card.rank ?? null,
        updated_seq: card.updatedSeq,
      }))
    const before = snapshot()

    for (const target of [
      'sibling',
      'other',
    ]) {
      expect((await titan.ownerRefused({
        args: [
          'task',
          'parent',
          'child',
          'none',
          '--before',
          target,
        ],
      })).code).toBe('CONFLICT')
      expect(snapshot()).toEqual(before)
    }

    expect((await titan.ownerRefused({
      args: [
        'push',
        '--key',
        'child',
        '--file',
        '-',
      ],
      input: JSON.stringify({
        parent: null,
        rank: 0,
      }),
    })).code).toBe('VALIDATION_ERROR')
    expect(snapshot()).toEqual(before)

    await titan.owner({
      args: [
        'task',
        'parent',
        'child',
        'none',
      ],
    })
    expect(order()).toEqual([
      'last',
      'parent',
      'first',
      'child',
    ])
    expect(order({ parent })).toEqual(['sibling'])
  },
)

test(
  'a push updates task fields while observing an attached session',
  async () => {
    const titan = await othrys.titan()
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'parent',
        '--title',
        'Parent',
      ],
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'observed',
        '--title',
        'Before',
      ],
    })
    const folder = titan.folder({ name: 'observed' })
    const firstObservation = await titan.owner({
      args: [
        'push',
        '--key',
        'observed',
        '--event-id',
        'first-session-observation',
        '--file',
        '-',
      ],
      input: JSON.stringify({
        title: 'After',
        parent: 'parent',
        project: 'shop',
        workspace: 'work',
        tags: ['review'],
        folder,
        agent: {
          provider: 'claude',
          sessionId: 'observed',
        },
        activity: 'working',
      }),
    })
    const retried = await titan.owner({
      args: [
        'push',
        '--key',
        'observed',
        '--event-id',
        'first-session-observation',
        '--file',
        '-',
      ],
      input: JSON.stringify({
        agent: {
          provider: 'claude',
          sessionId: 'observed',
        },
      }),
    })
    expect(retried.event).toEqual(firstObservation.event)
    expect(retried.duplicate).toContain('nothing appended')
    expect((await titan.ownerRefused({
      args: [
        'push',
        '--key',
        'parent',
        '--event-id',
        'first-session-observation',
        '--file',
        '-',
      ],
      input: JSON.stringify({ title: 'Unrelated write' }),
    })).code).toBe('IDEMPOTENCY_CONFLICT')
    const outside = await titan.owner({
      args: [
        'push',
        '--key',
        'outside-receipt',
        '--event-id',
        'outside-observation',
        '--file',
        '-',
      ],
      input: JSON.stringify({
        agent: {
          provider: 'claude',
          sessionId: 'receipt-only',
        },
      }),
    })
    expect((await titan.owner({
      args: [
        'push',
        '--key',
        'outside-receipt',
        '--event-id',
        'outside-observation',
        '--file',
        '-',
      ],
      input: JSON.stringify({
        agent: {
          provider: 'claude',
          sessionId: 'receipt-only',
        },
      }),
    })).event).toEqual(outside.event)
    expect((await titan.ownerRefused({
      args: [
        'push',
        '--key',
        '$sessions',
        '--event-id',
        'outside-observation',
        '--file',
        '-',
      ],
      input: JSON.stringify({ title: 'Unrelated write' }),
    })).code).toBe('IDEMPOTENCY_CONFLICT')
    const activity = {
      args: [
        'push',
        '--key',
        'observed',
        '--event-id',
        'activity-only',
        '--file',
        '-',
      ],
      input: JSON.stringify({ activity: 'working' }),
    }
    const seen = await titan.owner(activity)
    expect(await titan.owner(activity)).toMatchObject({
      duplicate: 'event id already applied; nothing appended',
      event: seen.event,
    })
    const result = await titan.owner({
      args: [
        'task',
        'show',
        'observed',
        '--full',
      ],
    })
    expect(result.task).toMatchObject({
      title: 'After',
      parentId: (await titan.task({ key: 'parent' })).id,
      project: 'shop',
      workspace: 'work',
      tags: ['review'],
      folder,
      activity: 'working',
    })
    await titan.owner({
      args: [
        'push',
        '--key',
        'observed',
        '--file',
        '-',
      ],
      input: JSON.stringify({
        parent: null,
        project: null,
        folder: null,
        agent: {
          provider: 'claude',
          sessionId: 'observed',
        },
      }),
    })
    const cleared = await titan.owner({
      args: [
        'task',
        'show',
        'observed',
        '--full',
      ],
    })
    expect(cleared.task.parentId).toBeUndefined()
    expect(cleared.task.project).toBeUndefined()
    expect(cleared.task.folder).toBeUndefined()
    await titan.owner({
      args: [
        'push',
        '--key',
        'parent',
        '--file',
        '-',
      ],
      input: JSON.stringify({
        title: 'Parent updated',
        agent: {
          provider: 'claude',
          sessionId: 'observed',
        },
      }),
    })
    expect((await titan.task({ key: 'observed' })).title).toBe('After')
    const parent = (await titan.owner({
      args: [
        'task',
        'show',
        'parent',
        '--full',
      ],
    })).task
    expect(parent.title).toBe('Parent updated')
    expect(parent.sessionIds ?? []).toEqual([])
    const stillAssigned = (await titan.owner({
      args: [
        'task',
        'show',
        'observed',
        '--full',
      ],
    })).task
    expect(stillAssigned.agent.sessionId).toBe('observed')
    await titan.owner({
      args: [
        'push',
        '--key',
        'observed',
        '--file',
        '-',
      ],
      input: JSON.stringify({
        agent: {
          provider: 'claude',
          sessionId: 'unassigned-observation',
        },
        activity: 'ended',
      }),
    })
    expect((await titan.task({ key: 'observed' })).status).toBe('running')
    expect((await titan.owner({
      args: [
        'task',
        'sessions',
      ],
    })).sessions).toContainEqual(expect.objectContaining({
      id: 'claude:unassigned-observation',
      task: 'none',
    }))
    await titan.owner({
      args: [
        'push',
        '--key',
        'observed',
        '--file',
        '-',
      ],
      input: JSON.stringify({
        title: null,
        agent: {
          provider: 'claude',
          sessionId: 'observed',
        },
      }),
    })
    expect((await titan.owner({
      args: [
        'task',
        'sessions',
      ],
    })).sessions).toContainEqual(expect.objectContaining({
      id: 'claude:observed',
      title: 'none',
    }))
    expect((await titan.task({ key: 'observed' })).title).toBe('observed')
    await titan.owner({
      args: [
        'push',
        '--key',
        'observed',
        '--file',
        '-',
      ],
      input: JSON.stringify({
        agent: {
          provider: 'claude',
          sessionId: 'observed',
        },
        autoTitle: {
          from: 'prompt',
          text: 'Read the export settings',
        },
      }),
    })
    expect((await titan.task({ key: 'observed' })).title).toBe('Read the export settings')
  },
)

test(
  'workers can manage task policies and receipts retain their notices on the card',
  async () => {
    const titan = await othrys.titan()
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'policies',
        '--title',
        'Policy defaults',
      ],
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'prerequisite',
        '--title',
        'Prerequisite',
      ],
    })
    const staying = await titan.owner({
      args: [
        'task',
        'move',
        'policies',
        '--to-titan',
        titan.id,
      ],
    })
    expect(staying.state).toBe('unchanged')
    expect(staying.notices).toBeDefined()
    const actor = [
      '--actor',
      'worker:policies',
    ]

    for (const args of [
      [
        'task',
        'depend',
        'policies',
        '--on',
        'prerequisite',
      ],
      [
        'task',
        'tools',
        'policies',
        '--grant',
        'browser',
      ],
      [
        'task',
        'landing',
        'policies',
        '--landing',
        'branch',
      ],
      [
        'task',
        'owner-ask',
        'policies',
        '--text',
        'Keep the result visible',
      ],
    ]) {
      const receipt = await titan.owner({
        args: [
          ...args,
          ...actor,
        ],
      })
      expect(receipt.notices).toEqual(expect.arrayContaining([
        expect.objectContaining({
          reason: expect.any(String),
          clear: expect.stringMatching(/\S/),
        }),
      ]))

      for (const notice of receipt.notices) {
        expect(notice.clear).not.toMatch(/\bothrys-axi\b/)
      }

      expect((await titan.task({ key: 'policies' })).notices).toEqual(expect.arrayContaining([expect.objectContaining({ reason: expect.any(String) })]))
      const saved = (await titan.owner({
        args: [
          'task',
          'show',
          'policies',
          '--full',
        ],
      })).task

      if (args[1] === 'depend') {
        expect(saved.prerequisites).toEqual([(await titan.task({ key: 'prerequisite' })).id])
      }

      if (args[1] === 'owner-ask') {
        expect(saved.ask).toContainEqual(expect.objectContaining({
          text: 'Keep the result visible',
          actor: 'worker:policies',
        }))
      }
    }

    const full = await titan.owner({
      args: [
        'task',
        'show',
        'policies',
        '--full',
      ],
    })
    expect(full.task.tools).toContain('browser')
    expect(full.task.landing).toEqual({
      landing: 'branch',
      merge: 'owner',
    })
    const batch = await operation({
      args: [
        'apply',
        '--file',
        '-',
        '--titan',
        titan.id,
      ],
      env: {
        ...process.env,
        OTHRYS_ACTOR: 'worker:policies',
        OTHRYS_TITAN: titan.id,
      },
      input: JSON.stringify({
        version: 1,
        changes: [
          {
            op: 'task.owner-ask',
            task: 'policies',
            text: 'Keep this additional instruction visible',
          },
          {
            op: 'task.brief',
            task: 'prerequisite',
            brief: 'Unrelated task instruction',
          },
        ],
      }),
    })
    expect(
      batch.status,
      batch.stdout,
    ).toBe(0)
    const unrelated = (await titan.owner({
      args: [
        'task',
        'show',
        'prerequisite',
        '--full',
      ],
    })).task
    expect(unrelated.notices ?? []).not.toContainEqual(expect.objectContaining({ reason: 'Ask recorded without a saved owner message' }))

    const released = await titan.ownerRefused({
      args: [
        'task',
        'release',
        'policies',
        '--reason',
        'Continue the task',
        ...actor,
      ],
    })
    expect(released.code).toBe('VALIDATION_ERROR')
    expect((await titan.task({ key: 'policies' })).pause).toBeUndefined()
    await titan.owner({
      args: [
        'task',
        'brief',
        'policies',
        '--intent',
        'Policy notices reviewed',
      ],
    })
    expect((await titan.owner({
      args: [
        'task',
        'show',
        'policies',
        '--full',
      ],
    })).task.notices).toEqual([])
    const overdue = await titan.owner({
      args: [
        'task',
        'remind',
        'policies',
        '2000-01-01T00:00:00Z',
      ],
    })
    expect(overdue.notices).toContainEqual(expect.objectContaining({ reason: 'Reminder time has passed; the reminder is due now' }))
    await titan.owner({
      args: [
        'task',
        'remind',
        'policies',
        'clear',
      ],
    })
    await titan.owner({
      args: [
        'outcome',
        'policies',
        'done',
        '--note',
        'Finished policy changes',
      ],
    })
    const stoppedRecurrence = await titan.owner({
      args: [
        'task',
        'remind',
        'policies',
        'in 1 hour',
        '--every',
        '1 hour',
        '--until',
        'task-done',
      ],
    })
    expect(stoppedRecurrence.notices).toContainEqual(expect.objectContaining({ reason: 'Task is already done; its recurring reminder stops immediately' }))
    expect((await titan.owner({
      args: [
        'task',
        'show',
        'policies',
        '--full',
      ],
    })).task.reminder).toBeUndefined()
  },
)
