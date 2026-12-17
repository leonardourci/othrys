import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { beforeAll, expect, test } from 'vitest'
import { loadTitan } from '#core/store.ts'
import { startOthrys, until, type Othrys } from './setup/othrys.ts'
import { scratchHome, taskFolder } from './setup/task-folder.ts'
import { appendRecords, appendToolCalls } from './setup/transcripts.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys({ taskFilesRecheckMs: 500 })
})

test(
  'a task folder follows its project, leaves a stub whose worker.log is the same file, and the task survives a restart',
  async () => {
    const titan = await othrys.titan()

    for (const name of [
      'alpha',
      'beta',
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
        '--title',
        'Follows its project',
        '--project',
        'alpha',
      ],
    })
    const task = created.card.id as string
    const home = scratchHome()
    const alpha = taskFolder({
      home,
      task,
    })
    expect(alpha).toMatch(/projects\/alpha\/tasks\/\d{4}-\d{2}-\d{2}-\d{4}--[0-9a-f-]{36}$/)
    expect(existsSync(join(
      alpha,
      'task.log',
    ))).toBe(true)
    const report = join(
      alpha,
      'worker.log',
    )
    appendFileSync(
      report,
      'note: before move\n',
    )
    await titan.owner({
      args: [
        'task',
        'project',
        task,
        '--project',
        'beta',
      ],
    })
    const beta = join(
      home,
      'projects',
      'beta',
      'tasks',
      basename(alpha),
    )
    await until({
      what: 'the new task folder and the report link at the old path',
      check: () => existsSync(join(
        beta,
        'task.log',
      )) && existsSync(report) && existsSync(join(
        alpha,
        'moved',
      )),
    })
    expect(existsSync(join(
      alpha,
      'task.log',
    ))).toBe(false)
    expect(readFileSync(
      join(
        alpha,
        'moved',
      ),
      'utf8',
    ).trim()).toBe(beta)
    expect(taskFolder({
      home,
      task,
    })).toBe(beta)
    appendFileSync(
      report,
      'note: after move\n',
    )
    expect(readFileSync(
      join(
        beta,
        'worker.log',
      ),
      'utf8',
    )).toContain('note: after move\n')
    await othrys.restart()
    expect(taskFolder({
      home,
      task,
    })).toBe(beta)
    expect((await titan.task({ key: task })).title).toBe('Follows its project')
  },
)

test(
  'a task with no project is in the Ideas column folder and is found after a restart',
  async () => {
    const titan = await othrys.titan()
    const task = (await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'An idea',
      ],
    })).card.id as string
    const home = scratchHome()
    const idea = taskFolder({
      home,
      task,
    })
    expect(idea).toMatch(/projects\/ideas\/tasks\/\d{4}-\d{2}-\d{2}-\d{4}--[0-9a-f-]{36}$/)
    await othrys.restart()
    expect((await titan.task({ key: task })).title).toBe('An idea')
  },
)

test(
  'task.json holds the card, is rewritten only when a card field changes and is rebuilt when missing',
  async () => {
    const titan = await othrys.titan()
    const key = 'card-json'
    const { worker } = await titan.startTask({ key })
    const task = (await titan.task({ key })).id as string
    const path = join(
      taskFolder({
        home: scratchHome(),
        task,
      }),
      'task.json',
    )
    const read = () => JSON.parse(readFileSync(
      path,
      'utf8',
    ))
    await until({
      what: 'task.json to be written',
      check: () => existsSync(path),
    })
    expect(read()).toMatchObject({
      v: 1,
      id: task,
      title: 'Task card-json',
      goal: 'Brief for card-json',
      titan: titan.id,
      parent: null,
      outcome: null,
      log: 'task.log',
    })
    await titan.owner({
      args: [
        'task',
        'rename',
        task,
        '--title',
        'Renamed card',
      ],
    })
    await until({
      what: 'the new title in task.json',
      check: () => read().title === 'Renamed card',
    })
    appendFileSync(
      join(
        worker.env.OTHRYS_TASK_DIR!,
        'worker.log',
      ),
      'needs-you: Which input?\n',
    )
    await until({
      what: 'the needs-you status in task.json',
      check: () => read().status === 'needs-you',
    })
    const before = statSync(path)
    await othrys.restart()
    await until({
      what: 'the task after the restart',
      check: async () => (await titan.task({ key: task })).title === 'Renamed card',
    })
    expect(statSync(path).ino).toBe(before.ino)
    expect(statSync(path).mtimeMs).toBe(before.mtimeMs)
    rmSync(path)
    await othrys.restart()
    await until({
      what: 'task.json to be rebuilt',
      check: () => existsSync(path),
    })
    expect(read()).toMatchObject({
      title: 'Renamed card',
      status: 'needs-you',
    })
  },
)

