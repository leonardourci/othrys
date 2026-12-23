import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, onTestFinished, test } from 'vitest'
import { othrysHome } from '#store/paths.ts'
import { settingsChangesPath, settingsPath, settingsReplacement, updateSettingsFile } from '#settings/file.ts'
import type { Polis } from '#poleis/poleis.service.ts'
import { schemaText } from '#settings/schema-file.ts'
import { readMemory, saveMemory } from '#memory/files.ts'
import { operation, parsed, startOthrys, until, type Othrys, type Titan } from './setup/othrys.ts'
import { appendOldCardProject, appendOldProject } from './setup/old-home.ts'
import { editSettings, savedSettings } from './setup/settings-file.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

const changeLines = (): unknown[] => readFileSync(
  settingsChangesPath(),
  'utf8',
).trim()
  .split('\n')
  .map(line => JSON.parse(line) as unknown)

const settings = async ({ titan }: { titan: Titan }) => (await titan.owner({
  args: [
    'settings',
    'show',
  ],
})).settings

test(
  'a hand edit of settings.json applies at once and is recorded, and an invalid one keeps the last valid settings until it is fixed',
  async () => {
    const titan = await othrys.titan()
    editSettings({
      change: ({ document }) => {
        document.global.theme = 'light'
        document.global.allowedHosts = ['mac.example.ts.net']
      },
    })
    expect(await settings({ titan })).toMatchObject({
      theme: 'light',
      allowedHosts: ['mac.example.ts.net'],
    })
    await until({
      what: 'the page to show the hand edit',
      check: () => othrys.home().settings.settings.theme === 'light',
    })
    expect(changeLines()).toContainEqual(expect.objectContaining({
      actor: 'file',
      key: 'global.theme',
      after: 'light',
    }))

    editSettings({
      change: ({ document }) => {
        document.global.theme = 'purple'
      },
    })
    const shown = await titan.owner({
      args: [
        'settings',
        'show',
      ],
    })
    expect(shown.settings.theme).toBe('light')
    expect(shown.issue).toContain('global')
    const refused = await titan.ownerRefused({
      args: [
        'settings',
        'set',
        '--json',
        '{"theme":"dark"}',
      ],
    })
    expect(refused.code).toBe('CONFLICT')
    expect(savedSettings().global.theme).toBe('purple')
    expect(parsed(await operation({
      env: process.env,
      args: [
        'setup',
        'check',
        '--titan',
        titan.id,
      ],
    })).missing).toContainEqual(expect.objectContaining({
      name: 'settings',
      missing: expect.stringContaining('global'),
    }))

    const repaired = savedSettings()
    writeFileSync(
      settingsPath(),
      '',
    )
    const truncated = await titan.owner({
      args: [
        'settings',
        'show',
      ],
    })
    expect(truncated.issue).toContain('not valid JSON')
    expect(truncated.settings.allowedHosts).toEqual(['mac.example.ts.net'])

    repaired.global.theme = 'dark'
    writeFileSync(
      settingsPath(),
      JSON.stringify(repaired),
    )
    expect(await settings({ titan })).toMatchObject({ theme: 'dark' })
  },
)

test.each([
  {
    claude: 'exec sleep 30',
    reported: false,
  },
  {
    claude: 'exit 1',
    reported: true,
  },
])(
  'setup check names an account signed out only when its CLI says so, not when the check runs out of time ($claude)',
  async ({
    claude,
    reported,
  }) => {
    const titan = await othrys.titan()
    const bin = join(
      process.env.TMPDIR!,
      `claude-${reported ? 'signed-out' : 'slow'}`,
    )
    mkdirSync(
      bin,
      { recursive: true },
    )
    writeFileSync(
      join(
        bin,
        'claude',
      ),
      `#!/bin/sh\n${claude}\n`,
      { mode: 0o755 },
    )
    const names = (parsed(await operation({
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
      },
      args: [
        'setup',
        'check',
        '--titan',
        titan.id,
      ],
    })).missing as { name: string }[]).map(item => item.name)

    expect(names.includes('auth:claude:test')).toBe(reported)
  },
)

test(
  'setup check asks the default login without naming its folder, and any other folder with it',
  async () => {
    const titan = await othrys.titan()
    const bin = join(
      process.env.TMPDIR!,
      'claude-default-login',
    )
    mkdirSync(
      bin,
      { recursive: true },
    )
    // Like Claude Code: naming a folder reads that folder's login, so only a folder marked signed in answers yes.
    writeFileSync(
      join(
        bin,
        'claude',
      ),
      '#!/bin/sh\nif [ -n "$CLAUDE_CONFIG_DIR" ] && [ ! -f "$CLAUDE_CONFIG_DIR/signed-in" ]; then echo \'{"loggedIn":false}\'; exit 1; fi\necho \'{"loggedIn":true}\'\n',
      { mode: 0o755 },
    )
    const home = join(
      process.env.HOME!,
      '.claude',
    )
    const other = join(
      process.env.TMPDIR!,
      'claude-other-login',
    )

    for (const folder of [
      home,
      other,
    ]) {
      mkdirSync(
        folder,
        { recursive: true },
      )
    }

    const saved = savedSettings()
    onTestFinished(() => editSettings({
      change: ({ document }) => {
        document.accounts = saved.accounts
      },
    }))
    editSettings({
      change: ({ document }) => {
        document.accounts['claude:home'] = {
          provider: 'claude',
          folder: home,
        }
        document.accounts['claude:other'] = {
          provider: 'claude',
          folder: other,
        }
      },
    })
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
    }
    delete env.CLAUDE_CONFIG_DIR
    const names = (parsed(await operation({
      env,
      args: [
        'setup',
        'check',
        '--titan',
        titan.id,
      ],
    })).missing as { name: string }[]).map(item => item.name)

    expect(names).not.toContain('auth:claude:home')
    expect(names).toContain('auth:claude:other')
  },
)

