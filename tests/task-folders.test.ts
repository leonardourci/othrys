import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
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
    const alpha = join(
      home,
      'projects',
      'alpha',
      'tasks',
      task,
    )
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
      task,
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
    const destination = join(
      scratchHome(),
      'projects',
      project,
      'tasks',
      task,
    )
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
