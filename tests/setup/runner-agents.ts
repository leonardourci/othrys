import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { RunnerStatus } from '#runner/connection.ts'
import { othrysHome } from '#store/paths.ts'
import { processStart } from '#store/process-identity.ts'
import { startOthrys, until, type Othrys, type OthrysOptions, type Titan } from './othrys.ts'
import { editSettings } from './settings-file.ts'

export const inHome = ({ name }: { name: string }) => join(
  othrysHome(),
  name,
)

export async function startWithRunnerAgents({ ...options }: OthrysOptions = {}): Promise<Othrys> {
  const bin = join(
    process.env.TMPDIR!,
    'codex-agent',
  )
  mkdirSync(bin)
  symlinkSync(
    join(
      import.meta.dirname,
      'fixtures',
      'codex-agent.mjs',
    ),
    join(
      bin,
      'codex',
    ),
  )
  const othrys = await startOthrys({
    ...options,
    runnerAgents: true,
  })
  process.env.PATH = `${bin}:${process.env.PATH}`
  editSettings({
    change: ({ document }) => {
      document.dispatch.main = 'codex:test'
      document.dispatch.default = [{ harness: 'codex' }]
    },
  })
  await othrys.restart()

  return othrys
}

export const heard = () => existsSync(inHome({ name: 'heard.jsonl' })) ? readFileSync(
  inHome({ name: 'heard.jsonl' }),
  'utf8',
).split('\n')
  // KEEP: What follows the last line break is a line an agent is still writing.
  .slice(
    0,
    -1,
  )
  .map(line => JSON.parse(line) as {
    input: string
    thread: string
    transcript: string
    pid: number
    parent: number
  }) : []

export const heardWith = ({ text }: { text: string }) => heard()
  .filter(({ input }) => input.includes(text))

const released = new Set<string>()

export const letGo = ({ hold }: { hold: string }) => {
  released.add(hold)
  writeFileSync(
    inHome({ name: hold }),
    '',
  )
}

export const holdTurns = () => {
  letGo({ hold: 'hold-turns' })

  return () => rmSync(
    inHome({ name: 'hold-turns' }),
    { force: true },
  )
}

export const holdOpenings = () => {
  letGo({ hold: 'hold-openings' })

  return {
    opening: () => existsSync(inHome({ name: 'openings' })) ? Number(readFileSync(
      inHome({ name: 'openings' }),
      'utf8',
    )) : undefined,
    release: () => rmSync(
      inHome({ name: 'hold-openings' }),
      { force: true },
    ),
  }
}

export const holdRunnerStart = () => {
  const { NODE_OPTIONS = '' } = process.env
  const fixture = pathToFileURL(join(
    import.meta.dirname,
    'fixtures',
    'hold-runner.mjs',
  ))
  process.env.NODE_OPTIONS = `${NODE_OPTIONS} --import=${fixture}`
  letGo({ hold: 'hold-runner' })

  return () => {
    process.env.NODE_OPTIONS = NODE_OPTIONS
    rmSync(
      inHome({ name: 'hold-runner' }),
      { force: true },
    )
  }
}

export function forgetHeard(): void {
  for (const name of [
    'heard.jsonl',
    'openings',
    ...released,
  ]) {
    rmSync(
      inHome({ name }),
      { force: true },
    )
  }

  released.clear()
}

export const alive = async ({ pid }: { pid: number }) => await processStart({ pid }) !== null

export const gone = ({ pid }: { pid: number }) => until({
  what: `process ${pid} to end`,
  check: async () => !await alive({ pid }),
})

export const health = async ({ othrys }: { othrys: Othrys }) => await (
  await fetch(`http://127.0.0.1:${othrys.port()}/health`)
).json() as {
  midTurn: boolean
  runners: RunnerStatus[]
}

export async function stopRunner({
  othrys,
  pid,
  signal = 'SIGKILL',
}: {
  othrys: Othrys
  pid?: number
  signal?: NodeJS.Signals
}): Promise<void> {
  const target = pid ?? (await health({ othrys })).runners[0]?.pid

  if (target === undefined) {
    throw new Error('There is no runner to stop')
  }

  process.kill(
    target,
    signal,
  )
  await gone({ pid: target })
}

export async function startWorker({
  titan,
  key,
  brief,
}: {
  titan: Titan
  key: string
  brief: string
}) {
  await titan.owner({
    args: [
      'task',
      'create',
      '--title',
      `Task ${key}`,
      '--key',
      key,
      '--folder',
      titan.folder({ name: key }),
      '--brief',
      brief,
      '--harness',
      'codex',
    ],
  })

  return await until({
    what: `the worker of ${key} to hear its brief`,
    check: () => heardWith({ text: brief })[0],
  })
}
