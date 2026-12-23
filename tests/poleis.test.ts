import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { beforeAll, beforeEach, expect, onTestFinished, test } from 'vitest'
import { startOthrys, until, type Othrys, type Titan } from './setup/othrys.ts'
import { editSettings, savedSettings } from './setup/settings-file.ts'
import { taskStateText } from './setup/task-folder.ts'
import { git } from './setup/upgrade.ts'

let othrys: Othrys
let titan: Titan
let personal: string
let work: string

const login = ({ name }: { name: string }) => join(
  process.env.TMPDIR!,
  'othrys-run',
  name,
)
const personalLogin = login({ name: 'claude-login' })
const workLogin = login({ name: 'claude-work' })

const setPriority = ({
  folder,
  value,
}: {
  folder: string
  value: number
}) => {
  const path = join(
    folder,
    'priority',
  )
  writeFileSync(
    path,
    String(value),
  )
  writeFileSync(
    join(
      folder,
      'percent',
    ),
    '50',
  )
  onTestFinished(() => {
    rmSync(path)
    rmSync(join(
      folder,
      'percent',
    ))
  })
}

beforeAll(async () => {
  othrys = await startOthrys()
  mkdirSync(
    workLogin,
    { recursive: true },
  )
})

beforeEach(async () => {
  titan = await othrys.titan()
  personal = titan.folder({ name: 'personal' })
  work = titan.folder({ name: 'work' })
  editSettings({
    change: ({ document }) => {
      document.accounts['claude:work'] = {
        provider: 'claude',
        folder: workLogin,
      }
      document.poleis = {
        personal: {
          folders: [personal],
          accounts: [
            'claude:test',
            'codex:test',
          ],
        },
        work: {
          folders: [work],
          accounts: ['claude:work'],
        },
      }
      document.titans[titan.id]!.polis = 'personal'
    },
  })
})

const created = async ({
  key,
  folder,
}: {
  key: string
  folder: string
}): Promise<string> => {
  const { card } = await titan.owner({
    args: [
      'task',
      'create',
      '--no-start',
      '--title',
      key,
      '--key',
      key,
      '--folder',
      folder,
    ],
  })

  return card.id as string
}

const startArgs = ({
  key,
  extra = [],
}: {
  key: string
  extra?: string[]
}) => [
  'task',
  'start',
  key,
  '--level',
  'medium',
  ...extra,
]

const loginOf = async ({ cwd }: { cwd: string }) => {
  const agent = await titan.agent({ cwd })

  return agent.env.CLAUDE_CONFIG_DIR
}

test(
  'the folder of a task decides its accounts, for a folder inside the polis, a worktree and an Othrys copy, and a folder no polis lists uses its Titan\'s polis',
  async () => {
    const app = titan.folder({ name: 'work/app' })
    git({
      cwd: app,
      args: [
        'init',
        '-b',
        'main',
      ],
    })
    git({
      cwd: app,
      args: [
        'commit',
        '--allow-empty',
        '-m',
        'initial',
      ],
    })
    const worktree = join(
      dirname(titan.folder({ name: 'elsewhere/keep' })),
      'worktree',
    )
    git({
      cwd: app,
      args: [
        'worktree',
        'add',
        '-b',
        'side',
        worktree,
      ],
    })
    const unlisted = titan.folder({ name: 'unlisted' })

    for (const [
      folder,
      expected,
    ] of [
        [
          titan.folder({ name: 'work/notes' }),
          workLogin,
        ],
        [
          worktree,
          workLogin,
        ],
        [
          titan.folder({ name: 'personal/site' }),
          personalLogin,
        ],
        [
          unlisted,
          personalLogin,
        ],
      ] as const) {
      const key = folder.split('/').at(-1)!
      await created({
        key,
        folder,
      })
      await titan.owner({ args: startArgs({ key }) })
      expect(await loginOf({ cwd: folder })).toBe(expected)
    }

    await titan.owner({
      args: [
        'project',
        'add',
        app,
      ],
    })
    const copied = await titan.owner({
      args: [
        'task',
        'create',
        '--title',
        'Copied',
        '--key',
        'copied',
        '--project',
        app,
        '--level',
        'medium',
      ],
    })
    const copy = copied.agent.folder as string
    expect(copy).not.toBe(app)
    expect(await loginOf({ cwd: copy })).toBe(workLogin)

    const outsideProject = titan.folder({ name: 'another-unlisted-folder' })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Explicit folder',
        '--key',
        'explicit-folder',
        '--project',
        app,
      ],
    })
    await titan.owner({
      args: startArgs({
        key: 'explicit-folder',
        extra: [
          '--folder',
          outsideProject,
        ],
      }),
    })
    expect(await loginOf({ cwd: outsideProject })).toBe(personalLogin)

    const savedFolder = titan.folder({ name: 'saved-unlisted-folder' })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Saved folder',
        '--key',
        'saved-folder',
        '--project',
        app,
        '--folder',
        savedFolder,
      ],
    })
    const inProject = await titan.owner({ args: startArgs({ key: 'saved-folder' }) })
    expect(inProject.agent.folder).not.toBe(savedFolder)
    expect(await loginOf({ cwd: inProject.agent.folder as string })).toBe(workLogin)
  },
)

