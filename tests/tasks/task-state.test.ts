// Runs for: apps/server/chat, apps/server/memory, apps/server/messages, apps/server/tasks, apps/server/titan
import { othrysHome } from '#store/paths.ts'
import { loadTitan } from '#store/store.ts'
import { writeTaskStateSteps } from '#tasks/state-file.ts'
import { finishLoading } from '#store/loading.ts'
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, test } from 'vitest'
import { nativeHome } from '#store/native-home.ts'
import { useFakeClock } from '../setup/clock.ts'
import { startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'
import { taskFolder } from '../setup/task-folder.ts'

const SWEEP_MS = 61_000

let app: Othrys

beforeAll(async () => {
  app = await startOthrys()
})

const freezeClockAndPrepareNextSweep = () => {
  const now = Date.parse('2099-01-01T00:00:00.000Z')
  const clock = useFakeClock({
    now: new Date(now).toISOString(),
    dateOnly: true,
  })

  return () => clock.set({ at: new Date(now + SWEEP_MS).toISOString() })
}

const create = async ({
  titan,
  title,
}: {
  titan: Titan
  title: string
}) => {
  const { card } = await titan.owner({
    args: [
      'task',
      'create',
      '--no-start',
      '--title',
      title,
    ],
  })
  const folder = taskFolder({ task: card.id as string })

  return {
    id: card.id as string,
    state: join(
      folder,
      'state.md',
    ),
    json: join(
      folder,
      'task.json',
    ),
  }
}

const rename = async ({
  titan,
  task,
  title,
}: {
  titan: Titan
  task: string
  title: string
}) => await titan.owner({
  args: [
    'task',
    'rename',
    task,
    '--title',
    title,
  ],
})

test(
  'restart keeps unchanged derived task files and repairs stale, missing or unreadable ones',
  async () => {
    const titan = await app.titan()
    const paths: string[] = []

    for (const title of [
      'Unchanged task',
      'Stale task �',
      'Missing task',
      'Unreadable task',
    ]) {
      const created = await create({
        titan,
        title,
      })
      paths.push(created.state)
    }

    const contents = paths.map(path => readFileSync(path))
    const inode = statSync(paths[0]).ino
    await app.restart({
      whileStopped: () => {
        const [
          before,
          ...after
        ] = contents[1].toString('utf8').split('�')
        writeFileSync(
          paths[1],
          Buffer.concat([
            Buffer.from(before),
            Buffer.from([0xff]),
            Buffer.from(after.join('�')),
          ]),
        )
        unlinkSync(paths[2])
        chmodSync(
          paths[3],
          0,
        )
      },
    })
    expect(statSync(paths[0]).ino).toBe(inode)
    expect(paths.map(path => readFileSync(path))).toEqual(contents)
  },
)

test(
  'state.md names the outcome while the worker still runs, and its header reads done once the worker finishes',
  async () => {
    const titan = await app.titan()
    const { worker } = await titan.startTask({ key: 'finishing' })
    const turn = app.claude.plan({
      titan: titan.id,
      reply: 'Wrapped up.',
      hold: true,
    })
    await titan.owner({
      args: [
        'task',
        'send',
        'finishing',
        '--text',
        'wrap up',
        '--harness',
        'claude',
      ],
    })
    await until({
      what: 'the worker to take the message',
      check: () => worker.received.length === 2,
    })
    await titan.owner({
      args: [
        'outcome',
        'finishing',
        'done',
      ],
    })
    const task = await titan.task({ key: 'finishing' })
    const path = join(
      taskFolder({ task: task.id }),
      'state.md',
    )

    const readState = () => {
      const lines = readFileSync(
        path,
        'utf8',
      ).split('\n')

      return {
        header: lines.find(line => line.startsWith(`- ${task.id} · `)),
        outcome: lines.find(line => line.startsWith('- outcome: ')),
      }
    }

    await until({
      what: 'state.md to show the outcome while the worker still runs',
      check: () => {
        const state = readState()
        const running = state.header?.includes(' · running · ')

        return running && state.outcome === '- outcome: done'
      },
    })
    turn.release()
    await until({
      what: 'the worker to finish',
      check: () => worker.answered === 2,
    })
    await until({
      what: 'state.md to show the finished task',
      check: () => readState().header?.includes(' · done · '),
    })
  },
)

test(
  'a rename is in state.md at once, and the next sweep puts back what was deleted, for each Titan and also for a hidden task',
  async () => {
    const sweepDue = freezeClockAndPrepareNextSweep()
    const titan = await app.titan()
    const other = await app.titan()
    const renamed = await create({
      titan,
      title: 'First',
    })
    const hidden = await create({
      titan,
      title: 'Hidden',
    })
    const elsewhere = await create({
      titan: other,
      title: 'Other Titan task',
    })
    await titan.owner({
      args: [
        'task',
        'hide',
        hidden.id,
      ],
    })
    await rename({
      titan,
      task: renamed.id,
      title: 'First renamed',
    })
    expect(readFileSync(
      renamed.state,
      'utf8',
    )).toContain('First renamed')

    const deleted = [
      renamed.state,
      hidden.json,
      elsewhere.state,
    ]

    for (const path of deleted) {
      rmSync(path)
    }

    sweepDue()

    for (const { id } of [
      titan,
      other,
    ]) {
      nativeHome().writeTaskStatesNow({ titan: id })
    }

    expect(deleted.filter(path => !existsSync(path))).toEqual([])
    expect(readFileSync(
      elsewhere.state,
      'utf8',
    )).toContain('Other Titan task')
    expect(JSON.parse(readFileSync(
      hidden.json,
      'utf8',
    )).title).toBe('Hidden')
  },
)

test(
  'a task whose files cannot be written does not hold up the files of the others',
  async () => {
    const titan = await app.titan()
    const stuck = await create({
      titan,
      title: 'Stuck',
    })
    const free = await create({
      titan,
      title: 'Free',
    })
    rmSync(stuck.state)
    mkdirSync(
      join(
        stuck.state,
        'in-the-way',
      ),
      { recursive: true },
    )
    await rename({
      titan,
      task: stuck.id,
      title: 'Stuck renamed',
    })
    await rename({
      titan,
      task: free.id,
      title: 'Free renamed',
    })
    expect(readFileSync(
      free.state,
      'utf8',
    )).toContain('Free renamed')

    rmSync(
      stuck.state,
      { recursive: true },
    )
    await rename({
      titan,
      task: stuck.id,
      title: 'Written again',
    })
    expect(readFileSync(
      stuck.state,
      'utf8',
    )).toContain('Written again')
  },
)

test(
  'a pass that has many files to write puts back a few and lets the loop run before the rest',
  async () => {
    const sweepDue = freezeClockAndPrepareNextSweep()
    const titan = await app.titan()
    const paths: string[] = []

    for (let count = 0; count < 20; count += 1) {
      const created = await create({
        titan,
        title: `Piece ${count}`,
      })
      paths.push(created.state)
    }

    const home = nativeHome()
    home.writeTaskStatesNow({ titan: titan.id })

    for (const path of paths) {
      rmSync(path)
    }

    sweepDue()
    home.writeTaskStatesNow({ titan: titan.id })
    expect(paths.filter(path => existsSync(path)).length).toBeLessThan(paths.length)
    await until({
      what: 'the remaining state files to be written',
      check: () => paths.every(path => existsSync(path)),
    })
  },
)

test(
  'a pass that paused writes a task as it is by then',
  async () => {
    const titan = await app.titan()
    const task = await create({
      titan,
      title: 'Before the pause',
    })
    let { state } = loadTitan({ titanId: titan.id })
    const steps = writeTaskStateSteps({
      home: othrysHome(),
      titan: titan.id,
      state: () => state,
      written: new Map(),
    })
    steps.next()
    state = {
      ...state,
      cards: {
        ...state.cards,
        [task.id]: {
          ...state.cards[task.id]!,
          title: 'Changed in the pause',
        },
      },
    }
    finishLoading({ steps })

    expect(readFileSync(
      task.state,
      'utf8',
    )).toContain('Changed in the pause')
  },
)