test(
  'each Titan keeps its own helper, turn limit and recheck interval in settings.json',
  async () => {
    const first = await othrys.titan()
    const second = await othrys.titan()
    const before = (await settings({ titan: second })).reviewMinutes
    await first.owner({
      args: [
        'settings',
        'set',
        '--json',
        '{"reviewMinutes":45,"helper":"auto","helperTurnMinutes":15}',
      ],
    })
    expect(await settings({ titan: first })).toMatchObject({
      reviewMinutes: 45,
      helper: 'auto',
      helperTurnMinutes: 15,
    })
    expect(await settings({ titan: second })).toMatchObject({
      reviewMinutes: before,
      helper: 'off',
      helperTurnMinutes: 10,
    })
    expect(savedSettings().titans[first.id]).toMatchObject({
      reviewMinutes: 45,
      helper: 'auto',
      helperTurnMinutes: 15,
    })
    expect((await first.owner({
      args: [
        'titan',
        'show',
      ],
    })).settings).toMatchObject({ reviewMinutes: 45 })
    await until({
      what: 'the page to show the first Titan its own interval',
      check: () => othrys.home().settings.settings.titans[first.id]?.reviewMinutes === 45
        && othrys.home().settings.settings.titans[first.id]?.helperTurnMinutes === 15,
    })
    expect(changeLines()).toContainEqual(expect.objectContaining({
      key: `titans.${first.id}.reviewMinutes`,
      before,
      after: 45,
    }))
  },
)

test(
  'a Titan\'s name and icon and its projects with their merge rule live in settings.json',
  async () => {
    const titan = await othrys.titan()
    await titan.owner({
      args: [
        'titan',
        'set',
        '--name',
        'Renamed',
        '--icon',
        'rhea',
      ],
    })
    expect(savedSettings().titans[titan.id]).toMatchObject({
      name: 'Renamed',
      icon: 'rhea',
    })
    editSettings({
      change: ({ document }) => {
        document.titans[titan.id].name = 'Edited by hand'
      },
    })
    expect((await titan.owner({
      args: [
        'titan',
        'show',
      ],
    })).titan.name).toBe('Edited by hand')
    await until({
      what: 'the Titan list to show the hand-edited name',
      check: () => othrys.home().titans.find(row => row.id === titan.id)?.name === 'Edited by hand',
    })

    const folder = titan.folder({ name: 'app' })
    await titan.owner({
      args: [
        'project',
        'add',
        folder,
      ],
    })
    await titan.owner({
      args: [
        'project',
        'set',
        folder,
        '--merge',
        'titan',
      ],
    })
    expect(savedSettings().projects.app).toEqual({
      repo: folder,
      titans: [titan.id],
      merge: 'titan',
    })
    editSettings({
      change: ({ document }) => {
        document.projects.duplicate = document.projects.app
      },
    })
    const duplicate = await titan.owner({
      args: [
        'settings',
        'show',
      ],
    })
    expect(duplicate.issue).toContain('same folder')

    editSettings({
      change: ({ document }) => {
        delete document.projects.duplicate
        document.projects.app.landing = 'branch'
      },
    })
    expect((await titan.owner({
      args: [
        'project',
        'list',
      ],
    })).projects).toContainEqual(expect.objectContaining({
      path: folder,
      landing: 'branch',
      merge: 'titan',
    }))

    await titan.owner({
      args: [
        'project',
        'remove',
        folder,
      ],
    })
    expect(savedSettings().projects.app).toMatchObject({
      titans: [],
      landing: 'branch',
      merge: 'titan',
    })
    expect((await titan.owner({
      args: [
        'project',
        'list',
      ],
    })).projects).toContainEqual(expect.objectContaining({
      path: folder,
      state: 'detached',
    }))
  },
)

test(
  'dispatch rules and accounts live in settings.json',
  async () => {
    const titan = await othrys.titan()
    const { revision } = await titan.owner({
      args: [
        'rule',
        'show',
      ],
    })
    await titan.owner({
      args: [
        'rule',
        'apply',
        '--json',
        JSON.stringify({
          version: 1,
          expected: { revision },
          patch: {
            rules: {
              docs: {
                when: 'Use for docs work',
                candidates: [{ harness: 'claude' }],
              },
            },
          },
        }),
      ],
    })
    expect(savedSettings().dispatch.rules!.docs).toEqual({
      when: 'Use for docs work',
      candidates: [{ harness: 'claude' }],
    })
    expect(Object.keys(savedSettings().accounts)).toContain('claude:test')
    editSettings({
      change: ({ document }) => {
        delete document.dispatch.rules!.docs
      },
    })
    expect((await titan.owner({
      args: [
        'rule',
        'show',
      ],
    })).document.rules.docs).toBeUndefined()
  },
)

const LEVEL = {
  effort: 'high',
  models: [
    {
      harness: 'claude' as const,
      model: 'claude-opus-5-5',
    },
  ],
}

async function applyLevels({
  titan,
  levels,
}: {
  titan: Titan
  levels: Record<string, unknown>
}) {
  const { revision } = await titan.owner({
    args: [
      'rule',
      'show',
    ],
  })

  return [
    'rule',
    'apply',
    '--json',
    JSON.stringify({
      version: 1,
      expected: { revision },
      patch: { levels },
    }),
  ]
}

