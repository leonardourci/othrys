import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, onTestFinished, test } from 'vitest'
import { agentCli, startOthrys, type Othrys } from './setup/othrys.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

const login = ({ harness }: { harness: 'claude' | 'codex' }) => join(
  process.env.TMPDIR!,
  'othrys-run',
  `${harness}-login`,
)

const mark = ({
  harness,
  name,
  text = '',
}: {
  harness: 'claude' | 'codex'
  name: string
  text?: string
}) => {
  const path = join(
    login({ harness }),
    name,
  )
  writeFileSync(
    path,
    text,
  )
  onTestFinished(() => rmSync(
    path,
    { force: true },
  ))
}

const reads = ({ harness }: { harness: 'claude' | 'codex' }) => {
  const path = join(
    login({ harness }),
    'quota-reads',
  )

  return existsSync(path) ? readFileSync(
    path,
    'utf8',
  ).trim()
    .split('\n').length : 0
}

test(
  'the usage window lists each account with what is left and its plan windows, and reads none again until refreshed',
  async () => {
    const titan = await othrys.titan()
    mark({
      harness: 'claude',
      name: 'percent',
      text: '40',
    })
    mark({
      harness: 'claude',
      name: 'windows',
      text: JSON.stringify([
        {
          label: 'week',
          percentRemaining: 40,
          resetsAt: '2099-01-04T09:00:00Z',
        },
      ]),
    })
    mark({
      harness: 'codex',
      name: 'signed-out',
    })
    const page = await titan.page()
    onTestFinished(() => page.close())
    const usage = ({ refresh = false }: { refresh?: boolean } = {}) => page.send({
      name: 'usage',
      args: refresh ? ['--refresh'] : [],
    })

    expect(await usage({ refresh: true })).toMatchObject({
      type: 'receipt',
      accounts: [
        {
          name: 'claude:test',
          provider: 'claude',
          state: 'usable',
          left: 40,
          windows: [
            {
              label: 'week',
              used: 60,
              resetsAt: '2099-01-04T09:00:00Z',
            },
          ],
        },
        {
          name: 'codex:test',
          provider: 'codex',
          state: 'signed-out',
          windows: [],
        },
      ],
    })
    const before = {
      claude: reads({ harness: 'claude' }),
      codex: reads({ harness: 'codex' }),
    }

    await usage()
    expect(reads({ harness: 'claude' })).toBe(before.claude)
    expect(reads({ harness: 'codex' })).toBe(before.codex)

    await usage({ refresh: true })
    expect(reads({ harness: 'claude' })).toBe(before.claude + 1)
    expect(reads({ harness: 'codex' })).toBe(before.codex + 1)
  },
)

test(
  'a worker reads the accounts with othrys usage',
  async () => {
    const titan = await othrys.titan()
    const folder = titan.folder({ name: 'usage-worker' })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'usage-worker',
        '--title',
        'usage-worker',
        '--brief',
        'Read the accounts',
        '--folder',
        folder,
      ],
    })
    await titan.owner({
      args: [
        'task',
        'start',
        'usage-worker',
        '--harness',
        'claude',
        '--folder',
        folder,
      ],
    })
    const worker = await titan.agent({ cwd: folder })

    const answer = await agentCli({
      session: worker,
      titan,
      args: ['usage'],
    })

    expect(answer.status).toBe(0)
    expect(answer.output).toMatchObject({
      accounts: [
        { name: 'claude:test' },
        { name: 'codex:test' },
      ],
    })
  },
)
