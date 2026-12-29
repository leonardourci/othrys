// Runs for: apps/server/chat, apps/server/messages, apps/server/titan, apps/server/preferences, apps/server/settings, apps/web/src/settings, scripts/settings-schema, settings.schema.json
// Holds: `settings.json` as the truth for every setting: hand edits applied and recorded, an invalid edit kept out until fixed, each Titan's own helper and recheck interval, Titan names and projects, dispatch and accounts, the one-time move from older homes, `settings.schema.json` matching the code and refusing an edit at its key, export and restore with its dry run and version line, and `setup check` naming unlinked memory files, columns and GitHub repositories.
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { beforeAll, expect, onTestFinished, test, vi } from 'vitest'
import { logsDir } from '#diagnostics/diagnostics.ts'
import { logDay } from '#diagnostics/log-line.ts'
import { loadTitan } from '#store/store.ts'
import { logFiles } from '#diagnostics/log-files.ts'
import { hideDone } from '#tasks/retention.ts'
import { othrysHome } from '#store/paths.ts'
import { settingsChangesPath, settingsPath, updateSettingsFile } from '#settings/file.ts'
import { schemaText } from '#settings/schema-file.ts'
import type { SettingsText } from '#settings/text.ts'
import { readMemory, saveMemory } from '#memory/files.ts'
import { useFakeClock } from '../setup/clock.ts'
import { operation, parsed, startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'
import { appendOldCardProject, appendOldProject, appendOldView } from '../setup/old-home.ts'
import { editSettings, savedSettings } from '../setup/settings-file.ts'
import { quietNativeWatch } from '../setup/watch.ts'

const DAY_MS = 24 * 60 * 60_000
let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys({ probeTimeout: 2000 })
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

test(
  'the page saves the whole settings text only when nothing in it is wrong, and names every mistake with its line',
  async () => {
    const titan = await othrys.titan()
    const page = await titan.page()
    const send = async ({ args }: { args: string[] }) => await page.send({
      name: 'settings-text',
      args,
    }) as SettingsText & {
      type: string
      code?: string
    }
    const save = ({
      text,
      revision,
    }: Pick<SettingsText, 'text' | 'revision'>) => send({
      args: [
        'save',
        text,
        String(revision),
      ],
    })
    const lineOf = ({
      text,
      part,
    }: {
      text: string
      part: string
    }) => text.split('\n').findIndex(line => line.includes(part)) + 1
    const onDisk = () => readFileSync(
      settingsPath(),
      'utf8',
    )
    const before = onDisk()
    onTestFinished(() => writeFileSync(
      settingsPath(),
      before,
    ))
    editSettings({
      change: ({ document }) => {
        document.global.logDays = 21
        document.global.logMaxMB = 333
        document.titans[titan.id]!.folders = ['~/one']
        document.titans[titan.id]!.accounts = ['claude:test']
      },
    })
    const opened = await send({ args: ['read'] })
    expect(opened).toMatchObject({
      text: onDisk(),
      mistakes: [],
    })
    const {
      text,
      revision,
    } = opened

    const wrong = text.replace(
      '"logDays": 21',
      '"logDays": 0',
    ).replace(
      '"logMaxMB": 333',
      '"logMaxMB": "big"',
    )
    expect((await save({
      text: wrong,
      revision,
    })).mistakes).toEqual(expect.arrayContaining([
      {
        line: lineOf({
          text: wrong,
          part: '"logMaxMB"',
        }),
        problem: 'takes a whole number',
      },
      {
        line: lineOf({
          text: wrong,
          part: '"logDays"',
        }),
        problem: 'takes at least 1',
      },
    ]))

    const unknownAccount = text.replace(
      '"accounts": [\n        "claude:test"',
      '"accounts": [\n        "claude:gone"',
    )
    expect((await save({
      text: unknownAccount,
      revision,
    })).mistakes).toEqual([
      {
        line: lineOf({
          text: unknownAccount,
          part: '"claude:gone"',
        }),
        problem: expect.stringContaining('claude:gone is not a registered account'),
      },
    ])

    for (const broken of [
      '"logDays": 21 "gone":',
      '"logDays": many,',
      '"logDays": \'21\',',
      '"logDays" 21,',
    ]) {
      const unreadable = text.replace(
        /"logDays": 21,?/,
        broken,
      )
      expect((await save({
        text: unreadable,
        revision,
      })).mistakes).toEqual([
        {
          line: lineOf({
            text: unreadable,
            part: broken,
          }),
          problem: expect.any(String),
        },
      ])
    }

    const withoutComma = text.replace(
      '"logDays": 21,',
      '"logDays": 21',
    )
    expect((await save({
      text: withoutComma,
      revision,
    })).mistakes.map(({ line }) => line)).toEqual([
      lineOf({
        text: withoutComma,
        part: '"logDays"',
      }),
    ])
    expect(onDisk()).toBe(text)

    const saved = await save({
      text: text.replace(
        '"logDays": 21',
        '"logDays": 22',
      ),
      revision,
    })
    expect(saved).toMatchObject({
      text: onDisk(),
      mistakes: [],
    })
    expect(await settings({ titan })).toMatchObject({ logDays: 22 })
    expect(changeLines()).toContainEqual(expect.objectContaining({
      actor: 'owner',
      key: 'global.logDays',
      before: 21,
      after: 22,
    }))
    expect(await save({
      text,
      revision,
    })).toMatchObject({
      type: 'error',
      code: 'REVISION_CONFLICT',
    })
    expect(await settings({ titan })).toMatchObject({ logDays: 22 })

    writeFileSync(
      settingsPath(),
      withoutComma,
    )
    const unreadable = await send({ args: ['read'] })
    expect(unreadable.text).toBe(withoutComma)
    expect(unreadable.mistakes).toHaveLength(1)
    expect((await save({
      text,
      revision: unreadable.revision,
    })).mistakes).toEqual([])
    expect(await settings({ titan })).toMatchObject({ logDays: 21 })
  },
)

test(
  'a settings.json that still holds a setting Othrys no longer has keeps loading, and the next save drops it',
  async () => {
    const titan = await othrys.titan()
    editSettings({
      change: ({ document }) => {
        Object.assign(
          document.global,
          {
            lastMessageOnCards: false,
            theme: 'dark',
          },
        )
      },
    })
    await until({
      what: 'the edit to reach the page',
      check: () => othrys.home().settings.settings.theme === 'dark',
    })
    await titan.owner({
      args: [
        'titan',
        'set',
        '--name',
        'Saved again',
      ],
    })
    expect(savedSettings().global).toMatchObject({ theme: 'dark' })
    expect(savedSettings().global).not.toHaveProperty('lastMessageOnCards')
  },
)

test(
  'a start that cannot read settings.json says where it is wrong, starts no agent and goes on by itself once the file is right',
  async () => {
    const stopped = await othrys.titan()
    await stopped.owner({ args: ['pause'] })
    const titan = await othrys.titan()
    const idle = await titan.startTask({ key: 'idle-meanwhile' })
    const folder = titan.folder({ name: 'cut-by-restart' })
    const turn = othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Keep this turn open'),
      hold: true,
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--key',
        'cut',
        '--title',
        'Cut by the restart',
        '--brief',
        'Keep this turn open',
        '--folder',
        folder,
      ],
    })
    const worker = await titan.agent({ cwd: folder })
    await until({
      what: 'the held turn to start',
      check: () => worker.received.length > 0,
    })
    const right = readFileSync(
      settingsPath(),
      'utf8',
    )
    onTestFinished(() => {
      turn.release()
      writeFileSync(
        settingsPath(),
        right,
      )
    })
    const recorded = changeLines().length
    const started = othrys.claude.sessions.length
    // macOS can lose the report of a changed file, so Othrys has to see the corrected one by itself.
    onTestFinished(() => othrys.restart())
    quietNativeWatch({ root: dirname(settingsPath()) })
    await othrys.restart({
      restored: titan,
      whileStopped: () => writeFileSync(
        settingsPath(),
        right.replace(
          ',\n',
          '\n',
        ),
      ),
    })

    const notice = await until({
      what: 'Titan’s chat to name the broken line',
      check: () => loadTitan({ titanId: titan.id }).state.titanMessages
        ?.find(message => /\(line \d+ column \d+\)/.test(message.text)),
    })
    expect(notice.text).toContain(settingsPath())
    expect(notice.text).toContain('settings-changes.jsonl')
    const stoppedNotice = await until({
      what: 'the stopped Titan’s chat to name the broken line',
      check: () => loadTitan({ titanId: stopped.id }).state.titanMessages
        ?.find(message => /\(line \d+ column \d+\)/.test(message.text)),
    })
    expect(stoppedNotice.text).toContain(settingsPath())
    expect(stoppedNotice.text).toContain('settings-changes.jsonl')

    for (const client of [
      titan,
      stopped,
    ]) {
      expect(await client.ownerRefused({ args: ['resume'] })).toMatchObject({
        code: 'CONFLICT',
        error: expect.stringContaining(settingsPath()),
      })
    }

    expect((await titan.ownerRefused({
      args: [
        'send',
        '--text',
        'Are you there',
      ],
    })).code).toBe('CONFLICT')
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'The page stays usable',
        '--key',
        'usable',
      ],
    })
    expect((await titan.ownerRefused({
      args: [
        'task',
        'start',
        'usable',
      ],
    })).code).toBe('PAUSED')
    await titan.owner({
      args: [
        'task',
        'send',
        'idle-meanwhile',
        '--harness',
        'claude',
        '--text',
        'Sent while the file is wrong',
      ],
    })
    expect(othrys.claude.sessions).toHaveLength(started)

    writeFileSync(
      settingsPath(),
      right,
    )
    const heard = ({ text }: { text: string }) => othrys.claude.sessions
      .filter(session => session.env.OTHRYS_TITAN === titan.id)
      .some(session => session.received.some(received => received.includes(text)))
    await until({
      what: 'the cut worker to go on',
      check: () => heard({ text: 'continue the work that was stopped' }),
    })
    await until({
      what: 'the worker to hear on its own account what was sent meanwhile',
      check: () => othrys.claude.sessions.some(session => session.cwd === idle.folder
        && session.env.CLAUDE_CONFIG_DIR === idle.worker.env.CLAUDE_CONFIG_DIR
        && session.received.some(text => text.includes('Sent while the file is wrong'))),
    })
    await until({
      what: 'Titan to hear that work goes on',
      check: () => heard({ text: 'Work resumed. Restarted workers: ' }),
    })
    expect(await stopped.owner({
      args: [
        'pause',
        '--check',
      ],
    })).toMatchObject({ mayRun: false })
    expect(changeLines()).toHaveLength(recorded)
  },
)