test(
  'dispatch levels are saved when valid, even with an effort a model lacks, and refused with the reason when not',
  async () => {
    const titan = await othrys.titan()
    const original = savedSettings().dispatch
    onTestFinished(() => editSettings({
      change: ({ document }) => {
        document.dispatch = original
      },
    }))
    await titan.owner({
      args: await applyLevels({
        titan,
        levels: { premium: LEVEL },
      }),
    })
    const beyondCodex = {
      effort: 'max',
      models: [{ harness: 'codex' }],
    }
    await titan.owner({
      args: await applyLevels({
        titan,
        levels: { hard: beyondCodex },
      }),
    })
    const expected = {
      ...original?.levels,
      premium: {
        ...original?.levels?.premium,
        ...LEVEL,
      },
      hard: {
        ...original?.levels?.hard,
        ...beyondCodex,
      },
    }
    expect(savedSettings().dispatch.levels).toEqual(expected)

    const refusals = [
      {
        levels: { extreme: LEVEL },
        reason: 'level extreme is not one of simple, medium, hard, premium',
      },
      {
        levels: {
          hard: {
            ...LEVEL,
            models: [],
          },
        },
        reason: 'needs at least one model',
      },
      {
        levels: {
          hard: {
            ...LEVEL,
            effort: 'turbo',
            models: [
              {
                harness: 'claude',
                effort: 'high',
              },
            ],
          },
        },
        reason: 'needs an effort for all its models, one of off, minimal, low, medium, high, xhigh, max',
      },
    ]

    for (const {
      levels,
      reason,
    } of refusals) {
      const run = await operation({
        env: process.env,
        args: [
          ...await applyLevels({
            titan,
            levels,
          }),
          '--titan',
          titan.id,
        ],
      })
      const output = parsed(run)
      expect(run.status).not.toBe(0)
      expect(output.code).toBe('VALIDATION_ERROR')
      expect(JSON.stringify(output.errors)).toContain(reason)
    }

    expect(savedSettings().dispatch.levels).toEqual(expected)

    for (const {
      models,
      effort,
      reason,
    } of [
        {
          models: [],
          effort: 'high',
          reason: 'needs at least one model',
        },
        {
          models: LEVEL.models,
          effort: 'turbo',
          reason: 'needs an effort for all its models, one of off, minimal, low, medium, high, xhigh, max',
        },
      ]) {
      editSettings({
        change: ({ document }) => {
          document.dispatch.levels = {
            hard: {
              ...LEVEL,
              effort,
              models,
            },
          }
        },
      })
      const { issue } = await titan.owner({
        args: [
          'settings',
          'show',
        ],
      })
      expect(issue).toContain(reason)
    }

    editSettings({
      change: ({ document }) => {
        document.dispatch.levels = {
          hard: {
            ...LEVEL,
            effort: 'high',
            models: [
              {
                harness: 'claude' as const,
                effort: 'turbo',
              },
            ],
          },
        }
      },
    })
    const { issue: ignored } = await titan.owner({
      args: [
        'settings',
        'show',
      ],
    })
    expect(String(ignored ?? '')).not.toContain('turbo')
  },
)

test(
  'a Titan use list takes registered accounts and providers, and an unknown account is refused',
  async () => {
    const titan = await othrys.titan()
    const original = savedSettings()
    onTestFinished(() => editSettings({
      change: ({ document }) => {
        delete document.titans[titan.id].dispatch
        document.accounts = original.accounts
      },
    }))
    const showIssue = async () => (await titan.owner({
      args: [
        'settings',
        'show',
      ],
    })).issue as string | undefined

    for (const use of [
      ['claude:test'],
      ['codex:test'],
      ['codex'],
      [
        'claude:test',
        'codex',
      ],
    ]) {
      editSettings({
        change: ({ document }) => {
          document.titans[titan.id].dispatch = { use }
        },
      })
      expect(await showIssue()).toBeUndefined()
    }

    for (const [
      use,
      reason,
    ] of [
        [
          ['claude:gone'],
          'is not a registered account',
        ],
        [
          [],
          'leave use out for no limit',
        ],
        [
          [
            'codex',
            'codex',
          ],
          'takes each item once',
        ],
      ] as const) {
      editSettings({
        change: ({ document }) => {
          document.titans[titan.id].dispatch = { use: [...use] }
        },
      })

      expect(await showIssue()).toContain(reason)
    }

    editSettings({
      change: ({ document }) => {
        document.accounts = {}
        document.titans[titan.id].dispatch = { use: ['claude:default'] }
      },
    })
    expect(await showIssue()).toContain('claude:default is not a registered account')
  },
)

