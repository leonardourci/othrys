// Runs for: apps/server/agents, apps/server/memory, apps/server/messages, apps/server/pauses, apps/server/titan, apps/server/workers, apps/web/src/pauses
import { readFileSync, rmSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { beforeAll, expect, onTestFinished, test } from 'vitest'
import { holdTitan, loadTitan } from '#store/store.ts'
import { withWriter } from '#store/writer.ts'
import { applyDecision } from '#store/decision.ts'
import { titanEvent } from '#titan/titan.ts'
import { readEvents } from '#store/event-log.ts'
import { taskChildren } from '#workers/task-runtime.ts'
import { requestPause } from '#pauses/request.ts'
import { recordPause } from '#pauses/change.ts'
import { workerLine } from '../setup/worker-log.ts'
import { legacyTaskPause } from '../setup/legacy.ts'
import { taskFolder } from '../setup/task-folder.ts'
import { othrys, startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'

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
    await app.restart({
      restored: { id: titan.id },
      whileStopped: async () => {
        await requestPause({
          titanId: titan.id,
          scope: { task: 'paused' },
          resume: false,
          meta: {
            actor: 'cli',
            at: '2026-12-21T10:00:00Z',
          },
        })
      },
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
    expect((await titan.ownerRefused({
      args: [
        'task',
        'start',
        'paused',
        '--via',
        'command',
      ],
    })).code).toBe('PAUSED')
    expect((await titan.ownerRefused({
      args: [
        'task',
        'continue',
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

test(
  'Stop everything closes the simultaneous Titan, worker, helper and tracked tool and preserves their pause',
  async () => {
    const titan = await app.titan()
    await titan.owner({
      args: [
        'titan',
        'set',
        '--helper',
        'auto',
      ],
    })
    const initial = await titan.chat({ text: 'Watch the simultaneous stop example' })
    await until({
      what: 'the initial Titan turn to end',
      check: () => initial.answered === 1,
    })
    const helperTurn = app.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Granted tasks:'),
      hold: true,
    })
    const workerTurn = app.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Keep the worker turn running'),
      hold: true,
    })
    const titanTurn = app.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Keep the Titan turn running'),
      hold: true,
    })
    onTestFinished(() => {
      helperTurn.release()
      workerTurn.release()
      titanTurn.release()
    })
    const { worker } = await titan.startTask({ key: 'simultaneous' })
    await workerLine({
      titan,
      key: 'simultaneous',
      line: 'blocked: Retry the synthetic check',
    })
    const helper = await until({
      what: 'the hosted helper to take the worker update',
      check: () => app.claude.sessions.find(session => session.env.OTHRYS_TITAN === titan.id
        && session.env.OTHRYS_ACTOR?.startsWith('helper:') && session.received.length > 0),
    })
    await titan.owner({
      args: [
        'task',
        'send',
        'simultaneous',
        '--harness',
        'claude',
        '--text',
        'Keep the worker turn running',
      ],
    })
    await until({
      what: 'the worker to take its held turn',
      check: () => worker.received.some(text => text.includes('Keep the worker turn running')),
    })
    const main = await titan.chat({ text: 'Keep the Titan turn running' })
    const task = await titan.task({ key: 'simultaneous' })
    const child = spawn(
      process.execPath,
      [
        '-e',
        'setInterval(() => {}, 1000)',
      ],
      {
        detached: true,
        stdio: 'ignore',
      },
    )
    onTestFinished(async () => {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGKILL')
        await until({
          what: 'the test tool to exit',
          check: () => child.exitCode !== null || child.signalCode !== null,
        })
      }
    })
    const children = taskChildren({
      titanId: titan.id,
      task: task.id,
    })
    await children.spawned({ child })
    children.associate({
      pid: child.pid!,
      task: task.id,
    })
    await titan.owner({ args: ['pause'] })
    await until({
      what: 'all managed work to stop',
      check: () => main.closed && worker.closed && helper.closed
        && (child.exitCode !== null || child.signalCode !== null),
    })
    const sessions = app.claude.sessions.filter(session => session.env.OTHRYS_TITAN === titan.id)
    await app.restart({ restored: { id: titan.id } })
    expect(app.claude.sessions.filter(session => session.env.OTHRYS_TITAN === titan.id))
      .toHaveLength(sessions.length)
    expect((await titan.ownerRefused({
      args: [
        'task',
        'start',
        task.id,
      ],
    })).code).toBe('PAUSED')
    await titan.owner({ args: ['resume'] })
    await until({
      what: 'only one worker resumption to arrive',
      check: () => app.claude.sessions.filter(session => session.cwd === worker.cwd)
        .flatMap(session => session.received)
        .filter(text => text.includes('Resumed after a pause')).length === 1,
    })
  },
)

test.each([
  { capture: 'scope' },
  { capture: 'enforcement' },
] as const)(
  'a late resume confirmation cannot erase newer interrupted work captured by $capture',
  async ({ capture }) => {
    const titan = await app.titan()
    const { worker } = await titan.startTask({ key: 'late-confirmation' })
    await until({
      what: 'the initial turn to end',
      check: () => worker.answered === 1,
    })
    const task = await titan.task({ key: 'late-confirmation' })
    const at = '2026-12-21T10:00:00Z'
    await withWriter({
      titanId: titan.id,
      fn: ({ writer }) => {
        const record = ({
          id,
          change,
        }: {
          id: string
          change: Parameters<typeof titanEvent>[0]['change']
        }) => applyDecision({
          writer,
          decision: titanEvent({
            state: writer.state,
            cardId: task.id,
            meta: {
              id,
              at,
              actor: 'othrys',
            },
            change,
          }),
        })
        record({
          id: 'first-stop',
          change: {
            type: 'scope.pause',
            data: {
              scope: { task: task.id },
              pause: {
                id: 'first-stop',
                at,
                actor: 'cli',
                reason: 'First stop',
              },
              stopped: [
                {
                  task: task.id,
                  jobs: ['first-job'],
                },
              ],
            },
          },
        })
        record({
          id: 'first-resume',
          change: {
            type: 'scope.pause',
            data: {
              scope: { task: task.id },
              pause: null,
            },
          },
        })
        record({
          id: 'second-stop',
          change: {
            type: 'scope.pause',
            data: {
              scope: { task: task.id },
              pause: {
                id: 'second-stop',
                at,
                actor: 'cli',
                reason: 'Second stop',
              },
              stopped: capture === 'scope' ? [
                {
                  task: task.id,
                  jobs: ['second-job'],
                },
              ] : [],
            },
          },
        })

        if (capture === 'enforcement') {
          record({
            id: 'second-stop:interrupted',
            change: {
              type: 'task.pause-interrupted',
              data: {
                pause: 'second-stop',
                jobs: ['second-job'],
              },
            },
          })
        }

        record({
          id: 'late-first-confirmation',
          change: {
            type: 'task.pause-resumed',
            data: { pause: 'first-stop' },
          },
        })
      },
    })
    await app.restart({ restored: { id: titan.id } })
    const saved = await titan.owner({
      args: [
        'task',
        'show',
        task.id,
        '--full',
      ],
    })
    expect(saved.task.pause.id).toBe('second-stop')
    expect(saved.task.interruptedWork).toEqual({
      id: 'second-stop',
      jobs: ['second-job'],
    })
    await titan.owner({
      args: [
        'resume',
        '--task',
        task.id,
      ],
    })
    await until({
      what: 'the newer interruption to resume with its own job context',
      check: () => app.claude.sessions.filter(session => session.cwd === worker.cwd)
        .flatMap(session => session.received)
        .some(text => text.includes('Resumed after a pause') && text.includes('second-job')),
    })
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
        oldLog = await legacyTaskPause({ task: legacy.id })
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
  'a project stop and its resume saved by one Titan reach another Titan that did not change',
  async () => {
    const first = await app.titan()
    const second = await app.titan()
    const folder = first.folder({ name: 'saved-by-one' })

    for (const titan of [
      first,
      second,
    ]) {
      await titan.owner({
        args: [
          'project',
          'add',
          folder,
        ],
      })
    }

    const recordInFirst = ({
      id,
      resume,
    }: {
      id: string
      resume: boolean
    }) => withWriter({
      titanId: first.id,
      fn: ({ writer }) => recordPause({
        writer,
        scope: { project: 'saved-by-one' },
        resume,
        meta: {
          id,
          actor: 'cli',
          at: '2026-12-21T10:00:00Z',
        },
      }),
    })
    const pauseInSecond = () => loadTitan({ titanId: second.id }).state.projectPauses?.['saved-by-one']

    await app.restart({
      restored: { id: second.id },
      whileStopped: async () => {
        const release = await holdTitan({
          titanId: second.id,
          changed: () => {},
        })

        try {
          expect(pauseInSecond()).toBeUndefined()
          await recordInFirst({
            id: 'stop-saved-by-one',
            resume: false,
          })
          expect(pauseInSecond()?.id).toBe('stop-saved-by-one')
          await recordInFirst({
            id: 'resume-saved-by-one',
            resume: true,
          })
          expect(pauseInSecond()).toBeUndefined()
        } finally {
          await release()
        }
      },
    })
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
    const chatLines = ({ titan }: { titan: Titan }) => readEvents({
      titanId: titan.id,
      types: ['titan.message'],
    }).flatMap(event => event.type === 'titan.message' && event.data.kind === 'divider' && !event.data.task
      ? [event.data.text] : [])
    expect(chatLines({ titan: first })).toEqual([
      'You paused shared-pause',
      'You resumed shared-pause',
    ])
    expect(chatLines({ titan: second })).toEqual([
      'You paused shared-pause',
      'You resumed shared-pause',
    ])
  },
)

test(
  'offline checks follow parent pauses, resume tombstones and a moved task, also for a sub-task and a card without a project',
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

    const create = async ({ args }: { args: string[] }) => (await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        ...args,
      ],
    })).card.id as string
    const unassigned = await create({
      args: [
        '--title',
        'Unassigned',
      ],
    })
    const child = await create({
      args: [
        '--title',
        'Child',
        '--parent',
        unassigned,
      ],
    })
    expect(taskFolder({ task: child })).toContain('/subtasks/')
    expect(taskFolder({ task: unassigned })).toContain('/projects/ideas/tasks/')

    const check = async ({ reasons }: { reasons: Record<string, string | undefined> }) => {
      const answers: Record<string, unknown> = {}
      await app.restart({
        restored: { id: titan.id },
        whileStopped: async () => {
          expect(taskFolder({ task })).toMatch(/projects\/offline-(one|two)\/tasks\/\d{4}-\d{2}-\d{2}-\d{4}--/)

          for (const id of Object.keys(reasons)) {
            rmSync(
              join(
                process.env.OTHRYS_HOME!,
                'runtime',
                'tasks',
                id,
                'task.json',
              ),
              { force: true },
            )
            const answer = await othrys({
              args: [
                'pause',
                '--task',
                id,
                '--check',
                '--json',
              ],
              env: {
                ...process.env,
                OTHRYS_TITAN: 'default',
              },
            })
            answers[id] = {
              status: answer.status,
              ...JSON.parse(answer.stdout),
            }
          }
        },
      })
      expect(answers).toEqual(Object.fromEntries(Object.entries(reasons).map(([
        id,
        reason,
      ]) => [
        id,
        reason ? {
          status: 3,
          mayRun: false,
          reason,
        } : {
          status: 0,
          mayRun: true,
        },
      ])))
    }

    await check({ reasons: { [task]: 'Titan offline' } })
    await titan.owner({ args: ['resume'] })
    await check({ reasons: { [task]: 'Project offline' } })
    await titan.owner({
      args: [
        'resume',
        '--project',
        'offline-one',
      ],
    })
    await check({ reasons: { [task]: 'Card offline' } })
    await titan.owner({
      args: [
        'task',
        'project',
        task,
        '--project',
        'offline-two',
      ],
    })
    await check({ reasons: { [task]: 'Card offline' } })
    await titan.owner({
      args: [
        'resume',
        '--task',
        task,
      ],
    })

    for (const id of [
      child,
      unassigned,
    ]) {
      await titan.owner({
        args: [
          'pause',
          '--task',
          id,
          '--reason',
          'Offline card pause',
        ],
      })
    }

    await check({
      reasons: {
        [task]: undefined,
        [child]: 'Offline card pause',
        [unassigned]: 'Offline card pause',
      },
    })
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
    const notices = readEvents({
      titanId: titan.id,
      types: ['titan.message'],
    })
      .flatMap(event => event.type === 'titan.message' && event.data.kind === 'divider'
        ? [event.data.text] : [])
    expect(notices.at(-1)).toBe('Stopped by titan, you asked: Pause the quoted card for review.')
  },
)