test(
  'task.json has no status before a worker starts and reads waiting once the task is held',
  async () => {
    const titan = await othrys.titan()
    const task = (await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Held before it starts',
      ],
    })).card.id as string
    const path = join(
      taskFolder({
        home: scratchHome(),
        task,
      }),
      'task.json',
    )
    const readStatus = () => JSON.parse(readFileSync(
      path,
      'utf8',
    )).status
    await until({
      what: 'task.json of the task that has not started',
      check: () => existsSync(path),
    })
    expect(readStatus()).toBeNull()
    await titan.owner({
      args: [
        'task',
        'hold',
        task,
        '--reason',
        'Wait for the owner',
      ],
    })
    await until({
      what: 'the waiting status in task.json',
      check: () => readStatus() === 'waiting',
    })
  },
)

test(
  'a hand edit of task.json changes the title and tags, a bad file is left alone and other fields are written back',
  async () => {
    const titan = await othrys.titan()
    const key = 'json-edits'
    const { worker } = await titan.startTask({ key })
    const task = (await titan.task({ key })).id as string
    const path = join(
      taskFolder({
        home: scratchHome(),
        task,
      }),
      'task.json',
    )
    const report = join(
      worker.env.OTHRYS_TASK_DIR!,
      'worker.log',
    )
    let notes = 0

    const runStatePassWithWorkerLine = async () => {
      notes += 1
      appendFileSync(
        report,
        `note: pass ${notes}\n`,
      )
      await until({
        what: `worker line ${notes} to reach the card`,
        check: async () => (await titan.owner({
          args: [
            'task',
            'show',
            task,
            '--full',
          ],
        })).task.workerLog?.latest.text === `pass ${notes}`,
      })
    }

    const read = () => JSON.parse(readFileSync(
      path,
      'utf8',
    ))
    await until({
      what: 'task.json to be written',
      check: () => existsSync(path),
    })

    writeFileSync(
      path,
      `${JSON.stringify({
        ...read(),
        status: 'done',
      })}\n`,
    )
    await runStatePassWithWorkerLine()
    await until({
      what: 'a hand-set status with no title or tags change to be written back',
      check: () => read().status !== 'done',
    })

    writeFileSync(
      path,
      `${JSON.stringify({
        ...read(),
        title: 'Edited by hand',
        tags: [
          'hand',
          'edited',
        ],
        status: 'done',
      })}\n`,
    )
    await runStatePassWithWorkerLine()
    await until({
      what: 'the hand edit to reach the card',
      check: async () => (await titan.task({ key: task })).title === 'Edited by hand',
    })
    await until({
      what: 'the derived status to be written back',
      check: () => read().status !== 'done' && read().tags.join() === 'hand,edited',
    })
    expect(read().title).toBe('Edited by hand')

    writeFileSync(
      path,
      '{ not json',
    )
    await runStatePassWithWorkerLine()
    expect(readFileSync(
      path,
      'utf8',
    )).toBe('{ not json')

    writeFileSync(
      path,
      `${JSON.stringify({
        id: task,
        v: 1,
        title: 'Fixed by hand',
        status: null,
        tags: [],
      })}\n`,
    )
    await runStatePassWithWorkerLine()
    await until({
      what: 'the fixed file to reach the card',
      check: async () => (await titan.task({ key: task })).title === 'Fixed by hand',
    })
  },
)

test(
  'a hand edit of task.json on an idle Titan reaches the card without any other change',
  async () => {
    const titan = await othrys.titan()
    const task = (await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Idle title',
      ],
    })).card.id as string
    const path = join(
      taskFolder({
        home: scratchHome(),
        task,
      }),
      'task.json',
    )
    await until({
      what: 'task.json to be written',
      check: () => existsSync(path),
    })
    writeFileSync(
      path,
      `${JSON.stringify({
        ...JSON.parse(readFileSync(
          path,
          'utf8',
        )),
        title: 'Edited while idle',
      })}\n`,
    )
    await until({
      what: 'the idle edit to reach the card',
      check: async () => (await titan.task({ key: task })).title === 'Edited while idle',
    })
  },
)

