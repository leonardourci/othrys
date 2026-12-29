// Runs for: apps/hook, apps/server/memory, apps/server/titan, apps/server/accounts
// Holds: which accounts and folders a start may use, worktrees and copies, and `--once`; the hook that keeps a session out of another Titan's files; the start that splits the archive per Titan; an export from before Titans held folders; and `othrys titan set` for folders and accounts.
import { spawnSync } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { loadTitan } from '#store/store.ts'
import { beforeAll, beforeEach, expect, onTestFinished, test } from 'vitest'
import { memoryDir, memoryPath, readMemory, saveMemory } from '#memory/files.ts'
import { settingsPath } from '#settings/file.ts'
import { othrys as runOthrys, startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'
import { answerQuota, forgetQuota } from '../setup/quota.ts'
import { editSettings, savedSettings } from '../setup/settings-file.ts'

import { taskStateText } from '../setup/task-folder.ts'
import { git } from '../setup/upgrade.ts'

let othrys: Othrys
let titan: Titan
let office: Titan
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

const shellRuleTakes = ({
  rule,
  command,
}: {
  rule: string
  command: string
}) => {
  const [
    , pattern,
  ] = /^Bash\((.*)\)$/.exec(rule) ?? []

  return pattern?.split('*').every(part => command.includes(part)) ?? false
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
  office = await othrys.titan()
  personal = titan.folder({ name: 'personal' })
  work = titan.folder({ name: 'work' })
  editSettings({
    change: ({ document }) => {
      document.accounts['claude:work'] = {
        provider: 'claude',
        folder: workLogin,
      }
      Object.assign(
        document.titans[titan.id]!,
        {
          name: 'Hestia',
          folders: [personal],
          accounts: [
            'claude:test',
            'codex:test',
          ],
        },
      )
      Object.assign(
        document.titans[office.id]!,
        {
          name: 'Hades',
          folders: [work],
          accounts: ['claude:work'],
        },
      )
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
  by = titan,
}: {
  key: string
  folder: string
  by?: Titan
}): Promise<string> => {
  const { card } = await by.owner({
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

const loginOf = async ({
  cwd,
  by = titan,
}: {
  cwd: string
  by?: Titan
}) => {
  const agent = await by.agent({ cwd })

  return agent.env.CLAUDE_CONFIG_DIR
}

test(
  'the Titan of a task decides its accounts, in its own folders, in a folder nobody lists and in one two Titans have, and a folder of another Titan starts nothing there',
  async () => {
    const both = titan.folder({ name: 'both' })
    editSettings({
      change: ({ document }) => {
        document.titans[titan.id]!.folders!.push(both)
        document.titans[office.id]!.folders!.push(both)
      },
    })

    for (const [
      by,
      folder,
      expected,
    ] of [
        [
          titan,
          titan.folder({ name: 'personal/site' }),
          personalLogin,
        ],
        [
          titan,
          titan.folder({ name: 'unlisted' }),
          personalLogin,
        ],
        [
          titan,
          both,
          personalLogin,
        ],
        [
          office,
          titan.folder({ name: 'work/notes' }),
          workLogin,
        ],
        [
          office,
          titan.folder({ name: 'both/inside' }),
          workLogin,
        ],
      ] as const) {
      const key = folder.split('/').at(-1)!
      await created({
        key,
        folder,
        by,
      })
      await by.owner({ args: startArgs({ key }) })
      expect(await loginOf({
        cwd: folder,
        by,
      })).toBe(expected)
    }

    const theirs = titan.folder({ name: 'work/closed' })
    await created({
      key: 'closed',
      folder: theirs,
    })
    const refused = await titan.ownerRefused({ args: startArgs({ key: 'closed' }) })
    expect(refused.code).toBe('FOLDER_NOT_ALLOWED')
    expect(refused.error).toContain('belongs to Titan Hades and not to Hestia')
    const help = JSON.stringify(refused.help)
    expect(help).toContain('--once')
    expect(help).toContain(`titans.${titan.id}.folders`)
    expect(othrys.claude.sessions.some(session => session.cwd === theirs)).toBe(false)

    await titan.owner({
      args: startArgs({
        key: 'closed',
        extra: [
          '--account',
          'claude:work',
          '--once',
        ],
      }),
    })
    expect((await titan.agent({ cwd: theirs })).env).toMatchObject({
      CLAUDE_CONFIG_DIR: workLogin,
      OTHRYS_OPEN_FOLDER: theirs,
    })
  },
)

test(
  'a worktree and an Othrys copy count as the folder they come from',
  async () => {
    const app = titan.folder({ name: 'work/app' })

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
        cwd: app,
        args,
      })
    }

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
    await created({
      key: 'worktree',
      folder: worktree,
    })
    expect((await titan.ownerRefused({ args: startArgs({ key: 'worktree' }) })).code).toBe('FOLDER_NOT_ALLOWED')

    await office.owner({
      args: [
        'project',
        'add',
        app,
      ],
    })
    const copied = await office.owner({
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
    expect(await loginOf({
      cwd: copy,
      by: office,
    })).toBe(workLogin)
  },
)

test(
  'an account that is not the Titan\'s starts nothing and says what fits, and --once starts that one task without changing any setting',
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
    expect(refused.error).toContain('account claude:work is not one of Titan Hestia’s')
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
      check: () => taskStateText({ task }).includes('account claude:work, level medium, one-off outside this Titan’s folders and accounts'),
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

const titanMessages = () => {
  const { state } = loadTitan({ titanId: titan.id })

  return (state.titanMessages ?? []).map(({ text }) => text)
}

const oldPolis = ({ document }: { document: object }) =>
  (document as { poleis: { work: { accounts: string[] } } }).poleis.work

test(
  'removing an account takes it from its Titans, also in what the version before reads, and a new account says that no Titan lists it',
  async () => {
    editSettings({
      change: ({ document }) => {
        Object.values(document.titans).forEach(titan => titan.accounts ??= ['claude:test'])
        Object.assign(
          document,
          {
            poleis: {
              work: {
                folders: [],
                accounts: ['claude:work'],
              },
            },
          },
        )
      },
    })
    onTestFinished(() => editSettings({
      change: ({ document }) => {
        delete (document as { poleis?: unknown }).poleis
      },
    }))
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
    expect(JSON.stringify(accountSet.help)).toContain('No Titan lists claude:extra')
    editSettings({
      change: ({ document }) => {
        document.titans[office.id]!.accounts!.push('claude:extra')
        oldPolis({ document }).accounts.push('claude:extra')
      },
    })
    await titan.owner({
      args: [
        'account',
        'remove',
        'claude:extra',
      ],
    })
    expect(savedSettings().titans[office.id]!.accounts).toEqual(['claude:work'])
    expect(oldPolis({ document: savedSettings() }).accounts).toEqual(['claude:work'])
  },
)

test(
  'restoring an export from before Titans held folders gives each Titan its part, with the memory',
  async () => {
    const settings = settingsKeptAfter()
    const {
      folders: _folders,
      accounts: _accounts,
      ...own
    } = settings.titans[titan.id]!
    void _folders
    void _accounts
    const file = join(
      titan.folder({ name: 'export' }),
      'export.json',
    )
    writeFileSync(
      file,
      JSON.stringify({
        othrys: 'older',
        settings: {
          ...settings,
          titans: {
            [titan.id]: {
              ...own,
              polis: 'guild',
            },
          },
          poleis: {
            guild: {
              folders: [work],
              accounts: ['claude:work'],
            },
          },
        },
        memory: { 'poleis/guild.md': 'Guild rules.' },
      }),
    )
    await titan.owner({
      args: [
        'restore',
        file,
        '--apply',
      ],
    })
    expect(savedSettings().titans[titan.id]).toMatchObject({
      folders: [work],
      accounts: ['claude:work'],
    })
    expect(readMemory({ file: `titans/${titan.id}.md` })).toContain('Guild rules.')
  },
)

test(
  'the owner’s last act decides Titan’s account: a pick outside the list stays through other changes, and taking the account off moves Titan once',
  async () => {
    const listed = ({ accounts }: { accounts: string[] }) => editSettings({
      change: ({ document }) => {
        document.titans[titan.id]!.accounts = accounts
      },
    })
    const loginOf = async ({ text }: { text: string }) =>
      (await titan.chat({ text })).env.CLAUDE_CONFIG_DIR
    const moves = () => titanMessages()
      .filter(text => text.includes('was taken off its accounts'))
    expect(await loginOf({ text: 'start at home' })).toBe(personalLogin)
    const page = await titan.page()
    const picked = await page.send({
      name: 'titan-agent',
      args: [
        JSON.stringify({
          harness: 'claude',
          account: 'claude:work',
        }),
      ],
    })
    page.close()
    expect(picked.type).toBe('receipt')
    expect(await loginOf({ text: 'now at work' })).toBe(workLogin)
    listed({ accounts: ['claude:test'] })
    expect(await loginOf({ text: 'still at work' })).toBe(workLogin)
    listed({
      accounts: [
        'claude:test',
        'claude:work',
      ],
    })
    expect(await loginOf({ text: 'at work, now listed' })).toBe(workLogin)
    expect(moves()).toEqual([])

    listed({ accounts: ['claude:test'] })
    expect(await loginOf({ text: 'back home' })).toBe(personalLogin)
    listed({
      accounts: [
        'claude:work',
        'claude:test',
      ],
    })
    expect(await loginOf({ text: 'still at home' })).toBe(personalLogin)
    expect(moves()).toEqual([expect.stringMatching(/^Titan goes on with claude:test.*, because claude:work was taken off its accounts$/)])
  },
)

test(
  'a worker whose account was taken off its Titan goes on with one that is left at its next message, while a one-off stays',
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
        document.titans[titan.id]!.accounts = ['codex:test']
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
    await until({
      what: 'the worker to go on with the only account left',
      check: () => othrys.codex.sessions.some(({
        cwd,
        received,
      }) => cwd === listed && received.some(text => text.includes('one more thing'))),
    })
    const { id } = await titan.task({ key: 'listed' })
    expect(started({ cwd: listed })).toHaveLength(before)
    await until({
      what: 'the task’s chat to say why',
      check: () => loadTitan({ titanId: titan.id }).state.titanMessages
        ?.some(message => message.task === id && message.text === 'The worker goes on with codex:test, because claude:test was taken off its accounts'),
    })
  },
)

test(
  'a session Othrys starts refuses a file of another Titan, says how to go on when the owner asked, and never stops its own files',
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
        document.titans[titan.id]!.folders!.push(spaced)
      },
    })
    await created({
      key: 'stay-in-work',
      folder: work,
      by: office,
    })
    await office.owner({ args: startArgs({ key: 'stay-in-work' }) })
    const worker = await office.agent({ cwd: work })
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
      'Bash(*rules.md*)',
      `Read(/${process.env.OTHRYS_HOME!}/hypnos/*/rules.md)`,
    ]))
    expect(handlers.filter(handler => handler.if?.includes(work))).toEqual([])

    const answer = ({
      tool = 'Read',
      input,
    }: {
      tool?: string
      input: Record<string, string>
    }) => {
      const handler = groups.find(group => group.matcher.split('|').includes(tool))!.hooks
        .find(({ if: rule }) => tool !== 'Bash' || shellRuleTakes({
          rule: rule!,
          command: input.command!,
        }))

      if (!handler) {
        return ''
      }

      const {
        error,
        stdout,
      } = spawnSync(
        handler.command,
        handler.args,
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

    const theirMemory = memoryPath({ file: `titans/${titan.id}.md` })
    const ourMemory = memoryPath({ file: `titans/${office.id}.md` })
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

    const copyOfAllMemories = join(
      process.env.OTHRYS_HOME!,
      'backups',
      'before-titans.json',
    )
    const theirAwayPreferences = join(
      process.env.OTHRYS_HOME!,
      'hypnos',
      titan.id,
      'rules.md',
    )

    for (const file of [
      copyOfAllMemories,
      theirAwayPreferences,
    ]) {
      mkdirSync(
        dirname(file),
        { recursive: true },
      )
      writeFileSync(
        file,
        '{}',
      )
      onTestFinished(() => rmSync(file))
      const read = {
        tool: 'Bash',
        input: { command: `cat ${file}` },
      }
      expect(
        answer(read),
        file,
      ).toMatchObject({ permissionDecision: 'deny' })
      expect(
        answer(read),
        file,
      ).toBe('')
    }

    const refused = answer({ input: { file_path: theirs } })
    expect(refused.permissionDecision).toBe('deny')
    expect(refused.permissionDecisionReason).toContain('the Titan Hestia')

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

    await titan.chat({ text: 'Which files may you open?' })
    const own = othrys.claude.sessions.find(session => session.env.OTHRYS_TITAN === titan.id
      && session.env.OTHRYS_ACTOR === 'titan')!
    expect(JSON.stringify(own.config?.settings)).toContain(`Read(/${work}/**)`)
  },
)