test(
  'a Titan-wide stop and resume put a divider only where work stopped or resumed, and in Titan\'s chat',
  async () => {
    const titan = await app.titan()
    const folder = titan.folder({ name: 'divider-running' })
    const heldTurn = app.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Keep this divider turn open'),
      hold: true,
    })
    onTestFinished(() => heldTurn.release())
    const running = (await titan.owner({
      args: [
        'task',
        'create',
        '--key',
        'running-card',
        '--title',
        'Running card',
        '--brief',
        'Keep this divider turn open',
        '--folder',
        folder,
      ],
    })).card.id as string
    const worker = await titan.agent({ cwd: folder })
    await until({
      what: 'the held turn to start',
      check: () => worker.received.length > 0,
    })
    const ids: Record<string, string> = {}

    for (const key of [
      'idle-card',
      'hidden-card',
    ]) {
      const created = await titan.owner({
        args: [
          'task',
          'create',
          '--no-start',
          '--key',
          key,
          '--title',
          key,
        ],
      })
      ids[key] = created.card.id as string
    }

    await titan.owner({
      args: [
        'task',
        'hide',
        ids['hidden-card'],
      ],
    })
    await titan.owner({ args: ['pause'] })
    await titan.owner({ args: ['resume'] })
    const dividers = readEvents({
      titanId: titan.id,
      types: ['titan.message'],
    })
      .flatMap(event => event.type === 'titan.message' && event.data.kind === 'divider'
        ? [`${event.data.task ?? 'titan'}:${event.data.text}`] : [])
    expect(dividers).toContain(`${running}:Stopped by you`)
    expect(dividers).toContain(`${running}:Resumed`)
    expect(dividers).toContain('titan:Stopped by you')
    expect(dividers.filter(divider => divider.startsWith(ids['idle-card']))).toEqual([])
    expect(dividers.filter(divider => divider.startsWith(ids['hidden-card']))).toEqual([])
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

    if (target === 'Titan') {
      await until({
        what: 'the paused compaction to run after the resume',
        check: () => loadTitan({ titanId: titan.id }).state.cards[task]?.compaction?.operations
          .some(operation => operation.state === 'running'),
      })
      compact.release()
    }

    await until({
      what: 'the held input to arrive after explicit resume',
      check: () => received().filter(text => text.includes('This message predates the pause')).length === 1,
    })
  },
)