test(
  'a polis takes registered accounts and its own folders, and a wrong entry says what to use instead',
  async () => {
    const titan = await othrys.titan()
    onTestFinished(() => editSettings({
      change: ({ document }) => {
        delete document.poleis
      },
    }))
    const personal = titan.folder({ name: 'personal' })
    const app = titan.folder({ name: 'personal/app' })
    const client = titan.folder({ name: 'client' })
    const link = join(
      client,
      'app-link',
    )
    symlinkSync(
      app,
      link,
    )

    const issueWith = async ({ poleis }: { poleis: Record<string, Polis> }) => {
      editSettings({
        change: ({ document }) => {
          document.poleis = poleis
        },
      })

      return (await titan.owner({
        args: [
          'settings',
          'show',
        ],
      })).issue as string | undefined
    }

    const polis = ({
      folders,
      accounts = ['claude:test'],
    }: Partial<Polis>): Polis => ({
      folders: folders ?? [],
      accounts,
    })

    expect(await issueWith({
      poleis: {
        home: polis({
          folders: [
            personal,
            app,
          ],
        }),
        work: polis({ folders: [client] }),
      },
    })).toBeUndefined()

    const unknown = await issueWith({ poleis: { work: polis({ accounts: ['claude:gone'] }) } })
    expect(unknown).toContain('poleis.work.accounts: claude:gone is not a registered account')
    expect(unknown).toContain('claude:test')
    expect(unknown).toContain('codex:test')
    expect(await issueWith({ poleis: { work: polis({ accounts: [] }) } }))
      .toContain('poleis.work.accounts: needs at least one account')

    for (const folder of [
      personal,
      app,
      link,
      join(
        link,
        'not-created',
      ),
    ]) {
      const overlap = await issueWith({
        poleis: {
          home: polis({ folders: [personal] }),
          work: polis({ folders: [folder] }),
        },
      })
      expect(overlap).toContain('a folder belongs to one polis')
      expect(overlap).toContain('home')
      expect(overlap).toContain('work')
    }

    const missing = `~/${titan.id}-not-there`
    expect(await issueWith({
      poleis: {
        home: {
          ...polis({
            folders: [
              '~',
              missing,
            ],
          }),
          color: 'teal',
        },
        work: {
          ...polis({}),
          color: 'plaid',
        },
      },
    })).toBeUndefined()
    const check = await operation({
      env: process.env,
      args: [
        'setup',
        'check',
        '--titan',
        titan.id,
      ],
    })
    const warnings = parsed(check).missing.filter(({ name }: { name: string }) => name.startsWith('polis:'))
      .filter(({ missing: problem }: { missing: string }) => !problem.startsWith('Titan '))
    expect(warnings).toEqual([
      expect.objectContaining({
        name: 'polis:home',
        missing: `folder ${missing} does not exist`,
      }),
      expect.objectContaining({
        name: 'polis:work',
        missing: expect.stringContaining('color plaid is not one the page has; use slate'),
      }),
    ])
    expect(parsed(check).missing).toContainEqual(expect.objectContaining({
      name: 'polis:shared',
      missing: expect.stringContaining(`Titan ${titan.id} is in polis shared, which poleis does not have`),
    }))
  },
)

const useListNotes = ({ titan }: { titan: Titan }) => {
  const outside = `, which is outside titans.${titan.id}.dispatch.use`

  return readFileSync(
    join(
      othrysHome(),
      'titans',
      titan.id,
      'titan.log',
    ),
    'utf8',
  ).trimEnd()
    .split('\n')
    .map(line => JSON.parse(line))
    .filter(fact => fact.event?.type === 'titan.message' && String(fact.event.data.text).endsWith(outside))
}

test(
  'a Titan session on an account outside its use list is not blocked and gets one note in titan.log',
  async () => {
    const titan = await othrys.titan()
    onTestFinished(() => editSettings({
      change: ({ document }) => {
        delete document.titans[titan.id].dispatch
      },
    }))
    editSettings({
      change: ({ document }) => {
        document.titans[titan.id].dispatch = { use: ['codex'] }
      },
    })
    const notes = () => useListNotes({ titan })

    await titan.chat({ text: 'plan outside the list' })
    expect(notes()).toHaveLength(1)
    expect(notes()[0].event.data.text).toMatch(/^Titan runs on /)
    await titan.chat({ text: 'and another message' })
    expect(notes()).toHaveLength(1)

    const page = await titan.page()
    await page.send({
      name: 'titan-agent',
      args: [
        JSON.stringify({
          harness: 'claude',
          model: 'claude-haiku-5-5',
        }),
      ],
    })
    page.close()
    await titan.chat({ text: 'now on another model' })
    expect(notes()).toHaveLength(2)
    expect(notes()[1].event.data.text).toContain('claude-haiku-5-5')
    await titan.chat({ text: 'and once more on it' })
    expect(notes()).toHaveLength(2)
  },
)

test(
  'a Titan session whose provider is in its use list gets no use-list note',
  async () => {
    const titan = await othrys.titan()
    onTestFinished(() => editSettings({
      change: ({ document }) => {
        delete document.titans[titan.id].dispatch
      },
    }))
    editSettings({
      change: ({ document }) => {
        document.titans[titan.id].dispatch = { use: ['claude'] }
      },
    })

    await titan.chat({ text: 'plan inside the list' })
    expect(useListNotes({ titan })).toEqual([])
  },
)

const levelsMarker = () => join(
  othrysHome(),
  'dispatch-levels-v1',
)