test(
  'a worker receives the new task folder in a message when the project changes',
  async () => {
    const titan = await othrys.titan()
    const project = 'worker-destination'
    await titan.owner({
      args: [
        'project',
        'add',
        titan.folder({ name: project }),
      ],
    })
    const created = await titan.owner({
      args: [
        'task',
        'create',
        '--title',
        'Follow the new project folder',
        '--brief',
        'Read the task record.',
      ],
    })
    const task = created.card.id as string
    await titan.owner({
      args: [
        'task',
        'project',
        task,
        '--project',
        project,
      ],
    })
    await until({
      what: 'the task folder in the new project',
      check: () => taskFolder({
        home: scratchHome(),
        task,
      }).includes(`projects/${project}/tasks/`),
    })
    const destination = taskFolder({
      home: scratchHome(),
      task,
    })
    await until({
      what: 'a recorded worker message naming the new folder',
      check: () => {
        const card = loadTitan({ titanId: titan.id }).state.cards[task]

        return JSON.stringify([
          card?.replies,
          card?.steering,
        ]).includes(destination)
      },
    })
  },
)

test(
  'a sub-task worker is told its new folder when its parent changes project',
  async () => {
    const titan = await othrys.titan()
    const project = 'carried-destination'
    await titan.owner({
      args: [
        'project',
        'add',
        titan.folder({ name: project }),
      ],
    })
    const create = async ({
      title,
      parent,
    }: {
      title: string
      parent?: string
    }) => (await titan.owner({
      args: [
        'task',
        'create',
        '--title',
        title,
        '--brief',
        'Read the task record.',
        ...parent ? [
          '--parent',
          parent,
        ] : [],
      ],
    })).card.id as string
    const parent = await create({ title: 'Carrying parent' })
    const child = await create({
      title: 'Carried child',
      parent,
    })
    await titan.owner({
      args: [
        'task',
        'project',
        parent,
        '--project',
        project,
      ],
    })
    await until({
      what: 'the sub-task folder in the new project',
      check: () => taskFolder({
        home: scratchHome(),
        task: child,
      }).includes(`projects/${project}/tasks/`),
    })
    const destination = taskFolder({
      home: scratchHome(),
      task: child,
    })
    await until({
      what: 'a recorded message to the sub-task worker naming its new folder',
      check: () => {
        const card = loadTitan({ titanId: titan.id }).state.cards[child]

        return JSON.stringify([
          card?.replies,
          card?.steering,
        ]).includes(destination)
      },
    })
  },
)

test(
  'sub-task folders sit one level inside their parent, are found after a restart and move only with the parent',
  async () => {
    const titan = await othrys.titan()
    const project = 'subtask-home'

    for (const name of [
      project,
      'subtask-elsewhere',
    ]) {
      await titan.owner({
        args: [
          'project',
          'add',
          titan.folder({ name }),
        ],
      })
    }

    const create = async ({
      title,
      parent,
    }: {
      title: string
      parent?: string
    }) => (await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        title,
        '--project',
        project,
        ...parent ? [
          '--parent',
          parent,
        ] : [],
      ],
    })).card.id as string
    const home = scratchHome()
    const parent = await create({ title: 'Parent task' })
    const child = await create({
      title: 'Child task',
      parent,
    })
    const parentDir = taskFolder({
      home,
      task: parent,
    })
    const childDir = taskFolder({
      home,
      task: child,
    })
    expect(childDir).toBe(join(
      parentDir,
      'subtasks',
      basename(childDir),
    ))
    expect(basename(childDir)).toMatch(/^\d{4}-\d{2}-\d{2}-\d{4}--[0-9a-f-]{36}$/)
    const detached = await create({
      title: 'Detached sub-task',
      parent,
    })
    await titan.owner({
      args: [
        'task',
        'parent',
        detached,
        'none',
      ],
    })
    const underDetached = await create({
      title: 'Under a detached sub-task',
      parent: detached,
    })
    await othrys.restart()
    expect((await titan.task({ key: child })).title).toBe('Child task')
    expect((await titan.task({ key: underDetached })).title).toBe('Under a detached sub-task')
    await titan.owner({
      args: [
        'task',
        'project',
        child,
        '--project',
        'subtask-elsewhere',
      ],
    })
    await titan.owner({
      args: [
        'task',
        'project',
        parent,
        '--project',
        'subtask-elsewhere',
      ],
    })
    await until({
      what: 'the parent and its sub-task to move together',
      check: () => taskFolder({
        home,
        task: parent,
      }).includes('subtask-elsewhere'),
    })
    expect(taskFolder({
      home,
      task: child,
    })).toBe(join(
      taskFolder({
        home,
        task: parent,
      }),
      'subtasks',
      basename(childDir),
    ))
    await titan.owner({
      args: [
        'task',
        'rename',
        child,
        '--title',
        'Child task after the move',
      ],
    })
    expect((await titan.task({ key: child })).title).toBe('Child task after the move')
  },
)