test(
  'a /compact whose save a pause cuts saves again and compacts after the resume',
  async () => {
    const titan = await app.titan()
    const session = await titan.chat({ text: 'Open the session' })
    const save = 'Run the inscribe skill now'
    const behind = 'Sent behind the cut save'
    const saving = app.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes(save),
      hold: true,
    })
    onTestFinished(() => saving.release())
    app.claude.plan({
      titan: titan.id,
      text: '/compact',
      compacting: true,
      compactTo: 100,
    })
    const send = ({ text }: { text: string }) => titan.owner({
      args: [
        'send',
        '--text',
        text,
      ],
    })
    await send({ text: '/compact' })
    await until({
      what: 'the save to run',
      check: () => session.received.some(text => text.includes(save)),
    })
    await send({ text: behind })
    await titan.owner({ args: ['pause'] })
    await until({
      what: 'the paused session to close',
      check: () => session.closed,
    })
    await titan.owner({ args: ['resume'] })
    const steps = [
      save,
      '/compact',
      behind,
    ]
    const received = () => app.claude.sessions.filter(known => known.cwd === session.cwd)
      .flatMap(known => known.received)
      .flatMap(text => steps.find(step => text.includes(step)) ?? [])
    await until({
      what: 'the message behind the compaction to arrive',
      check: () => received().includes(behind),
    })
    expect(received()).toEqual([
      save,
      ...steps,
    ])
  },
)