test(
  'existing work rules become levels once, keeping the rules and any level already set',
  async () => {
    const original = savedSettings().dispatch
    onTestFinished(() => editSettings({
      change: ({ document }) => {
        document.dispatch = original
      },
    }))
    const claudeLevel = {
      when: 'Set by hand',
      effort: 'low',
      models: [{ harness: 'claude' as const }],
    }
    await othrys.restart({
      whileStopped: () => {
        rmSync(
          levelsMarker(),
          { force: true },
        )
        editSettings({
          change: ({ document }) => {
            document.dispatch.rules = {
              mechanical: {
                when: 'Trivial edits',
                candidates: [
                  {
                    harness: 'codex',
                    model: 'gpt-6-luna',
                    effort: 'low',
                  },
                  {
                    harness: 'claude',
                    model: 'claude-haiku-5-5',
                    effort: 'medium',
                  },
                ],
              },
              build: {
                when: 'Defined builds',
                candidates: [
                  {
                    harness: 'claude',
                    effort: 'high',
                  },
                ],
              },
              investigate: {
                when: 'Trace an unknown failure',
                candidates: [
                  { harness: 'codex' },
                  {
                    harness: 'claude',
                    effort: 'high',
                  },
                ],
              },
              titan: {
                when: 'Titan work',
                candidates: [
                  {
                    harness: 'claude',
                    effort: 'medium',
                  },
                ],
              },
            }
            document.dispatch.levels = { medium: claudeLevel }
          },
        })
      },
    })
    const { dispatch } = savedSettings()
    expect(dispatch.levels).toEqual({
      simple: {
        when: 'Trivial edits',
        effort: 'low',
        models: [
          {
            harness: 'codex',
            model: 'gpt-6-luna',
          },
          {
            harness: 'claude',
            model: 'claude-haiku-5-5',
          },
        ],
      },
      medium: claudeLevel,
      hard: {
        when: 'Trace an unknown failure',
        effort: 'xhigh',
        models: [
          { harness: 'codex' },
          { harness: 'claude' },
        ],
      },
    })
    expect(Object.keys(dispatch.rules!)).toEqual([
      'mechanical',
      'build',
      'investigate',
      'titan',
    ])
    expect(existsSync(levelsMarker())).toBe(true)

    await othrys.restart({
      whileStopped: () => editSettings({
        change: ({ document }) => {
          delete document.dispatch.levels?.simple
        },
      }),
    })
    expect(savedSettings().dispatch.levels).toEqual({
      medium: claudeLevel,
      hard: dispatch.levels?.hard,
    })
  },
)

function focusModeMarker() {
  return join(
    othrysHome(),
    'focus-mode-default-v1',
  )
}

test(
  'existing settings start in Focus mode once and later choices survive restarts',
  async () => {
    const titan = await othrys.titan()
    const original = savedSettings().global
    onTestFinished(() => editSettings({
      change: ({ document }) => {
        document.global.focusMode = original.focusMode
        document.global.theme = original.theme
      },
    }))
    editSettings({
      change: ({ document }) => {
        document.global.focusMode = false
      },
    })
    expect((await settings({ titan })).focusMode).toBe(false)
    await othrys.restart()
    expect((await settings({ titan })).focusMode).toBe(false)
    const journalStart = changeLines().length
    await othrys.restart({
      whileStopped: () => {
        rmSync(
          focusModeMarker(),
          { force: true },
        )
        editSettings({
          change: ({ document }) => {
            document.global.focusMode = false
            document.global.theme = 'purple'
          },
        })
      },
    })
    expect(savedSettings().global.focusMode).toBe(false)
    expect(savedSettings().global.theme).toBe('purple')
    expect(existsSync(focusModeMarker())).toBe(false)
    expect((await titan.owner({
      args: [
        'settings',
        'show',
      ],
    })).issue).toContain('global.theme')
    await othrys.restart({
      whileStopped: () => editSettings({
        change: ({ document }) => {
          document.global.theme = original.theme
        },
      }),
    })
    expect(savedSettings().global.focusMode).toBe(true)
    expect((await settings({ titan })).focusMode).toBe(true)
    await until({
      what: 'shared settings to enable Focus mode',
      check: () => othrys.home().settings.settings.focusMode === true,
    })
    const focusChanges = () => changeLines().slice(journalStart)
      .filter(line => typeof line === 'object'
        && line !== null && 'key' in line && line.key === 'global.focusMode'
        && 'actor' in line && line.actor === 'othrys')
    const migrated = focusChanges()
    expect(migrated).toMatchObject([
      {
        before: false,
        after: true,
      },
    ])
    editSettings({
      change: ({ document }) => {
        document.global.focusMode = false
      },
    })
    expect((await settings({ titan })).focusMode).toBe(false)
    await othrys.restart()
    expect(savedSettings().global.focusMode).toBe(false)
    expect((await settings({ titan })).focusMode).toBe(false)
    await until({
      what: 'shared settings to retain the later Focus mode choice',
      check: () => othrys.home().settings.settings.focusMode === false,
    })
    expect(focusChanges()).toEqual(migrated)
  },
)