test(
  'othrys titan set gives a Titan folders and accounts, one by one or all, refuses what settings.json refuses, and a change sent again leaves a later one',
  async () => {
    const set = ({ args }: { args: string[] }) => titan.owner({
      args: [
        'titan',
        'set',
        ...args,
      ],
    })
    const own = () => savedSettings().titans[titan.id]!
    const inside = join(
      work,
      'inside',
    )
    const add = [
      '--add',
      inside,
      '--event-id',
      'add-inside',
    ]
    expect((await set({ args: add })).folders).toEqual([
      personal,
      inside,
    ])
    await set({
      args: [
        '--drop',
        inside,
      ],
    })
    expect((await set({ args: add })).changed).toEqual([])
    expect(own().folders).toEqual([personal])

    await set({
      args: [
        '--folders',
        `${personal}, ${work}`,
        '--accounts',
        'claude:work',
      ],
    })
    expect(own()).toMatchObject({
      name: 'Hestia',
      folders: [
        personal,
        work,
      ],
      accounts: ['claude:work'],
    })

    const refused = await titan.ownerRefused({
      args: [
        'titan',
        'set',
        '--add',
        'claude:nobody',
      ],
    })
    expect(refused.error).toContain('claude:nobody is not a registered account')
    expect(own().accounts).toEqual(['claude:work'])
  },
)