test(
  'a refused Codex resumption retains stopped-job context until a confirmed retry',
  async () => {
    const titan = await app.titan()
    const folder = titan.folder({ name: 'resume-retry' })
    const held = app.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Keep the pause-refusal job running'),
      hold: true,
      background: ['pause-refusal-job'],
    })
    onTestFinished(() => held.release())
    await titan.owner({
      args: [
        'task',
        'create',
        '--key',
        'resume-retry',
        '--title',
        'Retry interrupted work',
        '--brief',
        'Keep the pause-refusal job running',
        '--folder',
        folder,
      ],
    })
    const task = await titan.task({ key: 'resume-retry' })
    const worker = await titan.agent({ cwd: folder })
    const saved = async () => (await titan.owner({
      args: [
        'task',
        'show',
        task.id,
        '--full',
      ],
    })).task
    await until({
      what: 'the worker to take its running input',
      check: () => worker.received.length > 0,
    })
    await titan.owner({
      args: [
        'pause',
        '--task',
        task.id,
      ],
    })
    const args = [
      'task',
      'send',
      task.id,
      '--harness',
      'codex',
      '--text',
      'Resume the saved job result',
      '--event-id',
      'resume-refused-once',
    ]
    app.codex.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Resume the saved job result'),
      refuse: true,
    })
    await titan.owner({ args })
    await until({
      what: 'the first resume input to be refused',
      check: async () => (await saved()).replies
        ?.some((reply: {
          id: string
          state: string
        }) => reply.id === 'resume-refused-once' && reply.state === 'failed'),
    })
    expect((await saved()).interruptedWork.jobs.join(', ')).toContain('pause-refusal-job')
    await titan.owner({ args })
    await until({
      what: 'the retry to confirm and clear interrupted work',
      check: async () => {
        const current = await saved()

        return !current.interruptedWork && current.replies
          ?.some((reply: {
            id: string
            state: string
          }) => reply.id === 'resume-refused-once' && reply.state === 'delivered')
      },
    })
    const received = app.codex.sessions.flatMap(session => session.received)
      .filter(text => text.includes('Resume the saved job result'))
    expect(received.at(-1)).toContain('pause-refusal-job')
    expect(received.at(-1)?.match(/Resumed after a pause/g)).toHaveLength(1)
    await titan.owner({ args })
    expect(app.codex.sessions.flatMap(session => session.received)
      .filter(text => text.includes('Resume the saved job result'))).toHaveLength(received.length)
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