test(
  'a home from before settings.json moves into it once at startup and its old files go; a move that cannot check refuses to start and keeps them',
  async () => {
    const titan = await othrys.titan()
    const folder = titan.folder({ name: 'old-app' })
    await appendOldProject({
      titanId: titan.id,
      project: {
        path: folder,
        name: 'old-app',
        detached: false,
        landing: 'branch',
        merge: 'titan',
      },
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'old-card',
        '--title',
        'Old card',
      ],
    })
    await appendOldCardProject({
      titanId: titan.id,
      card: (await titan.task({ key: 'old-card' })).id,
      path: folder,
    })
    await titan.owner({
      args: [
        'view',
        'set',
        '--json',
        JSON.stringify({ workspace: { projectWidths: { [folder]: 411 } } }),
      ],
    })
    const home = othrysHome()
    const old = {
      settings: join(
        home,
        'settings',
        'events.jsonl',
      ),
      dispatch: join(
        home,
        'config',
        'dispatch-changes.jsonl',
      ),
    }

    const current = savedSettings()

    const writeOld = ({ theme }: { theme: string }) => {
      for (const path of Object.values(old)) {
        mkdirSync(
          join(
            path,
            '..',
          ),
          { recursive: true },
        )
      }

      writeFileSync(
        old.settings,
        `${JSON.stringify({
          v: 1,
          id: 'old-settings',
          at: new Date().toISOString(),
          actor: 'web',
          before: {},
          after: {
            theme,
            focusMode: false,
            allowedHosts: ['mac.example.ts.net'],
            helper: 'off',
            reviewMinutes: 25,
          },
        })}\n`,
      )
      writeFileSync(
        old.dispatch,
        `${JSON.stringify({
          v: 1,
          id: 'old-dispatch',
          at: new Date().toISOString(),
          actor: 'web',
          document: {
            ...current.dispatch,
            rules: {
              review: {
                when: 'Use for reviews',
                candidates: [{ harness: 'codex' }],
              },
            },
            accounts: current.accounts,
          },
        })}\n`,
      )
      rmSync(
        settingsPath(),
        { force: true },
      )
    }

    await expect(othrys.restart({ whileStopped: () => writeOld({ theme: 'purple' }) })).rejects.toMatchObject({ code: 'MIGRATION_FAILED' })
    expect(existsSync(old.settings)).toBe(true)
    expect(existsSync(old.dispatch)).toBe(true)
    expect(existsSync(settingsPath())).toBe(false)

    writeFileSync(
      old.settings,
      '{"v":1,"after":',
    )
    await expect(othrys.start()).rejects.toMatchObject({ code: 'MIGRATION_FAILED' })
    expect(readFileSync(
      old.settings,
      'utf8',
    )).toBe('{"v":1,"after":')
    expect(existsSync(settingsPath())).toBe(false)

    writeFileSync(
      old.settings,
      '{"v":1,"after":[]}\n',
    )
    await expect(othrys.start()).rejects.toMatchObject({ code: 'MIGRATION_FAILED' })
    expect(existsSync(old.settings)).toBe(true)
    expect(existsSync(settingsPath())).toBe(false)

    writeOld({ theme: 'dark' })
    writeFileSync(
      settingsPath(),
      '{',
    )
    await expect(othrys.start()).rejects.toMatchObject({ code: 'MIGRATION_FAILED' })
    expect(existsSync(old.settings)).toBe(true)
    expect(existsSync(old.dispatch)).toBe(true)
    rmSync(settingsPath())
    rmSync(
      focusModeMarker(),
      { force: true },
    )
    await othrys.start()
    expect(existsSync(join(
      home,
      'settings',
    ))).toBe(false)
    expect(existsSync(join(
      home,
      'config',
    ))).toBe(false)
    const document = savedSettings()
    expect(document.global).toMatchObject({
      theme: 'dark',
      focusMode: true,
      allowedHosts: ['mac.example.ts.net'],
    })
    expect(document.titans[titan.id]).toMatchObject({
      helper: 'off',
      reviewMinutes: 25,
    })
    expect(document.dispatch.rules!.review).toEqual({
      when: 'Use for reviews',
      candidates: [{ harness: 'codex' }],
    })
    expect(Object.keys(document.accounts)).toContain('claude:test')
    expect(document.projects['old-app']).toEqual({
      repo: folder,
      titans: [titan.id],
      landing: 'branch',
      merge: 'titan',
    })
    expect((await titan.task({ key: 'old-card' })).project).toBe('old-app')
    expect((await titan.owner({
      args: [
        'view',
        'show',
      ],
    })).view.workspace.projectWidths).toMatchObject({ 'old-app': 411 })
    expect((await titan.owner({
      args: [
        'project',
        'list',
      ],
    })).projects).toContainEqual(expect.objectContaining({
      path: folder,
      merge: 'titan',
    }))
  },
)

test(
  'a settings.json on the development upgrade channel moves to canary once at startup',
  async () => {
    const titan = await othrys.titan()
    await othrys.restart({
      whileStopped: () => {
        const document = savedSettings()
        writeFileSync(
          settingsPath(),
          JSON.stringify({
            ...document,
            global: {
              ...document.global,
              upgradeChannel: 'development',
            },
          }),
        )
      },
    })

    expect(savedSettings().global.upgradeChannel).toBe('canary')
    expect((await settings({ titan })).upgradeChannel).toBe('canary')
    expect(changeLines().at(-1)).toMatchObject({
      actor: 'othrys',
      key: 'global.upgradeChannel',
      before: 'development',
      after: 'canary',
    })
    const channelChanges = () => changeLines().filter(line => typeof line === 'object'
      && line !== null && 'key' in line && line.key === 'global.upgradeChannel')
    const changes = channelChanges()
    await othrys.restart()
    expect(channelChanges()).toEqual(changes)
  },
)

test(
  'settings.json and the CLI point to the shipped schema, and refused edits report the failing key',
  async () => {
    const titan = await othrys.titan()
    const receipt = await titan.owner({
      args: [
        'settings',
        'schema',
      ],
    })
    expect(savedSettings().$schema).toBe(receipt.schema)
    expect(readFileSync(
      savedSettings().$schema,
      'utf8',
    )).toBe(schemaText())

    const previousDays = savedSettings().global.logDays
    const refusedPatch = await titan.ownerRefused({
      args: [
        'settings',
        'set',
        '--json',
        '{"logDays":0}',
      ],
    })
    expect(refusedPatch.code).toBe('VALIDATION_ERROR')
    expect(refusedPatch.error).toContain('logDays: takes at least 1')
    expect(savedSettings().global.logDays).toBe(previousDays)

    editSettings({
      change: ({ document }) => {
        Object.assign(
          document.global,
          { logDays: 0 },
        )
      },
    })
    expect((await titan.owner({
      args: [
        'settings',
        'show',
      ],
    })).issue).toContain('global.logDays: takes at least 1')
    const previousTitan = savedSettings().titans[titan.id]
    editSettings({
      change: ({ document }) => {
        document.global.logDays = previousDays
        document.titans[titan.id] = {
          ...previousTitan,
          reviewMinutes: 0.5,
          helper: {
            harness: 'codex',
            model: 'invalid model',
          },
        }
      },
    })
    expect((await titan.owner({
      args: [
        'settings',
        'show',
      ],
    })).issue).toContain(`titans.${titan.id}.helper.model`)

    editSettings({
      change: ({ document }) => {
        document.titans[titan.id].helper = previousTitan?.helper ?? 'auto'
      },
    })
    const repaired = await titan.owner({
      args: [
        'settings',
        'show',
      ],
    })
    expect(repaired.issue).toBeUndefined()
    expect(repaired.settings).toMatchObject({ reviewMinutes: 0.5 })
  },
)

