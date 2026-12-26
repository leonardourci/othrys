// Runs for: apps/server/accounts, apps/server/agents, apps/server/messages, apps/server/tasks, apps/server/workers
// Holds: the private temp folder each worker gets in its environment and instructions, for hosted and command starts, and that a link in its place is not followed.
import { existsSync, lstatSync, mkdirSync, readFileSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, test } from 'vitest'
import { startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

const tempFolderOf = ({ id }: { id: string }) => join(
  process.env.OTHRYS_TEMP_ROOT!,
  `othrys-${process.getuid!()}`,
  id.replace(
    'task-',
    '',
  ).slice(
    0,
    8,
  ),
)

const createTask = async ({
  titan,
  key,
}: {
  titan: Titan
  key: string
}) => {
  const folder = titan.folder({ name: key })
  await titan.owner({
    args: [
      'task',
      'create',
      '--no-start',
      '--title',
      `Task ${key}`,
      '--key',
      key,
      '--folder',
      folder,
    ],
  })
  const { id } = await titan.task({ key })

  return {
    folder,
    temp: tempFolderOf({ id }),
  }
}

test(
  'each worker gets its own private temp folder, which its instructions name',
  async () => {
    const titan = await othrys.titan()
    const first = await titan.startTask({ key: 'first' })
    const second = await titan.startTask({ key: 'second' })
    const temp = tempFolderOf({ id: (await titan.task({ key: 'first' })).id })
    expect(first.worker.env).toMatchObject({
      TMPDIR: temp,
      TEMP: temp,
      TMP: temp,
      CLAUDE_CODE_TMPDIR: temp,
    })
    expect(lstatSync(temp).mode & 0o777).toBe(0o700)
    expect(first.worker.received[0]).toContain(`Your temp folder is "${temp}"`)
    expect(second.worker.env.TMPDIR).not.toBe(temp)
  },
)

test(
  'a worker started with a command can use its temp folder at once',
  async () => {
    const titan = await othrys.titan()
    const task = await createTask({
      titan,
      key: 'command',
    })
    await titan.owner({
      args: [
        'titan',
        'set',
        '--command',
        'touch "$TMPDIR/made" && printenv TMPDIR > temp.new && mv temp.new temp.txt',
      ],
    })
    await titan.owner({
      args: [
        'task',
        'start',
        'command',
        '--via',
        'command',
      ],
    })
    const written = join(
      task.folder,
      'temp.txt',
    )
    await until({
      what: 'the command to write in its temp folder',
      check: () => existsSync(written),
    })
    expect(readFileSync(
      written,
      'utf8',
    ).trim()).toBe(task.temp)
    expect(existsSync(join(
      task.temp,
      'made',
    ))).toBe(true)
  },
)

test(
  'a link in place of the temp folder is never followed, and the worker keeps the normal temp folder',
  async () => {
    const titan = await othrys.titan()
    const task = await createTask({
      titan,
      key: 'linked',
    })
    mkdirSync(
      join(
        task.temp,
        '..',
      ),
      { recursive: true },
    )
    symlinkSync(
      titan.folder({ name: 'elsewhere' }),
      task.temp,
      'dir',
    )
    await titan.owner({
      args: [
        'task',
        'start',
        'linked',
        '--harness',
        'claude',
      ],
    })
    const worker = await titan.agent({ cwd: task.folder })
    await until({
      what: 'the worker to hear its instructions',
      check: () => worker.received.length > 0,
    })
    expect(worker.env.TMPDIR).toBe(process.env.TMPDIR)
    expect(worker.received[0]).not.toContain('Your temp folder is')
  },
)