test(
  'the owner\'s resume leaves done and cancelled tasks asleep and continues a reopened one',
  async () => {
    const titan = await app.titan()
    const keys = [
      'done',
      'cancelled',
      'reopened',
    ]
    const folders = new Map<string, string>()

    for (const key of keys) {
      const held = app.claude.plan({
        titan: titan.id,
        match: ({ text }) => text.includes(`Hold ${key} work`),
        hold: true,
      })
      onTestFinished(() => held.release())
      const folder = titan.folder({ name: key })
      folders.set(
        key,
        folder,
      )
      await titan.owner({
        args: [
          'task',
          'create',
          '--key',
          key,
          '--title',
          key,
          '--brief',
          `Hold ${key} work`,
          '--folder',
          folder,
        ],
      })
      const worker = await titan.agent({ cwd: folder })
      await until({
        what: 'the worker to start',
        check: () => worker.received.length > 0,
      })
    }

    const received = ({ key }: { key: string }) => app.claude.sessions
      .filter(session => session.cwd === folders.get(key))
      .flatMap(session => session.received)
    await titan.owner({ args: ['pause'] })

    for (const key of keys) {
      await titan.owner({
        args: [
          'outcome',
          key,
          key === 'done' ? 'done' : 'cancelled',
        ],
      })
    }

    await titan.owner({
      args: [
        'outcome',
        'reopened',
        '--clear',
      ],
    })
    await app.restart({ restored: { id: titan.id } })
    await titan.owner({ args: ['resume'] })
    await until({
      what: 'the reopened task to continue',
      check: () => received({ key: 'reopened' }).some(text => text.includes('Read the current task state and continue')),
    })
    expect(received({ key: 'done' })).toHaveLength(1)
    expect(received({ key: 'cancelled' })).toHaveLength(1)
    const resumed = readEvents({
      titanId: titan.id,
      types: ['titan.message'],
    })
      .flatMap(event => event.type === 'titan.message' && event.data.kind === 'divider' && event.data.text === 'Resumed'
        ? [event.data.task] : [])
    expect(resumed).toContain((await titan.task({ key: 'reopened' })).id)
    expect(resumed).not.toContain((await titan.task({ key: 'done' })).id)

    await titan.owner({
      args: [
        'task',
        'send',
        'done',
        '--harness',
        'claude',
        '--text',
        'Explain the finished result',
      ],
    })
    await until({
      what: 'a message sent on purpose to reach the finished task',
      check: () => received({ key: 'done' }).some(text => text.includes('Explain the finished result')),
    })
    expect(received({ key: 'done' })).toHaveLength(2)
    expect(received({ key: 'done' })[1]).not.toContain('Resumed after a pause')
  },
)

