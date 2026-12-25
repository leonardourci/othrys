// Runs for: apps/server/store
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, expect, onTestFinished, test, vi } from 'vitest'
import { closeNativeHomes } from '#store/native-home.ts'
import { hookProgramPath } from '#setup/hook-program.ts'
import { serviceFile } from '#setup/service.ts'
import { startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'
import { taskFolder } from '../setup/task-folder.ts'
import { appendToolCalls } from '../setup/transcripts.ts'

const home = mkdtempSync(join(
  tmpdir(),
  'home-',
))
const link = `${home}-link`
let othrys: Othrys

beforeAll(async () => {
  symlinkSync(
    home,
    link,
  )
  process.env.OTHRYS_HOME = link
  othrys = await startOthrys()
})

const strayFolder = ({
  titan,
  task,
}: {
  titan: Titan
  task: string
}) => join(
  home,
  'titans',
  titan.id,
  'ideas',
  task,
)

const outputsOf = ({ folder }: { folder: string }) => {
  const outputs = join(
    folder,
    'outputs',
  )

  return existsSync(outputs) ? readdirSync(outputs).map(name => readFileSync(
    join(
      outputs,
      name,
    ),
    'utf8',
  )) : []
}

test(
  'a worker started in a home behind a symlink keeps its full outputs in its task folder, and the server starts again',
  async () => {
    const titan = await othrys.titan()
    const { worker } = await titan.startTask({ key: 'linked' })
    const { id } = await titan.task({ key: 'linked' })
    await appendToolCalls({
      session: worker,
      tools: 1,
    })
    await titan.owner({
      args: [
        'send',
        '--task',
        id,
        '--text',
        'How is it going?',
      ],
    })
    const folder = taskFolder({
      home,
      task: id,
    })
    await until({
      what: 'the tool call in the task log',
      check: () => readFileSync(
        join(
          folder,
          'task.log',
        ),
        'utf8',
      ).includes('"kind":"tool"'),
    })

    await othrys.restart({
      whileStopped: async () => {
        await closeNativeHomes()
      },
      restored: titan,
    })

    expect((await titan.task({ key: 'linked' })).title).toBe('Task linked')
    expect(outputsOf({ folder }).join('')).toContain('echo 0')
    expect(existsSync(strayFolder({
      titan,
      task: id,
    }))).toBe(false)
  },
)

test(
  'a home that already keeps outputs away from their task starts again with every output in the task folder',
  async () => {
    const titan = await othrys.titan()
    const { card } = await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Split in two folders',
      ],
    })
    const folder = taskFolder({
      home,
      task: card.id,
    })
    const stray = strayFolder({
      titan,
      task: card.id,
    })

    for (const [
      parent,
      text,
    ] of [
        [
          folder,
          'written before the home moved',
        ],
        [
          stray,
          'written through the symlink',
        ],
      ] as const) {
      const outputs = join(
        parent,
        'outputs',
      )
      mkdirSync(
        outputs,
        { recursive: true },
      )
      writeFileSync(
        join(
          outputs,
          '2026-12.log',
        ),
        text,
      )
    }

    writeFileSync(
      join(
        stray,
        'worker.log',
      ),
      'note: still writing here\n',
    )

    for (const start of [
      'first',
      'second',
    ]) {
      await othrys.restart({
        whileStopped: async () => {
          await closeNativeHomes()
        },
        restored: titan,
      })
      expect(
        (await titan.task({ key: card.id })).title,
        start,
      ).toBe('Split in two folders')
    }

    expect(outputsOf({ folder }).toSorted()).toEqual([
      'written before the home moved',
      'written through the symlink',
    ])
    expect(readFileSync(
      join(
        stray,
        'worker.log',
      ),
      'utf8',
    )).toBe('note: still writing here\n')
  },
)

test(
  'the login service and hooks keep the name the person gave the home, so an installed one is still found',
  () => {
    const throughLink = serviceFile().label
    vi.stubEnv(
      'OTHRYS_HOME',
      home,
    )
    onTestFinished(() => {
      vi.unstubAllEnvs()
    })

    expect(serviceFile().label).not.toBe(throughLink)
    vi.stubEnv(
      'OTHRYS_HOME',
      link,
    )
    expect(serviceFile().label).toBe(throughLink)
    expect(hookProgramPath()).toBe(`${link}/hooks/othrys-hook`)
  },
)