test(
  'a Titan without a list uses every account, and dropping one lists all the others',
  async () => {
    editSettings({
      change: ({ document }) => {
        delete document.titans[titan.id]!.accounts
      },
    })
    const page = () => othrys.home().settings.settings.titans[titan.id]
    await until({
      what: 'the page to show a Titan without a list',
      check: () => page() !== undefined && page()!.accounts === undefined,
    })
    const registered = Object.keys(savedSettings().accounts)
    await titan.owner({
      args: [
        'titan',
        'set',
        '--drop',
        'claude:work',
      ],
    })
    expect(savedSettings().titans[titan.id]!.accounts)
      .toEqual(expect.arrayContaining(registered.filter(name => name !== 'claude:work')))
    expect(savedSettings().titans[titan.id]!.accounts).not.toContain('claude:work')
  },
)

test(
  'a start moves archived memories into the archive of the Titan their heading names, keeps a copy of the old archive, and leaves the rest where it was',
  async () => {
    settingsKeptAfter()
    const files = [
      'archive.md',
      `archive/titans/${titan.id}.md`,
      `archive/titans/${office.id}.md`,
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
          titans: [office.id],
        }
        document.projects.lent = {
          repo: join(
            personal,
            'lent',
          ),
          titans: [titan.id],
        }
        document.projects.common = {
          repo: titan.folder({ name: 'common' }),
          titans: [titan.id],
        }
      },
    })
    const section = ({ heading }: { heading: string }) => `## ${heading}\n\n- About ${heading}\n`
    const headings = [
      `titans/${titan.id}.md (12-08 pass)`,
      'inscribe pass (Argus)',
      'projects/lent.md',
      'projects/client-app/memory.md',
      `titans/${office.id}/memory.md`,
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
      ofOwnProject,
      ofProject,
      ofOffice,
      ...rest
    ] = headings
    expect(placed({ file: ofPersonal })).toEqual([
      ofTitan,
      namingTitan,
      ofOwnProject,
    ])
    expect(placed({ file: ofWork })).toEqual([
      ofProject,
      ofOffice,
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