test(
  'an export holds settings.json and the memory files; restore shows what it would replace and changes nothing until --apply, and names another version',
  async () => {
    const titan = await othrys.titan()
    saveMemory({
      file: 'owner.md',
      text: 'Exported owner notes\n',
    })
    const bundle = join(
      titan.folder({ name: 'backup' }),
      'othrys-export.json',
    )
    const exported = await titan.owner({
      args: [
        'export',
        '--out',
        bundle,
      ],
    })
    expect(exported.exported).toBe(bundle)
    const saved = JSON.parse(readFileSync(
      bundle,
      'utf8',
    )) as {
      othrys: string
      settings: { global: { theme: string } }
      memory: Record<string, string>
    }
    expect(saved.memory['owner.md']).toBe('Exported owner notes\n')
    expect(saved.settings).toEqual(savedSettings())
    await titan.ownerRefused({
      args: [
        'export',
        '--out',
        bundle,
      ],
    })
    expect(JSON.parse(readFileSync(
      bundle,
      'utf8',
    ))).toEqual(saved)

    const addedFile = `projects/${titan.id}-restore.md`

    editSettings({
      change: ({ document }) => {
        document.global.theme = saved.settings.global.theme === 'dark' ? 'light' : 'dark'
      },
    })
    saveMemory({
      file: 'owner.md',
      text: 'Changed since the export\n',
    })
    saveMemory({
      file: 'polis-notes.md',
      text: 'Not in the export\n',
    })
    writeFileSync(
      bundle,
      JSON.stringify({
        ...saved,
        othrys: '0.0.1 (aaaaaaa)',
        memory: {
          ...saved.memory,
          [addedFile]: 'New project notes\n',
        },
      }),
    )
    const preview = await titan.owner({
      args: [
        'restore',
        bundle,
      ],
    })
    expect(preview).toMatchObject({
      applied: false,
      settings: ['global.theme'],
      overwritten: ['owner.md'],
      added: [addedFile],
      leftAlone: expect.arrayContaining(['polis-notes.md']),
      version: expect.stringContaining('Ask your Titan to help you sort out the differences'),
    })
    expect(readMemory({ file: 'owner.md' })).toBe('Changed since the export\n')
    expect(savedSettings().global.theme).not.toBe(saved.settings.global.theme)

    await titan.owner({
      args: [
        'restore',
        bundle,
        '--apply',
      ],
    })
    expect(savedSettings().global.theme).toBe(saved.settings.global.theme)
    expect(readMemory({ file: 'owner.md' })).toBe('Exported owner notes\n')
    expect(readMemory({ file: addedFile })).toBe('New project notes\n')
    expect(readMemory({ file: 'polis-notes.md' })).toBe('Not in the export\n')

    writeFileSync(
      bundle,
      JSON.stringify({
        ...saved,
        settings: {
          ...saved.settings,
          global: { logDays: 0 },
        },
      }),
    )
    const invalidSettings = await titan.ownerRefused({
      args: [
        'restore',
        bundle,
        '--apply',
      ],
    })
    expect(invalidSettings.code).toBe('VALIDATION_ERROR')
    expect(invalidSettings.error).toContain('global.logDays')
    expect(savedSettings().global.theme).toBe(saved.settings.global.theme)

    writeFileSync(
      bundle,
      'null',
    )
    expect((await titan.ownerRefused({
      args: [
        'restore',
        bundle,
      ],
    })).code).toBe('VALIDATION_ERROR')
  },
)

test(
  'setup check names a project memory file without a column, tasks whose column settings.json dropped, and a GitHub repository two columns claim',
  async () => {
    const titan = await othrys.titan()
    saveMemory({
      file: 'projects/orphan-notes.md',
      text: 'No column has this name\n',
    })
    editSettings({
      change: ({ document }) => {
        document.projects['first-mirror'] = {
          titans: [titan.id],
          github: ['o/mirrored'],
        }
        document.projects['second-mirror'] = {
          titans: [titan.id],
          github: ['O/Mirrored'],
        }
      },
    })
    editSettings({
      change: ({ document }) => {
        document.projects['missing-column'] = { titans: [titan.id] }
      },
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'unlisted',
        '--title',
        'Work in a column settings.json drops',
        '--project',
        'missing-column',
      ],
    })
    editSettings({
      change: ({ document }) => {
        delete document.projects['missing-column']
      },
    })
    const names = (parsed(await operation({
      env: process.env,
      args: [
        'setup',
        'check',
        '--titan',
        titan.id,
      ],
    })).missing as { name: string }[]).map(item => item.name)
    expect(names).toEqual(expect.arrayContaining([
      'memory:projects/orphan-notes.md',
      'column:missing-column',
      'github:o/mirrored',
    ]))
  },
)