test(
  'a start outside the polis does not happen and says what fits, and --once starts that one task without changing any setting',
  async () => {
    setPriority({
      folder: personalLogin,
      value: 1,
    })
    setPriority({
      folder: workLogin,
      value: 90,
    })
    const unnamed = titan.folder({ name: 'personal/unnamed' })
    await created({
      key: 'unnamed',
      folder: unnamed,
    })
    await titan.owner({ args: startArgs({ key: 'unnamed' }) })
    expect(await loginOf({ cwd: unnamed })).toBe(personalLogin)

    const folder = titan.folder({ name: 'personal/named' })
    const task = await created({
      key: 'named',
      folder,
    })
    const outside = startArgs({
      key: 'named',
      extra: [
        '--account',
        'claude:work',
      ],
    })
    const refused = await titan.ownerRefused({ args: outside })
    expect(refused.code).toBe('ACCOUNT_NOT_ALLOWED')
    expect(refused.error).toContain('account claude:work is outside polis personal')
    const help = JSON.stringify(refused.help)
    expect(help).toContain('claude:test, codex:test')
    expect(help).toContain('--once')
    expect(othrys.claude.sessions.some(session => session.cwd === folder)).toBe(false)

    const before = savedSettings()
    await titan.owner({
      args: [
        ...outside,
        '--once',
      ],
    })
    expect(await loginOf({ cwd: folder })).toBe(workLogin)
    expect(savedSettings()).toEqual(before)
    await until({
      what: 'the card to note the one-off',
      check: () => taskStateText({ task }).includes('account claude:work, level medium, one-off outside polis personal'),
    })
  },
)

test(
  'among the accounts of the polis a start takes the one with the most quota to spare, and unknown quota still starts',
  async () => {
    editSettings({
      change: ({ document }) => {
        document.poleis!.personal!.accounts.push('claude:work')
      },
    })
    const unknown = titan.folder({ name: 'personal/unknown' })
    await created({
      key: 'unknown',
      folder: unknown,
    })
    await titan.owner({ args: startArgs({ key: 'unknown' }) })
    expect(await loginOf({ cwd: unknown })).toBe(personalLogin)

    setPriority({
      folder: personalLogin,
      value: 1,
    })
    setPriority({
      folder: workLogin,
      value: 90,
    })
    const known = titan.folder({ name: 'personal/known' })
    await created({
      key: 'known',
      folder: known,
    })
    await titan.owner({ args: startArgs({ key: 'known' }) })
    expect(await loginOf({ cwd: known })).toBe(workLogin)
  },
)

test(
  'task create accepts a one-off account and --once alone is refused',
  async () => {
    const folder = titan.folder({ name: 'personal/one-off-create' })
    await titan.owner({
      args: [
        'task',
        'create',
        '--title',
        'One-off',
        '--folder',
        folder,
        '--level',
        'medium',
        '--account',
        'claude:work',
        '--once',
      ],
    })
    expect(await loginOf({ cwd: folder })).toBe(workLogin)

    const other = titan.folder({ name: 'personal/once-without-account' })
    await created({
      key: 'once-without-account',
      folder: other,
    })
    const refused = await titan.ownerRefused({
      args: startArgs({
        key: 'once-without-account',
        extra: ['--once'],
      }),
    })
    expect(refused.error).toContain('--once needs the account to use')
    expect(othrys.claude.sessions.some(session => session.cwd === other)).toBe(false)
  },
)
