import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { beforeAll, expect, test } from 'vitest'
import { loadTitan } from '#core/store.ts'
import { startOthrys, until, type Othrys } from './setup/othrys.ts'
import { scratchHome, taskFolder } from './setup/task-folder.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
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
  'a task with no project is in the Ideas column folder, found after a restart, and keeps its folder name when it joins a project',
  async () => {
    const titan = await othrys.titan()
    await titan.owner({
      args: [
        'project',
        'add',
        titan.folder({ name: 'ideas-roundtrip' }),
      ],
    })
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

    await titan.owner({
      args: [
        'task',
        'project',
        task,
        '--project',
        'ideas-roundtrip',
      ],
    })
    await until({
      what: 'the task folder in the project',
      check: () => taskFolder({
        home,
        task,
      }).includes('projects/ideas-roundtrip/tasks/'),
    })
    expect(basename(taskFolder({
      home,
      task,
    }))).toBe(basename(idea))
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
