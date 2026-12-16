import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join, basename } from 'node:path'
import { beforeAll, expect, test } from 'vitest'
import { startOthrys, until, type Othrys } from './setup/othrys.ts'
import { taskFolder } from './setup/task-folder.ts'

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
    const home = process.env.OTHRYS_HOME!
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
      what: 'the folder under the new project',
      check: () => existsSync(join(
        beta,
        'task.log',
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
    await othrys.restart()
    expect(basename(taskFolder({
      home,
      task,
    }))).toBe(task)
    expect((await titan.task({ key: task })).title).toBe('Follows its project')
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
    const home = process.env.OTHRYS_HOME!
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