test(
  'a server started on a home with the old task folders moves them into the new layout and keeps the originals',
  async () => {
    const titan = await othrys.titan()
    const created = await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Written in the old layout',
      ],
    })
    const task = created.card.id as string
    const home = scratchHome()
    const old = join(
      home,
      'titans',
      titan.id,
      'tasks',
      task,
    )
    await othrys.restart({
      whileStopped: () => {
        mkdirSync(
          join(
            old,
            '..',
          ),
          { recursive: true },
        )
        renameSync(
          taskFolder({
            home,
            task,
          }),
          old,
        )
        rmSync(
          join(
            old,
            'owner',
          ),
          { force: true },
        )
        writeFileSync(
          join(
            home,
            'home-format.json',
          ),
          JSON.stringify({ version: 1 }),
        )
      },
    })

    expect((await titan.task({ key: task })).title).toBe('Written in the old layout')
    expect(existsSync(join(
      old,
      'task.log',
    ))).toBe(true)
    expect(taskFolder({
      home,
      task,
    })).not.toBe(old)
    expect(JSON.parse(readFileSync(
      join(
        home,
        'home-format.json',
      ),
      'utf8',
    ))).toEqual({ version: 2 })
  },
)

test(
  'a finished worker turn leaves its messages in task.log as chat lines beside the decisions',
  async () => {
    const titan = await othrys.titan()
    const key = 'task-chat'
    const { worker } = await titan.startTask({ key })
    const task = (await titan.task({ key })).id as string
    await appendRecords({
      session: worker,
      records: [
        {
          type: 'assistant',
          content: [
            {
              type: 'text',
              text: 'I read the brief and started on it.',
            },
          ],
        },
      ],
    })
    await appendToolCalls({
      session: worker,
      tools: 1,
    })
    await titan.owner({
      args: [
        'send',
        '--task',
        task,
        '--to-owner',
        '--actor',
        'titan',
        '--text',
        'Which result do you prefer?',
      ],
    })
    await titan.owner({
      args: [
        'send',
        '--task',
        task,
        '--text',
        'How is it going?',
      ],
    })
    const log = join(
      taskFolder({
        home: scratchHome(),
        task,
      }),
      'task.log',
    )
    const chatLines = () => readFileSync(
      log,
      'utf8',
    ).split('\n')
      .filter(line => line.includes('"t":"chat"'))
      .map(line => JSON.parse(line))
    await until({
      what: 'the worker chat in task.log',
      check: () => chatLines().some(line => line.text === 'I read the brief and started on it.')
        && chatLines().some(line => line.kind === 'agent' && line.text === 'Which result do you prefer?'),
    })
    const lines = chatLines()
    expect(lines.find(line => line.text === 'I read the brief and started on it.')?.kind).toBe('agent')

    const fullOutput = ({ pointer }: { pointer: string }) => {
      const found = /^(\d{4}-\d{2}\.log)@(\d+)\+(\d+)$/.exec(pointer)
      expect.assert(found)
      const start = Number(found[2])
      const bytes = readFileSync(join(
        dirname(log),
        'outputs',
        found[1],
      )).subarray(
        start,
        start + Number(found[3]),
      )

      return JSON.parse(bytes.toString('utf8'))
    }

    const toolOutputs = lines.filter(line => line.kind === 'tool').map(line => fullOutput({ pointer: line.full }))
    expect(toolOutputs).toContainEqual(expect.stringContaining('echo 0'))
    expect(lines.every(line => line.v === 1 && line.by === 'daemon')).toBe(true)
    const ids = lines.map(line => line.id)
    expect(new Set(ids).size).toBe(ids.length)
    await othrys.restart()
    await titan.owner({
      args: [
        'task',
        'rename',
        task,
        '--title',
        'After chat',
      ],
    })
    expect((await titan.task({ key: task })).title).toBe('After chat')
    expect(chatLines().map(line => line.id)).toEqual(ids)
  },
)
