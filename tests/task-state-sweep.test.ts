import { taskFolder } from './setup/task-folder.ts'
import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, onTestFinished, test, vi } from 'vitest'
import { nativeHome } from '#core/native-home.ts'
import { startOthrys, type Othrys } from './setup/othrys.ts'

const stats = vi.hoisted(() => ({ states: 0 }))

vi.mock(
  'node:fs',
  async importOriginal => {
    const original = await importOriginal<typeof import('node:fs')>()

    return {
      ...original,
      lstatSync: ((
        path: string,
        options: object,
      ) => {
        if (String(path).endsWith('state.md')) {
          stats.states += 1
        }

        return original.lstatSync(
          path,
          options,
        )
      }) as typeof original.lstatSync,
    }
  },
)

let app: Othrys

beforeAll(async () => {
  app = await startOthrys()
})

test(
  'a pass that changes no card makes no file calls, a changed card costs its own, and the next sweep puts back a deleted file in each Titan',
  async () => {
    vi.useFakeTimers({
      toFake: ['Date'],
      now: Date.now(),
    })
    onTestFinished(() => {
      vi.useRealTimers()
    })
    const titan = await app.titan()
    const tasks: string[] = []
    const paths: string[] = []

    for (const title of [
      'First',
      'Second',
      'Third',
    ]) {
      const created = await titan.owner({
        args: [
          'task',
          'create',
          '--no-start',
          '--title',
          title,
        ],
      })
      const task = created.card.id as string
      tasks.push(task)
      paths.push(join(
        taskFolder({ task }),
        'state.md',
      ))
    }

    const home = nativeHome()
    home.writeTaskStatesNow({ titan: titan.id })
    stats.states = 0
    home.writeTaskStatesNow({ titan: titan.id })
    expect(stats.states).toBe(0)

    await titan.owner({
      args: [
        'task',
        'rename',
        tasks[0],
        '--title',
        'First renamed',
      ],
    })
    expect(readFileSync(
      paths[0],
      'utf8',
    )).toContain('First renamed')
    expect(stats.states).toBeLessThan(paths.length)

    const other = await app.titan()
    const otherCreated = await other.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Other Titan task',
      ],
    })
    const otherPath = join(
      taskFolder({ task: otherCreated.card.id as string }),
      'state.md',
    )

    rmSync(paths[1])
    rmSync(otherPath)
    home.writeTaskStatesNow({ titan: titan.id })
    expect(() => readFileSync(paths[1])).toThrow()
    vi.setSystemTime(Date.now() + 61_000)
    home.writeTaskStatesNow({ titan: titan.id })
    home.writeTaskStatesNow({ titan: other.id })
    expect(readFileSync(
      paths[1],
      'utf8',
    )).toContain('Second')
    expect(readFileSync(
      otherPath,
      'utf8',
    )).toContain('Other Titan task')
  },
)
