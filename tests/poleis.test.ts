// Runs for: apps/hook, apps/server/memory, apps/server/poleis, apps/web/src/poleis
// Holds: which accounts a start may use: the folder's polis, worktrees and copies, and `--once`; a project attached to several poleis and the task that stays in the polis it started in; the hook that keeps a session out of another polis's files; the start that splits the archive per polis; and `othrys polis`, which makes, changes, renames and removes a polis, attaches a project to it and takes it off, and refuses what `settings.json` would refuse.
import { spawnSync } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import * as eventLog from '#core/event-log.ts'
import { loadTitan } from '#core/store.ts'
import { beforeAll, beforeEach, expect, onTestFinished, test } from 'vitest'
import { memoryDir, memoryPath, readMemory, saveMemory } from '#memory/files.ts'
import { POLIS_ICONS, pickPolis } from '#poleis/looks.ts'
import { pageProjects } from '#poleis/poleis.service.ts'
import { readSettingsFile, settingsChangesPath, settingsPath } from '#settings/file.ts'
import { operation, othrys as runOthrys, parsed, startOthrys, until, type Othrys, type Titan } from './setup/othrys.ts'
import { answerQuota, forgetQuota } from './setup/quota.ts'
import { editSettings, savedSettings } from './setup/settings-file.ts'

test(
  'a home without poleis shows the one its Titan is in with both accounts of a harness, and its first folder saves it with both',
  async () => {
    settingsKeptAfter()
    editSettings({
      change: ({ document }) => {
        delete document.poleis
        delete document.titans[titan.id]!.polis
      },
    })
    const bothClaudeAccounts = [
      'claude:test',
      'claude:work',
    ]
    await until({
      what: 'the page to show the polis',
      check: () => bothClaudeAccounts.every(account =>
        othrys.home().settings.settings.poleis.shared?.accounts.includes(account)),
    })
    expect(savedSettings().poleis).toBeUndefined()
    const folder = titan.folder({ name: 'first-folder' })
    await titan.owner({
      args: [
        'polis',
        '--name',
        'shared',
        '--folders',
        folder,
      ],
    })
    const saved = savedSettings().poleis!.shared!
    expect(saved.folders).toEqual([folder])
    expect(saved.accounts).toEqual(expect.arrayContaining(bothClaudeAccounts))
  },
)

test(
  'a new home names in its polis the accounts its agents start on, and still starts them once a folder is saved there',
  async () => {
    settingsKeptAfter()
    editSettings({
      change: ({ document }) => {
        const settings: Partial<typeof document> = document
        delete settings.poleis
        delete settings.dispatch
        document.accounts = {}
        delete document.titans[titan.id]!.polis
      },
    })
    const { accounts } = await titan.owner({
      args: [
        'account',
        'list',
      ],
    }) as { accounts: Record<string, { provider: string }> }
    const claude = Object.keys(accounts)
      .filter(name => accounts[name]!.provider === 'claude')
    await until({
      what: 'the page to show the accounts in use',
      check: () => claude.every(name =>
        othrys.home().settings.settings.poleis.shared?.accounts.includes(name)),
    })
    const folder = titan.folder({ name: 'new-home' })
    await titan.owner({
      args: [
        'polis',
        '--name',
        'shared',
        '--folders',
        folder,
      ],
    })
    await created({
      key: 'new-home',
      folder,
    })
    await titan.owner({
      args: [
        'task',
        'start',
        'new-home',
        '--harness',
        'claude',
      ],
    })
    expect((await titan.agent({ cwd: folder })).provider).toBe('claude')
  },
)

test(
  'a suggested polis name is unused after the city names are taken',
  () => {
    const names = [
      'athens',
      'sparta',
      'delphi',
      'corinth',
      'thebes',
      'rhodes',
      'piraeus',
      'epidaurus',
      'olympia',
      'syracuse',
      'knossos',
      'argos',
      'lesbos',
      'mycenae',
      'miletus',
      'polis-17',
    ]
    const poleis = Object.fromEntries(names.map(name => [
      name,
      {},
    ]))

    expect(pickPolis({ poleis }).name).toBe('polis-18')
  },
)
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

const answer = ({
  login,
  ...given
}: Parameters<typeof answerQuota>[0]) => {
  answerQuota({
    login,
    ...given,
  })
  onTestFinished(() => rmSync(join(
    login,
    'answer.json',
  )))
}

beforeAll(async () => {
  othrys = await startOthrys()
  mkdirSync(
    workLogin,
    { recursive: true },
  )
})