test(
  'a start that cannot read settings.json hides no finished task and deletes no log for its age',
  async () => {
    const titan = await othrys.titan()
    editSettings({
      change: ({ document }) => {
        document.global.doneAfterHours = 'off'
        document.global.logDays = 365
      },
    })
    const saved = statSync(settingsPath()).mtimeMs
    const oldDay = logDay({ at: new Date(saved - 30 * DAY_MS).toISOString() })
    useFakeClock({
      now: '2026-01-05T10:00:00Z',
      dateOnly: true,
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Finished long ago',
        '--key',
        'finished',
      ],
    })
    await titan.owner({
      args: [
        'outcome',
        'finished',
        'done',
      ],
    })
    vi.useRealTimers()
    const right = readFileSync(
      settingsPath(),
      'utf8',
    )
    onTestFinished(() => writeFileSync(
      settingsPath(),
      right,
    ))
    await othrys.restart({
      restored: titan,
      whileStopped: () => {
        writeFileSync(
          join(
            logsDir(),
            `${oldDay}.jsonl`,
          ),
          '{}\n',
        )
        writeFileSync(
          settingsPath(),
          right.replace(
            ',\n',
            '\n',
          ),
        )
      },
    })

    expect(await hideDone({ titanId: titan.id })).toBe(0)
    expect((await titan.task({ key: 'finished' })).hidden).toBeFalsy()
    expect(logFiles().map(file => file.day)).toContain(oldDay)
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
    vi.stubEnv(
      'PATH',
      `${bin}:${process.env.PATH}`,
    )
    onTestFinished(() => {
      vi.unstubAllEnvs()
    })
    const page = await titan.page()
    onTestFinished(() => page.close())
    const answer = await page.send({
      name: 'setup',
      args: ['check'],
    })

    const signedOut = [expect.objectContaining({ name: 'auth:claude:test' })]

    expect(answer).toMatchObject({
      type: 'receipt',
      missing: reported ? expect.arrayContaining(signedOut) : expect.not.arrayContaining(signedOut),
    })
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
    vi.stubEnv(
      'PATH',
      `${bin}:${process.env.PATH}`,
    )
    vi.stubEnv(
      'CLAUDE_CONFIG_DIR',
      undefined,
    )
    onTestFinished(() => {
      vi.unstubAllEnvs()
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
  'dispatch levels live in settings.json: saved when valid, even with an effort a model lacks, gone when a hand edit takes one out, and refused with the reason when not',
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

    editSettings({
      change: ({ document }) => {
        delete document.dispatch.levels!.hard
      },
    })
    expect((await titan.owner({
      args: [
        'rule',
        'show',
      ],
    })).document.levels.hard).toBeUndefined()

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
  'an older file that names accounts on the models of a level or the helper still loads, and the next change saves each model once without them',
  async () => {
    const titan = await othrys.titan()
    const saved = savedSettings()
    onTestFinished(() => editSettings({
      change: ({ document }) => {
        document.accounts = saved.accounts
        document.dispatch = saved.dispatch
        document.global = saved.global
      },
    }))
    const opus = {
      harness: 'claude' as const,
      model: 'claude-opus-5-5',
    }
    const sol = {
      harness: 'codex' as const,
      model: 'gpt-6.1-sol',
    }
    const luna = {
      harness: 'codex' as const,
      model: 'gpt-6-luna',
    }
    const echo = {
      harness: 'agent' as const,
      account: 'agent:echo',
      model: 'tiny',
    }
    const removed = 'claude:removed'
    editSettings({
      change: ({ document }) => {
        document.global.agents = {
          echo: {
            label: 'Echo',
            command: ['echo'],
            models: ['tiny'],
          },
        }
        document.accounts[removed] = {
          provider: 'claude',
          folder: '~/.claude-removed',
        }
        document.dispatch.levels = {
          hard: {
            effort: 'high',
            models: [
              {
                ...opus,
                account: removed,
              },
              {
                ...opus,
                account: 'claude:test',
              },
              {
                ...sol,
                account: 'codex:test',
              },
              echo,
            ],
          },
        }
        document.dispatch.helper = {
          effort: 'low',
          models: [
            {
              ...luna,
              account: 'codex:test',
            },
          ],
        }
      },
    })
    const issue = async () => (await titan.owner({
      args: [
        'settings',
        'show',
      ],
    })).issue
    expect(await issue()).toBeUndefined()

    editSettings({
      change: ({ document }) => {
        delete document.accounts[removed]
      },
    })
    await titan.owner({
      args: [
        'settings',
        'set',
        '--json',
        '{"reviewMinutes":45}',
      ],
    })
    expect(savedSettings().dispatch.levels?.hard?.models).toEqual([
      opus,
      sol,
      echo,
    ])
    expect(savedSettings().dispatch.helper).toEqual({
      effort: 'low',
      models: [luna],
    })

    await titan.owner({
      args: await applyLevels({
        titan,
        levels: {
          hard: {
            models: [
              sol,
              luna,
            ],
          },
        },
      }),
    })
    expect(savedSettings().dispatch.levels?.hard?.models).toEqual([
      sol,
      luna,
    ])
    expect(await issue()).toBeUndefined()
  },
)

test(
  'a Titan takes registered accounts, and a wrong entry says what to use instead',
  async () => {
    const titan = await othrys.titan()

    const issueWith = async ({
      folders = [],
      accounts,
    }: {
      folders?: string[]
      accounts: string[]
    }) => {
      editSettings({
        change: ({ document }) => {
          Object.assign(
            document.titans[titan.id]!,
            {
              folders,
              accounts,
            },
          )
        },
      })

      return (await titan.owner({
        args: [
          'settings',
          'show',
        ],
      })).issue as string | undefined
    }

    const unknown = await issueWith({ accounts: ['claude:gone'] })
    expect(unknown).toContain(`titans.${titan.id}.accounts[0]: claude:gone is not a registered account`)
    expect(unknown).toContain('claude:test')
    expect(unknown).toContain('codex:test')
    expect(await issueWith({
      folders: ['relative'],
      accounts: ['claude:test'],
    })).toContain(`titans.${titan.id}.folders[0]`)

    const missing = `~/${titan.id}-not-there`
    expect(await issueWith({
      folders: [
        '~',
        missing,
      ],
      accounts: [],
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
    expect(parsed(check).missing.filter(({ name }: { name: string }) => name === `titan:${titan.id}`)).toEqual([
      expect.objectContaining({ missing: `folder ${missing} does not exist` }),
      expect.objectContaining({ missing: 'it has no account, so it starts nothing' }),
    ])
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
        JSON.stringify({ workspace: { foldedProjects: { [folder]: true } } }),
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
    })).view.workspace.foldedProjects).toEqual(['old-app'])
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
  'an export holds settings.json and the memory files; restore shows what it would replace, also a setting this version does not know, changes nothing until --apply, and names another version',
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
    const futureSection = { enabled: true }
    onTestFinished(() => {
      const document = savedSettings()
      writeFileSync(
        settingsPath(),
        JSON.stringify({
          ...document,
          futureSection: undefined,
        }),
      )
    })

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
      file: 'other-notes.md',
      text: 'Not in the export\n',
    })
    writeFileSync(
      bundle,
      JSON.stringify({
        ...saved,
        othrys: '0.0.1 (aaaaaaa)',
        settings: {
          ...saved.settings,
          futureSection,
        },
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
      settings: expect.arrayContaining([
        'global.theme',
        'futureSection',
      ]),
      overwritten: ['owner.md'],
      added: [addedFile],
      leftAlone: expect.arrayContaining(['other-notes.md']),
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
    await othrys.restart()
    expect(savedSettings()).toMatchObject({
      global: { theme: saved.settings.global.theme },
      futureSection,
    })
    expect(readMemory({ file: 'owner.md' })).toBe('Exported owner notes\n')
    expect(readMemory({ file: addedFile })).toBe('New project notes\n')
    expect(readMemory({ file: 'other-notes.md' })).toBe('Not in the export\n')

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
  'a hand edit during a save is kept, and the save is refused',
  async () => {
    const original = savedSettings()
    onTestFinished(() => {
      writeFileSync(
        settingsPath(),
        JSON.stringify(original),
      )
    })
    const byHand = original.global.theme === 'dark' ? 'light' : 'dark'
    expect(() => updateSettingsFile({
      meta: {
        actor: 'owner',
        at: new Date().toISOString(),
      },
      update: ({ document }) => {
        editSettings({
          change: ({ document: file }) => {
            file.global.theme = byHand
          },
        })

        return {
          ...document,
          global: {
            ...document.global,
            fontSize: 19,
          },
        }
      },
    })).toThrow(expect.objectContaining({ code: 'REVISION_CONFLICT' }))
    expect(savedSettings().global).toEqual({
      ...original.global,
      theme: byHand,
    })
  },
)

test(
  'a saved view from before project rows, still holding column widths, loads and saves without them',
  async () => {
    const titan = await othrys.titan()
    await titan.owner({
      args: [
        'view',
        'set',
        '--json',
        JSON.stringify({ workspace: { foldedProjects: { ideas: true } } }),
      ],
    })
    await appendOldView({
      titanId: titan.id,
      widths: { ideas: 411 },
    })
    await othrys.restart()
    const shown = async () => (await titan.owner({
      args: [
        'view',
        'show',
      ],
    })).view.workspace
    expect(await shown()).toEqual({
      collapsed: false,
      chatCollapsed: false,
      foldedProjects: ['ideas'],
      projectOrder: [],
    })
    await titan.owner({
      args: [
        'view',
        'set',
        '--json',
        JSON.stringify({ workspace: { foldedProjects: { ideas: false } } }),
      ],
    })
    expect((await shown()).foldedProjects).toEqual([])
    const { view } = await titan.owner({
      args: [
        'view',
        'show',
      ],
    })

    for (const key of [
      'panelPlacement',
      'panelWidth',
      'cardHeight',
      'cardHeights',
      'closedCardHeights',
      'cardColors',
    ]) {
      expect(view).not.toHaveProperty(key)
    }
  },
)