test(
  'a worker that cannot start at Resume says why on its card and to Titan, and the workers after it go on',
  async () => {
    const titan = await app.titan()
    const session = await titan.chat({ text: 'Watch the stopped work' })
    await until({
      what: 'Titan to finish its opening turn',
      check: () => session.answered === session.received.length,
    })
    const folders = new Map<string, string>()

    for (const key of [
      'folder-gone',
      'goes-on',
    ]) {
      const { folder } = await titan.startTask({ key })
      const held = app.claude.plan({
        titan: titan.id,
        match: ({ text }) => text.includes(`Keep ${key} busy`),
        hold: true,
      })
      onTestFinished(() => held.release())
      await titan.owner({
        args: [
          'task',
          'send',
          key,
          '--harness',
          'claude',
          '--text',
          `Keep ${key} busy`,
        ],
      })
      await until({
        what: `${key} to be in its turn`,
        check: () => app.claude.sessions.some(worker => worker.cwd === folder
          && worker.received.some(text => text.includes(`Keep ${key} busy`))),
      })
      folders.set(
        key,
        folder,
      )
    }

    await titan.owner({ args: ['pause'] })
    rmSync(
      folders.get('folder-gone')!,
      { recursive: true },
    )
    await titan.owner({ args: ['resume'] })
    await until({
      what: 'the worker after the failed one to go on',
      check: () => app.claude.sessions.some(worker => worker.cwd === folders.get('goes-on')
        && worker.received.some(text => text.includes('continue the work that was stopped'))),
    })
    const gone = await titan.task({ key: 'folder-gone' })
    await until({
      what: 'Titan to hear which worker did not restart',
      check: () => app.claude.sessions.some(candidate => candidate.env.OTHRYS_TITAN === titan.id
        && candidate.received.some(text => text.includes(`Not restarted: ${gone.id} (`))),
    })
    const card = loadTitan({ titanId: titan.id }).state.cards[gone.id]
    expect(card?.attention.map(item => item.text).join('\n')).toContain('Could not go on with the stopped work')
  },
)