beforeEach(async () => {
  await forgetQuota()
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

const settingsKeptAfter = () => {
  const kept = savedSettings()
  onTestFinished(() => {
    writeFileSync(
      settingsPath(),
      JSON.stringify(kept),
    )
  })

  return kept
}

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
    expect((await titan.agent({ cwd: outsideProject })).env).toMatchObject({
      CLAUDE_CONFIG_DIR: personalLogin,
      OTHRYS_POLIS: 'personal',
    })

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
    answer({
      login: personalLogin,
      answer: 'even',
    })
    answer({
      login: workLogin,
      answer: 'week-only',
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

const move = ({ polis }: { polis: string }) => editSettings({
  change: ({ document }) => {
    document.titans[titan.id]!.polis = polis
  },
})

const titanMessages = () => {
  const { state } = loadTitan({ titanId: titan.id })

  return (state.titanMessages ?? []).map(({ text }) => text)
}

test(
  'removing an account takes it out of its poleis, and a new account says that no polis lists it',
  async () => {
    const accountSet = await titan.owner({
      args: [
        'account',
        'set',
        'claude:extra',
        '--provider',
        'claude',
        '--folder',
        workLogin,
      ],
    })
    expect(JSON.stringify(accountSet.help)).toContain('No polis lists claude:extra')
    editSettings({
      change: ({ document }) => {
        document.poleis!.work!.accounts.push('claude:extra')
      },
    })
    await titan.owner({
      args: [
        'account',
        'remove',
        'claude:extra',
      ],
    })
    expect(savedSettings().poleis!.work!.accounts).toEqual(['claude:work'])
  },
)

test(
  'older account orders and use lists become one polis per limit at startup: a Titan without a list keeps every account it could start on, and a limited one stays limited',
  async () => {
    const personalRepo = titan.folder({ name: 'personal/repo' })
    const workRepo = titan.folder({ name: 'work/repo' })
    const contestedRepo = titan.folder({ name: 'contested' })
    const other = await othrys.titan()
    const free = await othrys.titan()
    const codexOnly = await othrys.titan()
    const kept = settingsKeptAfter()
    const helper = {
      effort: 'low',
      models: [
        {
          harness: 'claude',
          account: 'claude:work',
        },
      ],
    }
    saveMemory({
      file: 'poleis/clients.md',
      text: 'Clients come first.',
    })
    saveMemory({
      file: 'poleis/clients-2.md',
      text: 'The other clients.',
    })
    await othrys.restart({
      whileStopped: () => {
        const {
          poleis: _poleis,
          ...older
        } = structuredClone(kept)
        void _poleis
        const titanOf = ({ id }: { id: string }) => older.titans[id]!
        writeFileSync(
          settingsPath(),
          JSON.stringify({
            ...older,
            dispatch: {
              ...older.dispatch,
              helper,
              workers: {
                claude: [
                  'claude:test',
                  'claude:work',
                ],
                codex: ['codex:test'],
              },
              projects: { [contestedRepo]: { codex: ['codex:test'] } },
            },
            titans: {
              [titan.id]: {
                ...titanOf(titan),
                polis: 'clients',
                dispatch: {
                  futureSetting: 'preserved',
                  use: [
                    'claude:test',
                    'codex',
                  ],
                },
              },
              [other.id]: {
                ...titanOf(other),
                polis: 'clients-2',
                dispatch: { use: ['claude:work'] },
              },
              [free.id]: {
                ...titanOf(free),
                polis: 'clients',
              },
              [codexOnly.id]: {
                ...titanOf(codexOnly),
                polis: 'clients',
                dispatch: { use: ['codex:test'] },
              },
            },
            projects: {
              personalRepo: {
                repo: personalRepo,
                titans: [titan.id],
              },
              workRepo: {
                repo: workRepo,
                titans: [other.id],
              },
              contested: {
                repo: contestedRepo,
                titans: [
                  titan.id,
                  other.id,
                ],
              },
            },
          }),
        )
      },
    })
    const saved = savedSettings()
    expect(saved.poleis).toEqual({
      'clients': {
        folders: [],
        accounts: [
          'claude:test',
          'claude:work',
          'codex:test',
          'pi:default',
        ],
      },
      'clients-2': {
        folders: [workRepo],
        accounts: ['claude:work'],
      },
      'clients-3': {
        folders: [personalRepo],
        accounts: [
          'claude:test',
          'codex:test',
        ],
      },
      'clients-4': {
        folders: [],
        accounts: ['codex:test'],
      },
      'contested': {
        folders: [contestedRepo],
        accounts: [
          'claude:test',
          'claude:work',
          'codex:test',
          'pi:default',
        ],
      },
      'shared': {
        folders: [],
        accounts: [
          'claude:test',
          'claude:work',
          'codex:test',
          'pi:default',
        ],
      },
    })
    expect(saved.accounts['pi:default']).toEqual({
      provider: 'pi',
      folder: process.env.PI_CODING_AGENT_DIR,
    })
    expect(saved.dispatch.helper).toEqual(helper)
    expect(saved.titans[free.id]!.polis).toBe('clients')
    expect(saved.titans[other.id]!.polis).toBe('clients-2')
    expect(saved.titans[titan.id]!.polis).toBe('clients-3')
    expect(saved.titans[codexOnly.id]!.polis).toBe('clients-4')
    expect(readMemory({ file: 'poleis/clients-2.md' })).toBe('The other clients.')
    expect(readMemory({ file: 'poleis/clients-3.md' })).toBe('Clients come first.')
    expect(readMemory({ file: 'poleis/clients-4.md' })).toBe('Clients come first.')
    expect(JSON.stringify(saved)).not.toMatch(/"(?:workers|use)":/)
    expect(JSON.stringify(saved)).toContain('"futureSetting":"preserved"')

    const startOn = ({
      client,
      account,
    }: {
      client: Titan
      account: string
    }) => ({
      folder: client.folder({
        name: `after-${account.replace(
          ':',
          '-',
        )}`,
      }),
      args: [
        'task',
        'create',
        '--title',
        `After on ${account}`,
        '--account',
        account,
        '--folder',
        client.folder({
          name: `after-${account.replace(
            ':',
            '-',
          )}`,
        }),
      ],
    })

    for (const account of [
      'claude:test',
      'claude:work',
      'codex:test',
      'pi:default',
    ]) {
      const {
        folder,
        args,
      } = startOn({
        client: free,
        account,
      })
      await free.owner({ args })
      expect((await free.agent({ cwd: folder })).provider).toBe(account.split(':')[0])
    }

    const limited = startOn({
      client: titan,
      account: 'claude:work',
    })
    const outcome = await titan.owner({ args: limited.args })
    expect(outcome.code).toBe('ACCOUNT_NOT_ALLOWED')
  },
)

test(
  'a use list on a home with no registered account keeps its limit when it becomes a polis',
  async () => {
    settingsKeptAfter()
    editSettings({
      change: ({ document }) => {
        delete document.poleis
        delete document.dispatch.main
        document.accounts = {}
        document.dispatch.levels = {}
        Object.assign(
          document.titans[titan.id]!,
          { dispatch: { use: ['claude'] } },
        )
      },
    })
    const folder = titan.folder({ name: 'default-logins' })
    await created({
      key: 'default-logins',
      folder,
    })
    const startWith = ({ harness }: { harness: string }) => [
      'task',
      'start',
      'default-logins',
      '--harness',
      harness,
    ]
    expect((await titan.ownerRefused({ args: startWith({ harness: 'codex' }) })).code).toBe('ACCOUNT_NOT_ALLOWED')
    await titan.owner({ args: startWith({ harness: 'claude' }) })
    expect((await titan.agent({ cwd: folder })).provider).toBe('claude')
  },
)

test(
  'restoring an export from before poleis gives a Titan whose polis is renamed the memory of its old one',
  async () => {
    const limited = await othrys.titan()
    const {
      poleis: _poleis,
      ...settings
    } = settingsKeptAfter()
    void _poleis
    const older = {
      ...settings,
      titans: {
        ...settings.titans,
        [titan.id]: {
          ...settings.titans[titan.id],
          polis: 'guild',
        },
        [limited.id]: {
          ...settings.titans[limited.id],
          polis: 'guild',
          dispatch: { use: ['claude:work'] },
        },
      },
    }
    const file = join(
      titan.folder({ name: 'export' }),
      'export.json',
    )
    writeFileSync(
      file,
      JSON.stringify({
        othrys: 'older',
        settings: older,
        memory: {
          'poleis/guild.md': 'Guild rules.',
          'poleis/guild-2.md': 'Old unrelated memory.',
        },
      }),
    )
    saveMemory({
      file: 'poleis/guild-2.md',
      text: 'Another guild.',
    })
    const plan = await titan.owner({
      args: [
        'restore',
        file,
      ],
    })
    expect(plan.overwritten).toEqual(['poleis/guild-2.md'])
    await titan.owner({
      args: [
        'restore',
        file,
        '--apply',
      ],
    })
    expect(savedSettings().titans[limited.id]!.polis).toBe('guild-2')
    expect(readMemory({ file: 'poleis/guild-2.md' })).toBe('Guild rules.')
  },
)

test(
  'Titan runs on an account of its polis: a switch outside it is refused, and an account its polis lost moves it with one message',
  async () => {
    const page = await titan.page()
    const choose = ({ account }: { account: string }) => page.send({
      name: 'titan-agent',
      args: [
        JSON.stringify({
          harness: 'claude',
          account,
        }),
      ],
    })
    const refused = await choose({ account: 'claude:work' })
    expect(refused.type).toBe('error')
    expect(JSON.stringify(refused)).toContain('account claude:work is outside polis personal')
    expect((await choose({ account: 'claude:test' })).type).toBe('receipt')
    page.close()
    expect((await titan.chat({ text: 'start at home' })).env.CLAUDE_CONFIG_DIR).toBe(personalLogin)

    move({ polis: 'work' })
    expect((await titan.chat({ text: 'now at work' })).env.CLAUDE_CONFIG_DIR).toBe(workLogin)
    await titan.chat({ text: 'still at work' })
    expect(titanMessages().filter(text => text.startsWith('Titan runs on')))
      .toEqual(['Titan runs on claude:work, because claude:test is outside polis work'])
  },
)

test(
  'a project attached to poleis runs in its Titan\'s polis when that is one of them, else in its own, never refuses, and a started task stays in its polis when the project is taken off or its folder moves',
  async () => {
    settingsKeptAfter()
    editSettings({
      change: ({ document }) => {
        document.poleis!.third = {
          folders: [],
          accounts: ['claude:work'],
        }
      },
    })

    const startIn = async ({
      name,
      poleis,
    }: {
      name: string
      poleis?: string[]
    }) => {
      const repo = titan.folder({ name: `work/${name}` })

      for (const args of [
        [
          'init',
          '-b',
          'main',
        ],
        [
          'commit',
          '--allow-empty',
          '-m',
          'initial',
        ],
      ]) {
        git({
          cwd: repo,
          args,
        })
      }

      editSettings({
        change: ({ document }) => {
          document.projects[name] = {
            repo,
            titans: [titan.id],
            ...poleis ? { poleis } : {},
          }
        },
      })
      const receipt = await titan.owner({
        args: [
          'task',
          'create',
          '--title',
          name,
          '--key',
          name,
          '--project',
          name,
          '--level',
          'medium',
        ],
      })

      return {
        cwd: receipt.agent.folder as string,
        text: JSON.stringify(receipt),
        login: await loginOf({ cwd: receipt.agent.folder as string }),
      }
    }

    const both = await startIn({
      name: 'both',
      poleis: [
        'work',
        'personal',
      ],
    })
    expect(both.login).toBe(personalLogin)
    const released = await startIn({
      name: 'released',
      poleis: [
        'work',
        'personal',
      ],
    })
    expect(released.login).toBe(personalLogin)
    const takenOff = await startIn({
      name: 'taken-off',
      poleis: [
        'work',
        'personal',
      ],
    })
    expect(takenOff.login).toBe(personalLogin)
    expect((await startIn({
      name: 'only-work',
      poleis: ['work'],
    })).login).toBe(workLogin)
    const byFolder = await startIn({ name: 'by-folder' })
    expect(byFolder.login).toBe(workLogin)

    const elsewhere = await startIn({
      name: 'elsewhere',
      poleis: [
        'work',
        'third',
      ],
    })
    const warning = 'project elsewhere is attached to the poleis work, third and not to personal, this Titan’s polis; the task runs in personal'
    expect(elsewhere.login).toBe(personalLogin)
    expect(elsewhere.text).toContain(warning)
    expect(both.text).not.toContain('is attached to the poleis')
    const { id } = await titan.task({ key: 'elsewhere' })
    await until({
      what: 'the warning on the task',
      check: () => taskStateText({ task: id }).includes(warning),
    })

    editSettings({
      change: ({ document }) => {
        document.projects.elsewhere!.poleis = [
          'work',
          'gone',
        ]
      },
    })
    const check = parsed(await operation({
      env: process.env,
      args: [
        'setup',
        'check',
        '--titan',
        titan.id,
      ],
    }))
    expect(check.missing).toContainEqual(expect.objectContaining({
      name: 'polis:gone',
      missing: 'project elsewhere is attached to polis gone, which poleis does not have',
    }))

    const started = [
      {
        key: 'both',
        cwd: both.cwd,
      },
      {
        key: 'released',
        cwd: released.cwd,
      },
      {
        key: 'taken-off',
        cwd: takenOff.cwd,
      },
      {
        key: 'by-folder',
        cwd: byFolder.cwd,
      },
    ]

    for (const {
      key,
      cwd,
    } of started) {
      const session = await titan.agent({ cwd })
      await until({
        what: `the first turn of ${key} to finish`,
        check: () => session.answered === 1,
      })
    }

    await othrys.restart({ restored: titan })
    editSettings({
      change: ({ document }) => {
        document.projects.both!.poleis = []
        delete document.projects.released!.poleis
      },
    })
    await titan.owner({
      args: [
        'polis',
        '--name',
        'personal',
        '--detach',
        'taken-off',
      ],
    })
    expect(savedSettings().projects['taken-off']).not.toHaveProperty('poleis')

    const goesOn = async ({
      key,
      cwd,
      polis,
      login,
    }: {
      key: string
      cwd: string
      polis: string
      login: string
    }) => {
      await titan.owner({
        args: [
          'send',
          '--task',
          key,
          '--text',
          'one more thing',
        ],
      })
      await until({
        what: `${key} to go on in ${polis}`,
        check: () => othrys.claude.sessions.some(({
          cwd: folder,
          env,
          received,
        }) => folder === cwd && env.CLAUDE_CONFIG_DIR === login
          && env.OTHRYS_POLIS === polis
          && received.some(text => text.includes('one more thing'))),
      })
    }

    await goesOn({
      key: 'both',
      cwd: both.cwd,
      polis: 'personal',
      login: personalLogin,
    })
    await goesOn({
      key: 'released',
      cwd: released.cwd,
      polis: 'personal',
      login: personalLogin,
    })
    await goesOn({
      key: 'taken-off',
      cwd: takenOff.cwd,
      polis: 'personal',
      login: personalLogin,
    })

    const later = await titan.owner({
      args: [
        'task',
        'create',
        '--title',
        'Started after the project was released',
        '--key',
        'later',
        '--project',
        'released',
        '--level',
        'medium',
      ],
    })
    expect(await loginOf({ cwd: later.agent.folder as string })).toBe(workLogin)

    editSettings({
      change: ({ document }) => {
        document.poleis!.work!.folders = []
        document.poleis!.personal!.folders.push(work)
      },
    })
    await goesOn({
      key: 'by-folder',
      cwd: byFolder.cwd,
      polis: 'work',
      login: workLogin,
    })
  },
)

test(
  'a worker whose account left its polis does not start again after a restart, while a one-off keeps working',
  async () => {
    const start = async ({
      key,
      extra,
    }: {
      key: string
      extra: string[]
    }) => {
      const folder = titan.folder({ name: `personal/${key}` })
      await created({
        key,
        folder,
      })
      await titan.owner({
        args: startArgs({
          key,
          extra,
        }),
      })
      const session = await titan.agent({ cwd: folder })
      await until({
        what: `${key} to finish its first turn`,
        check: () => session.answered === 1,
      })

      return folder
    }

    const listed = await start({
      key: 'listed',
      extra: [],
    })
    const oneOff = await start({
      key: 'one-off',
      extra: [
        '--account',
        'claude:work',
        '--once',
      ],
    })
    await othrys.restart({ restored: titan })
    editSettings({
      change: ({ document }) => {
        document.poleis!.personal!.accounts = ['codex:test']
      },
    })
    const started = ({ cwd }: { cwd: string }) => othrys.claude.sessions
      .filter(session => session.cwd === cwd)
    const before = started({ cwd: listed }).length

    for (const key of [
      'one-off',
      'listed',
    ]) {
      await titan.owner({
        args: [
          'send',
          '--task',
          key,
          '--text',
          'one more thing',
        ],
      })
    }

    await until({
      what: 'the one-off to hear the follow-up on its account',
      check: () => started({ cwd: oneOff }).some(({
        env,
        received,
      }) => env.CLAUDE_CONFIG_DIR === workLogin
        && received.some(text => text.includes('one more thing'))),
    })
    const { id } = await titan.task({ key: 'listed' })
    await until({
      what: 'the refused follow-up to say why',
      check: () => JSON.stringify(loadTitan({ titanId: titan.id }).state.cards[id]?.replies)
        .includes('account claude:test of this worker is outside polis personal'),
    })
    expect(started({ cwd: listed })).toHaveLength(before)
  },
)

test(
  'a session Othrys starts refuses a file of another polis, says how to go on when the owner asked, and never stops its own files',
  async () => {
    expect((await runOthrys({
      args: [
        'setup',
        'hooks',
        '--harness',
        'claude',
        '--allow-custom-home',
      ],
      env: process.env,
    })).status).toBe(0)
    const spaced = titan.folder({ name: 'my notes' })
    editSettings({
      change: ({ document }) => {
        document.poleis!.personal!.folders.push(spaced)
      },
    })
    await created({
      key: 'stay-in-work',
      folder: work,
    })
    await titan.owner({ args: startArgs({ key: 'stay-in-work' }) })
    const worker = await titan.agent({ cwd: work })
    const settings = worker.config?.settings as {
      hooks: {
        PreToolUse: {
          matcher: string
          hooks: {
            command: string
            args: string[]
            if?: string
          }[]
        }[]
      }
    }
    const groups = settings.hooks.PreToolUse
    const handlers = groups.flatMap(group => group.hooks)
    expect(handlers.map(handler => handler.if)).toEqual(expect.arrayContaining([
      `Read(/${personal}/**)`,
      `Write(/${personal}/**)`,
      `Bash(*${basename(personal)}*)`,
      'Bash(*my*notes*)',
      `Edit(/${memoryDir()}/**)`,
      'Bash(*memory*)',
    ]))
    expect(handlers.filter(handler => handler.if?.includes(work))).toEqual([])

    const answer = ({
      tool = 'Read',
      input,
    }: {
      tool?: string
      input: Record<string, string>
    }) => {
      const [handler] = groups.find(group => group.matcher.split('|').includes(tool))!.hooks
      const {
        error,
        stdout,
      } = spawnSync(
        handler!.command,
        handler!.args,
        {
          encoding: 'utf8',
          env: worker.env,
          input: JSON.stringify({
            cwd: work,
            tool_name: tool,
            tool_input: input,
          }),
        },
      )
      expect(error).toBeUndefined()

      return stdout && JSON.parse(stdout).hookSpecificOutput
    }

    const theirs = join(
      personal,
      'notes.md',
    )
    writeFileSync(
      theirs,
      'Personal',
    )
    const inSpaced = join(
      spaced,
      'notes.md',
    )
    writeFileSync(
      inSpaced,
      'Personal',
    )
    const ours = join(
      work,
      'notes.md',
    )
    writeFileSync(
      ours,
      'Work',
    )
    expect(answer({ input: { file_path: ours } })).toBe('')
    expect(answer({
      tool: 'Bash',
      input: { command: `cat ${ours}` },
    })).toBe('')

    for (const [
      tool,
      input,
    ] of [
        [
          'Bash',
          { command: `cat ${theirs}` },
        ],
        [
          'Bash',
          { command: `cat "${inSpaced}"` },
        ],
        [
          'Bash',
          {
            command: `cat ${inSpaced.replaceAll(
              ' ',
              '\\ ',
            )}`,
          },
        ],
        [
          'Write',
          {
            file_path: join(
              personal,
              'new',
              'folder',
              'notes.md',
            ),
          },
        ],
        [
          'Grep',
          {
            pattern: 'Personal',
            path: personal,
          },
        ],
        [
          'Glob',
          { pattern: `${personal}/**/*.md` },
        ],
      ] as [string, Record<string, string>][]) {
      expect(
        answer({
          tool,
          input,
        }),
        JSON.stringify(input),
      ).toMatchObject({ permissionDecision: 'deny' })
    }

    const theirMemory = memoryPath({ file: 'poleis/personal.md' })
    const ourMemory = memoryPath({ file: 'poleis/work.md' })
    const wrongMemory = answer({
      tool: 'Edit',
      input: { file_path: theirMemory },
    })
    expect(wrongMemory.permissionDecision).toBe('deny')
    expect(wrongMemory.permissionDecisionReason).toContain(`use ${ourMemory}, or repeat this call`)

    for (const memory of [
      theirMemory,
      ourMemory,
    ]) {
      expect(answer({
        tool: 'Edit',
        input: { file_path: memory },
      })).toBe('')
    }

    const refused = answer({ input: { file_path: theirs } })
    expect(refused.permissionDecision).toBe('deny')
    expect(refused.permissionDecisionReason).toContain('the polis personal')

    const [
      , whenAsked,
    ] = /`([^`]+)`/.exec(refused.permissionDecisionReason)!
    spawnSync(
      'sh',
      [
        '-c',
        whenAsked!,
      ],
      { env: worker.env },
    )
    expect(answer({ input: { file_path: theirs } })).toBe('')

    await titan.chat({ text: 'Which polis are you in?' })
    const own = othrys.claude.sessions.find(session => session.env.OTHRYS_TITAN === titan.id
      && session.env.OTHRYS_ACTOR === 'titan')!
    expect(own.env.OTHRYS_POLIS).toBe('personal')
    expect(JSON.stringify(own.config?.settings)).toContain(`Read(/${work}/**)`)
  },
)

test(
  'the first polis takes no account from the Titans already there, and once the last one is removed any account may be used again',
  async () => {
    settingsKeptAfter()
    editSettings({
      change: ({ document }) => {
        delete document.poleis
        delete document.titans[titan.id]!.polis
      },
    })
    await titan.owner({
      args: [
        'polis',
        '--new',
        '--name',
        'athens',
        '--accounts',
        'claude:work',
      ],
    })
    expect(savedSettings().poleis!.athens!.accounts).toEqual(['claude:work'])
    expect(savedSettings().poleis!.shared!.accounts).toEqual(expect.arrayContaining([
      'claude:test',
      'claude:work',
    ]))
    const first = titan.folder({ name: 'after-first-polis' })
    await created({
      key: 'after-first-polis',
      folder: first,
    })
    await titan.owner({
      args: startArgs({
        key: 'after-first-polis',
        extra: [
          '--account',
          'claude:test',
        ],
      }),
    })
    expect(await loginOf({ cwd: first })).toBe(personalLogin)

    editSettings({
      change: ({ document }) => {
        document.poleis = { athens: document.poleis!.athens! }
      },
    })
    await titan.owner({
      args: [
        'polis',
        '--name',
        'athens',
        '--remove',
      ],
    })
    expect(savedSettings().poleis).toBeUndefined()
  },
)

test(
  'othrys polis makes a polis and changes one, a create sent again changes nothing, and what settings.json refuses is refused with nothing saved',
  async () => {
    settingsKeptAfter()
    const make = [
      'polis',
      '--new',
      '--name',
      'athens',
      '--accounts',
      'claude:test',
      '--icon',
      'owl',
      '--color',
      'rose',
    ]
    const made = await titan.owner({ args: make })
    expect(made).toMatchObject({
      polis: 'athens',
      changed: ['poleis.athens'],
    })
    expect(savedSettings().poleis!.athens).toEqual({
      folders: [],
      accounts: ['claude:test'],
      icon: 'owl',
      color: 'rose',
    })
    expect((await titan.owner({ args: make })).changed).toEqual([])

    const folder = titan.folder({ name: 'athens' })
    const changed = await titan.owner({
      args: [
        'polis',
        '--name',
        'athens',
        '--folders',
        folder,
        '--color',
        'teal',
      ],
    })
    expect(changed.changed).toEqual([
      'poleis.athens.folders',
      'poleis.athens.color',
    ])
    expect(savedSettings().poleis!.athens).toEqual({
      folders: [folder],
      accounts: ['claude:test'],
      icon: 'owl',
      color: 'teal',
    })
    expect(readFileSync(
      settingsChangesPath(),
      'utf8',
    )).toContain('"key":"poleis.athens.color"')

    const before = savedSettings().poleis
    const refusals: [string[], string][] = [
      [
        [
          '--new',
          '--name',
          'work',
          '--accounts',
          'claude:test',
        ],
        'polis work already exists',
      ],
      [
        [
          '--name',
          'nowhere',
          '--color',
          'teal',
        ],
        'there is no polis nowhere',
      ],
      [
        [
          '--new',
          '--name',
          'delphi',
        ],
        'a new polis needs at least one account',
      ],
      [
        [
          '--new',
          '--name',
          'delphi',
          '--accounts',
          'claude:nobody',
        ],
        'claude:nobody is not a registered account',
      ],
      [
        [
          '--name',
          'athens',
          '--folders',
          personal,
        ],
        'a folder belongs to one polis',
      ],
      [
        [
          '--name',
          'athens',
          '--icon',
          'nope',
        ],
        '--icon nope is not one of',
      ],
      [
        [
          '--name',
          'Athens!',
          '--color',
          'teal',
        ],
        'polis name Athens! is not valid',
      ],
    ]

    for (const [
      args,
      error,
    ] of refusals) {
      const refused = await titan.ownerRefused({
        args: [
          'polis',
          ...args,
        ],
      })
      expect(refused.error).toContain(error)
    }

    const stale = await titan.ownerRefused({
      args: [
        'polis',
        '--name',
        'athens',
        '--color',
        'slate',
        '--if-revision',
        '1',
      ],
    })
    expect(stale.code).toBe('REVISION_CONFLICT')
    expect(savedSettings().poleis).toEqual(before)
  },
)

test(
  'a start moves archived memories into the archive of the polis their heading names, keeps a copy of the old archive, and leaves the rest where it was',
  async () => {
    settingsKeptAfter()
    const files = [
      'archive.md',
      'archive/personal.md',
      'archive/work.md',
    ]
    onTestFinished(() => files.forEach(file => rmSync(
      memoryPath({ file }),
      { force: true },
    )))
    const [
      shared,
      ofPersonal,
      ofWork,
    ] = files as [string, string, string]
    editSettings({
      change: ({ document }) => {
        document.titans[titan.id]!.name = 'Argus'
        document.projects['Client App'] = {
          repo: join(
            work,
            'client-app',
          ),
          titans: [titan.id],
        }
        document.projects.lent = {
          repo: join(
            work,
            'lent',
          ),
          titans: [titan.id],
          poleis: ['personal'],
        }
        document.projects.common = {
          repo: join(
            work,
            'common',
          ),
          titans: [titan.id],
          poleis: [
            'personal',
            'work',
          ],
        }
      },
    })
    const section = ({ heading }: { heading: string }) => `## ${heading}\n\n- About ${heading}\n`
    const headings = [
      `titans/${titan.id}.md (12-08 pass)`,
      'inscribe pass (Argus)',
      'projects/lent.md',
      'projects/client-app/memory.md',
      'poleis/work.md',
      'projects/common.md',
      'owner.md',
      'inscribe pass (budget)',
    ]
    const archive = [
      '# Archive\n',
      ...headings.map(heading => section({ heading })),
    ].join('\n')
    saveMemory({
      file: ofWork,
      text: '# Archive\n\n- Already here.\n',
    })
    await othrys.restart({
      whileStopped: () => saveMemory({
        file: shared,
        text: archive,
      }),
    })

    const placed = ({ file }: { file: string }) => headings
      .filter(heading => readMemory({ file }).includes(section({ heading }).trimEnd()))
    const [
      ofTitan,
      namingTitan,
      ofAttachedProject,
      ofProject,
      ofPolis,
      ...rest
    ] = headings
    expect(placed({ file: ofPersonal })).toEqual([
      ofTitan,
      namingTitan,
      ofAttachedProject,
    ])
    expect(placed({ file: ofWork })).toEqual([
      ofProject,
      ofPolis,
    ])
    expect(readMemory({ file: ofWork })).toContain('- Already here.')
    expect(placed({ file: shared })).toEqual(rest)
    const backups = join(
      dirname(memoryDir()),
      'backups',
    )
    expect(readdirSync(backups).filter(name => name.startsWith('memory-archive-'))
      .map(name => readFileSync(
        join(
          backups,
          name,
        ),
        'utf8',
      ))).toContain(archive)
  },
)

test(
  'renaming a polis takes its Titans and its memory along and tells them, and a polis goes only when no Titan is in it',
  async () => {
    settingsKeptAfter()
    const files = [
      'work',
      'guests',
      'earlier',
    ].map(polis => `poleis/${polis}.md`)
    const archives = [
      'archive/work.md',
      'archive/guests.md',
    ]
    onTestFinished(() => [
      ...files,
      ...archives,
    ].forEach(file => rmSync(
      memoryPath({ file }),
      { force: true },
    )))
    const [
      work,
      guests,
      earlier,
    ] = files as [string, string, string]
    const accounts = savedSettings().poleis!.work!.accounts
    editSettings({
      change: ({ document }) => {
        document.titans[titan.id]!.polis = 'work'
        document.titans.gone = {
          ...document.titans[titan.id]!,
          name: 'Gone',
        }
        document.poleis!.empty = {
          folders: [],
          accounts,
        }
      },
    })
    saveMemory({
      file: work,
      text: 'Clients come first.',
    })
    saveMemory({
      file: archives[0]!,
      text: 'An old rule.',
    })
    saveMemory({
      file: earlier,
      text: 'From a polis that is gone.',
    })
    const change = ({ args }: { args: string[] }) => [
      'polis',
      '--name',
      ...args,
    ]

    for (const [
      args,
      error,
    ] of [
        [
          [
            'work',
            '--rename',
            'personal',
          ],
          'polis personal already exists',
        ],
        [
          [
            'work',
            '--rename',
            'earlier',
          ],
          'still holds the memory of an earlier polis',
        ],
        [
          [
            'work',
            '--rename',
            'Clients!',
          ],
          'is not valid',
        ],
        [
          [
            'work',
            '--rename',
            'guests',
            '--color',
            'teal',
          ],
          'each go alone',
        ],
        [
          [
            'work',
            '--remove',
          ],
          'polis work still has',
        ],
      ] as [string[], string][]) {
      expect((await titan.ownerRefused({ args: change({ args }) })).error).toContain(error)
    }

    expect(readMemory({ file: work })).toBe('Clients come first.')
    expect(readMemory({ file: earlier })).toBe('From a polis that is gone.')

    const rename = [
      ...change({ args: ['work'] }),
      '--rename',
      'guests',
      '--event-id',
      'rename-work',
    ]
    expect(await titan.owner({ args: rename })).toMatchObject({
      polis: 'guests',
      accounts,
    })
    expect((await titan.owner({ args: rename })).changed).toEqual([])
    const renamed = savedSettings()
    expect(Object.keys(renamed.poleis!)).toEqual([
      'personal',
      'guests',
      'empty',
    ])
    expect(renamed.titans[titan.id]!.polis).toBe('guests')
    expect(readMemory({ file: guests })).toBe('Clients come first.')
    expect(readMemory({ file: work })).toBe('')
    expect(archives.map(file => readMemory({ file }))).toEqual([
      '',
      'An old rule.',
    ])
    expect(eventLog.readEvents({
      titanId: titan.id,
      types: ['titan.message'],
    }).filter(event => JSON.stringify(event.data).includes('The polis work is now called guests. Its memory is memory/poleis/guests.md.')))
      .toHaveLength(1)

    await titan.owner({
      args: change({
        args: [
          'empty',
          '--remove',
        ],
      }),
    })
    expect(Object.keys(savedSettings().poleis!)).toEqual([
      'personal',
      'guests',
    ])
  },
)

test(
  'a project attached to a second polis keeps the one of its folder, goes back to its folder when taken off, and follows a polis that is renamed or removed',
  async () => {
    settingsKeptAfter()
    editSettings({
      change: ({ document }) => {
        const { accounts } = document.poleis!.work!
        document.poleis!.third = {
          folders: [],
          accounts,
        }
        document.projects.app = {
          repo: titan.folder({ name: 'work/app' }),
          titans: [titan.id],
        }
        document.projects.loose = { titans: [] }
      },
    })
    const polis = ({ args }: { args: string[] }) => titan.owner({
      args: [
        'polis',
        '--name',
        ...args,
      ],
    })
    const listOf = ({ project }: { project: string }) => savedSettings().projects[project]!.poleis

    await polis({
      args: [
        'personal',
        '--attach',
        'app',
      ],
    })
    expect(listOf({ project: 'app' })).toEqual([
      'work',
      'personal',
    ])
    expect((await polis({
      args: [
        'work',
        '--attach',
        'app',
      ],
    })).changed).toEqual([])

    await polis({
      args: [
        'personal',
        '--detach',
        'app',
      ],
    })
    expect(savedSettings().projects.app).not.toHaveProperty('poleis')
    const stays = await polis({
      args: [
        'work',
        '--detach',
        'app',
      ],
    })
    expect(stays.changed).toEqual([])
    expect(JSON.stringify(stays)).toContain('Project app stays in polis work')

    for (const project of [
      'app',
      'loose',
    ]) {
      await polis({
        args: [
          'third',
          '--attach',
          project,
        ],
      })
    }

    await polis({
      args: [
        'work',
        '--detach',
        'app',
      ],
    })
    expect(listOf({ project: 'app' })).toEqual(['third'])
    await polis({
      args: [
        'third',
        '--rename',
        'guests',
      ],
    })
    expect(listOf({ project: 'app' })).toEqual(['guests'])
    expect(listOf({ project: 'loose' })).toEqual(['guests'])
    await polis({
      args: [
        'personal',
        '--attach',
        'loose',
      ],
    })
    await polis({
      args: [
        'guests',
        '--remove',
      ],
    })
    expect(savedSettings().projects.app).not.toHaveProperty('poleis')
    expect(listOf({ project: 'loose' })).toEqual(['personal'])

    for (const [
      args,
      error,
    ] of [
        [
          [
            'personal',
            '--attach',
            'nothing-here',
          ],
          'there is no project nothing-here',
        ],
        [
          [
            'nowhere',
            '--attach',
            'app',
          ],
          'there is no polis nowhere',
        ],
        [
          [
            'personal',
            '--attach',
            'app',
            '--detach',
            'loose',
          ],
          'each go alone',
        ],
      ] as [string[], string][]) {
      expect((await titan.ownerRefused({
        args: [
          'polis',
          '--name',
          ...args,
        ],
      })).error).toContain(error)
    }
  },
)

test(
  'the page learns that a project is in its only polis by itself through a Titan, or through its folder when its list says the same, and not when only its list puts it there',
  () => {
    settingsKeptAfter()
    editSettings({
      change: ({ document }) => {
        document.projects['of-titan'] = {
          repo: join(
            homedir(),
            'of-titan',
          ),
          titans: [titan.id],
        }
        document.projects['of-neighbor'] = {
          repo: `${homedir()}-neighbor/app`,
          titans: [],
        }
        document.projects['of-folder-and-list'] = {
          repo: titan.folder({ name: 'work/listed' }),
          titans: [],
          poleis: ['work'],
        }
        document.projects['of-list'] = {
          repo: titan.folder({ name: 'work/elsewhere' }),
          titans: [],
          poleis: ['personal'],
        }
      },
    })

    expect(pageProjects({ document: readSettingsFile().document })).toMatchObject({
      'of-titan': {
        folder: '~/of-titan',
        poleis: ['personal'],
        byItself: true,
      },
      'of-neighbor': { folder: `${homedir()}-neighbor/app` },
      'of-folder-and-list': {
        poleis: ['work'],
        byItself: true,
      },
      'of-list': {
        poleis: ['personal'],
        byItself: false,
      },
    })
  },
)

test(
  'a new polis is offered the first free city whose own icon is free too, and another free icon only once every city icon is taken',
  () => {
    expect(pickPolis({
      poleis: {
        personal: {
          icon: 'temple',
          color: 'teal',
        },
        work: {
          icon: 'stoa',
          color: 'violet',
        },
      },
    })).toEqual({
      name: 'athens',
      icon: 'owl',
      color: 'rose',
    })
    expect(pickPolis({ poleis: { personal: { icon: 'owl' } } })).toMatchObject({
      name: 'sparta',
      icon: 'walls',
    })

    const allButLyre = Object.fromEntries(POLIS_ICONS.filter(icon => icon !== 'lyre')
      .map(icon => [
        `polis-of-${icon}`,
        { icon },
      ]))
    expect(pickPolis({ poleis: allButLyre })).toMatchObject({
      name: 'lesbos',
      icon: 'lyre',
    })

    const every = Object.fromEntries(POLIS_ICONS.map(icon => [
      `polis-of-${icon}`,
      { icon },
    ]))
    expect(pickPolis({ poleis: every })).toMatchObject({
      name: 'athens',
      icon: POLIS_ICONS[0],
    })
  },
)

test(
  'a polis change sent again with its event id after a later change leaves the later change',
  async () => {
    settingsKeptAfter()
    const recolor = ({
      color,
      eventId,
    }: {
      color: string
      eventId: string
    }) => titan.owner({
      args: [
        'polis',
        '--name',
        'work',
        '--color',
        color,
        '--event-id',
        eventId,
      ],
    })
    await recolor({
      color: 'rose',
      eventId: 'recolor-work-rose',
    })
    await recolor({
      color: 'teal',
      eventId: 'recolor-work-teal',
    })
    const retried = await recolor({
      color: 'rose',
      eventId: 'recolor-work-rose',
    })
    expect(retried.changed).toEqual([])
    expect(savedSettings().poleis!.work!.color).toBe('teal')
  },
)