test(
  'a new Titan starts with the defaults of its account, then its provider, and keeps them',
  async () => {
    const agentOf = async ({ titan }: { titan: Titan }) => (await titan.owner({
      args: [
        'titan',
        'show',
      ],
    })).titan.titan.agent
    await othrys.titan()
    const before = savedSettings()
    const login = before.accounts['claude:test']

    if (!login) {
      throw new Error('Missing Claude test account')
    }

    try {
      editSettings({
        change: ({ document }) => {
          document.accounts['claude:second'] = {
            provider: 'claude',
            folder: login.folder,
          }
          document.dispatch.rules!.titan = {
            when: 'Titan',
            candidates: [
              {
                harness: 'claude',
                account: 'claude:second',
                model: 'opus',
                effort: 'low',
                fast: true,
              },
            ],
          }
          document.global.titanDefaults = {}
        },
      })
      const builtIn = await othrys.titan()
      expect(await agentOf({ titan: builtIn })).toEqual({
        harness: 'claude',
        account: 'claude:second',
        fast: true,
      })

      editSettings({
        change: ({ document }) => {
          document.global.titanDefaults = {
            claude: {
              model: 'sonnet',
              effort: 'high',
            },
            accounts: {
              'claude:second': {
                model: 'haiku',
              },
            },
          }
        },
      })
      const configured = {
        harness: 'claude',
        account: 'claude:second',
        model: 'haiku',
        effort: 'high',
        fast: true,
      }
      expect(await agentOf({ titan: await othrys.titan() })).toEqual(configured)
      editSettings({
        change: ({ document }) => {
          delete document.global.titanDefaults.accounts?.['claude:second']
        },
      })
      expect(await agentOf({ titan: await othrys.titan() })).toEqual({
        ...configured,
        model: 'sonnet',
      })
      editSettings({
        change: ({ document }) => {
          document.global.titanDefaults.accounts = {
            'claude:second': {
              model: 'haiku',
            },
          }
        },
      })
      const page = await builtIn.page()
      const created = await page.send({
        name: 'titans',
        args: [
          'create',
          'From the page',
          'titan-defaults',
        ],
      }) as unknown as { creation: { titanId: string } }
      const fromPage = await othrys.titan({
        id: created.creation.titanId,
        create: false,
      })
      expect(await agentOf({ titan: fromPage })).toEqual(configured)
      expect((await fromPage.chat({ text: 'Hello' })).model).toBe('haiku')

      expect(await agentOf({ titan: builtIn })).toEqual({
        harness: 'claude',
        account: 'claude:second',
        fast: true,
      })
    } finally {
      editSettings({
        change: ({ document }) => {
          document.accounts = before.accounts
          document.dispatch = before.dispatch
          document.global.titanDefaults = before.global.titanDefaults
        },
      })
    }
  },
)

test(
  'settings from a newer version survive reads and edits to known settings',
  async () => {
    const titan = await othrys.titan()
    const future = {
      enabled: true,
      nested: { value: 17 },
    }
    const original = savedSettings()
    const theme = original.global.theme === 'light' ? 'dark' : 'light'
    onTestFinished(async () => {
      writeFileSync(
        settingsPath(),
        JSON.stringify(original),
      )
      await titan.owner({
        args: [
          'settings',
          'show',
        ],
      })
    })
    const document = {
      ...structuredClone(original),
      futureSection: future,
    }
    Object.assign(
      document.global,
      { futureGlobal: future },
    )
    Object.assign(
      document.titans[titan.id],
      { futureTitan: future },
    )
    document.projects.future = {
      titans: [],
      ...{ futureProject: future },
    }
    Object.assign(
      document.dispatch!,
      {
        futureDispatch: future,
        workers: {
          ...document.dispatch?.workers,
          futureHarness: future,
        },
      },
    )
    Object.assign(
      document.accounts!['claude:test'],
      { futureAccount: future },
    )
    writeFileSync(
      settingsPath(),
      JSON.stringify(document),
    )

    const shown = await titan.owner({
      args: [
        'settings',
        'show',
      ],
    })
    expect(shown.issue).toBeUndefined()
    await titan.owner({
      args: [
        'settings',
        'set',
        '--json',
        JSON.stringify({ theme }),
      ],
    })
    const saved = JSON.parse(readFileSync(
      settingsPath(),
      'utf8',
    ))
    expect(saved).toMatchObject({
      futureSection: future,
      global: {
        futureGlobal: future,
        theme,
      },
      titans: { [titan.id]: { futureTitan: future } },
      projects: { future: { futureProject: future } },
      dispatch: {
        futureDispatch: future,
        workers: { futureHarness: future },
      },
      accounts: { 'claude:test': { futureAccount: future } },
    })
    await othrys.restart()
    expect((await titan.owner({
      args: [
        'settings',
        'show',
      ],
    })).issue).toBeUndefined()
    expect(JSON.parse(readFileSync(
      settingsPath(),
      'utf8',
    )).futureSection).toEqual(future)
  },
)

test(
  'a settings replacement that changes only an unknown root field survives restart',
  async () => {
    const original = savedSettings()
    const futureSection = { enabled: true }
    onTestFinished(() => {
      writeFileSync(
        settingsPath(),
        JSON.stringify(original),
      )
    })

    const replacement = settingsReplacement({
      value: {
        ...original,
        futureSection,
      },
    })
    expect(replacement.changed).toEqual(['futureSection'])
    const saved = updateSettingsFile({
      meta: {
        actor: 'owner',
        at: new Date().toISOString(),
      },
      update: () => replacement.document,
    })
    expect(saved.changed).toEqual(['futureSection'])

    await othrys.restart()
    expect(savedSettings()).toMatchObject({ futureSection })
  },
)
