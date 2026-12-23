import { taskFolder } from './setup/task-folder.ts'
import { existsSync, lstatSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, onTestFinished, test, vi } from 'vitest'
import { nativeHome } from '#core/native-home.ts'
import { startOthrys, until, type Othrys } from './setup/othrys.ts'

vi.mock(
  'node:fs',
  async () => {
    const filesystem = await vi.importActual<typeof import('node:fs')>('node:fs')

    return {
      ...filesystem,
      lstatSync: vi.fn(filesystem.lstatSync),
      readFileSync: vi.fn(filesystem.readFileSync),
    }
  },
)

const taskJsonReads = () => vi.mocked(readFileSync).mock.calls
  .filter(([path]) => String(path).endsWith('task.json')).length

const stateFileLstatCalls = () => vi.mocked(lstatSync).mock.calls
  .filter(([path]) => String(path).endsWith('state.md')).length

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
    vi.mocked(lstatSync).mockClear()
    home.writeTaskStatesNow({ titan: titan.id })
    expect(stateFileLstatCalls()).toBe(0)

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
    expect(stateFileLstatCalls()).toBeLessThan(paths.length)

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

test(
  'a pass that has many files to write puts back a few and lets the loop run before the rest',
  async () => {
    vi.useFakeTimers({
      toFake: ['Date'],
      now: Date.now(),
    })
    onTestFinished(() => {
      vi.useRealTimers()
    })
    const titan = await app.titan()
    const paths: string[] = []

    for (let count = 0; count < 20; count += 1) {
      const created = await titan.owner({
        args: [
          'task',
          'create',
          '--no-start',
          '--title',
          `Piece ${count}`,
        ],
      })
      paths.push(join(
        taskFolder({ task: created.card.id as string }),
        'state.md',
      ))
    }

    const home = nativeHome()
    home.writeTaskStatesNow({ titan: titan.id })

    for (const path of paths) {
      rmSync(path)
    }

    vi.setSystemTime(Date.now() + 61_000)
    home.writeTaskStatesNow({ titan: titan.id })
    expect(paths.filter(path => existsSync(path)).length).toBeLessThan(paths.length)
    await until({
      what: 'the remaining state files to be written',
      check: () => paths.every(path => existsSync(path)),
    })
  },
)

test(
  'a pass checks the task.json of live cards only, and of a hidden card when the commit names it or the sweep is due',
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

    for (const title of [
      'Live',
      'Hidden one',
      'Hidden two',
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
      tasks.push(created.card.id as string)
    }

    for (const task of tasks.slice(1)) {
      await titan.owner({
        args: [
          'task',
          'hide',
          task,
        ],
      })
    }

    const home = nativeHome()
    home.writeTaskStatesNow({ titan: titan.id })
    vi.mocked(readFileSync).mockClear()
    home.writeTaskStatesNow({ titan: titan.id })
    expect(taskJsonReads()).toBe(1)
    vi.mocked(readFileSync).mockClear()
    home.writeTaskStatesNow({
      titan: titan.id,
      changed: [tasks[1]],
    })
    expect(taskJsonReads()).toBe(2)
    vi.mocked(readFileSync).mockClear()
    vi.setSystemTime(Date.now() + 61_000)
    home.writeTaskStatesNow({ titan: titan.id })
    expect(taskJsonReads()).toBe(3)
  },
)
