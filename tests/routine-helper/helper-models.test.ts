// Runs for: apps/server/agents, apps/server/poleis, apps/server/routine-helper, apps/server/settings
// Holds: a server that reads the helper setting as Othrys does: `off` hands routine updates to the automatic helper, and a helper's models list runs its first model that can start, skipping one whose login folder is missing.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, expect, onTestFinished, test } from 'vitest'
import { loadTitan } from '#store/store.ts'
import { editSettings, savedSettings } from '../setup/settings-file.ts'
import { operation, parsed, startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'
import { workerLine } from '../setup/worker-log.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys({ keepHelperOff: false })
})

const helperSessions = ({
  titan,
  harness,
}: {
  titan: Titan
  harness: 'claude' | 'codex'
}) => othrys[harness].sessions.filter(session => session.env.OTHRYS_TITAN === titan.id
  && session.env.OTHRYS_ACTOR?.startsWith('helper:'))

const routineUpdate = async ({
  titan,
  harness,
}: {
  titan: Titan
  harness: 'claude' | 'codex'
}) => {
  const session = await titan.chat({ text: 'Keep the checks green.' })
  await until({
    what: 'Titan to finish its first turn',
    check: () => session.answered >= session.received.length
      && loadTitan({ titanId: titan.id }).state.cards.$titan?.activity !== 'working',
  })
  await titan.startTask({ key: 'flaky' })
  const { id: task } = await titan.task({ key: 'flaky' })
  othrys[harness].plan({
    titan: titan.id,
    match: ({ text }) => text.includes('Granted tasks:'),
    reply: JSON.stringify({
      outcomes: [
        {
          task,
          audience: 'routine',
          silent: true,
          summary: 'Reran the flaky check.',
        },
      ],
    }),
  })
  await workerLine({
    titan,
    key: 'flaky',
    line: 'blocked: A check is flaky',
  })
  await until({
    what: 'the helper to record its outcome',
    check: () => loadTitan({ titanId: titan.id }).state.helper?.outcomes
      .some(outcome => outcome.task === task),
  })
}

test(
  'a Titan whose helper setting is off still hands its routine updates to the automatic helper',
  async () => {
    const titan = await othrys.titan()
    expect(savedSettings().titans[titan.id]?.helper).toBe('off')

    await routineUpdate({
      titan,
      harness: 'claude',
    })

    expect(helperSessions({
      titan,
      harness: 'claude',
    })).not.toEqual([])
  },
)

test.each([
  { harness: 'pi' },
  { harness: 'agent' },
] as const)(
  'a $harness helper whose tools and answer cannot be restricted sends the report to Titan',
  async ({ harness }) => {
    const titan = await othrys.titan()
    const session = await titan.chat({ text: 'Watch this worker' })
    await until({
      what: 'the first Titan turn to finish',
      check: () => session.answered >= session.received.length,
    })
    const saved = savedSettings()
    onTestFinished(() => editSettings({
      change: ({ document }) => Object.assign(
        document,
        saved,
      ),
    }))
    editSettings({
      change: ({ document }) => {
        document.global.agents = {
          echo: {
            label: 'Echo',
            command: [
              process.execPath,
              '-e',
              '',
            ],
            models: ['default'],
          },
        }
        document.accounts['pi:helper'] = {
          provider: 'pi',
          folder: process.env.PI_CODING_AGENT_DIR!,
        }
        document.dispatch.helper = {
          effort: 'low',
          models: [
            {
              harness,
              model: 'default',
              account: harness === 'agent' ? 'agent:echo' : 'pi:helper',
            },
          ],
        }
      },
    })
    await titan.startTask({ key: 'unrestricted-helper' })
    const text = `The ${harness} helper must leave this for Titan`
    await workerLine({
      titan,
      key: 'unrestricted-helper',
      line: `blocked: ${text}`,
    })
    await until({
      what: 'Titan to receive the routine report',
      check: () => session.received.some(input => input.includes(text)),
    })
    expect(Object.values(loadTitan({ titanId: titan.id }).state.helper?.runs ?? {})).toEqual([])
    expect(othrys.pi.sessions.filter(item => item.env.OTHRYS_ACTOR?.startsWith('helper:'))).toEqual([])
  },
)

test(
  'a helper with models in order runs the first that can start, skipping one whose login folder is missing',
  async () => {
    const titan = await othrys.titan()
    const root = mkdtempSync(join(
      tmpdir(),
      'helper-missing-',
    ))
    const missing = join(
      root,
      'no-such-helper-login',
    )
    editSettings({
      change: ({ document }) => {
        document.accounts['claude:gone'] = {
          provider: 'claude',
          folder: missing,
        }
      },
    })
    onTestFinished(() => {
      editSettings({
        change: ({ document }) => {
          delete document.accounts['claude:gone']
        },
      })
      rmSync(
        root,
        {
          recursive: true,
          force: true,
        },
      )
    })
    await titan.owner({
      args: [
        'settings',
        'set',
        '--json',
        JSON.stringify({
          helper: {
            effort: 'low',
            models: [
              {
                harness: 'claude',
                model: 'claude-haiku-5-5',
                account: 'claude:gone',
              },
              {
                harness: 'codex',
                model: 'gpt-6-luna',
                account: 'codex:test',
              },
              {
                harness: 'claude',
                model: 'claude-haiku-5-5',
                account: 'claude:test',
              },
            ],
          },
        }),
      ],
    })

    await routineUpdate({
      titan,
      harness: 'codex',
    })

    expect(helperSessions({
      titan,
      harness: 'codex',
    }).map(session => session.env.CODEX_HOME)).toContain(savedSettings().accounts['codex:test']!.folder)
    expect(helperSessions({
      titan,
      harness: 'claude',
    })).toEqual([])
  },
)

test(
  'a helper models list is refused for an unregistered account, an unknown effort or no models',
  async () => {
    const titan = await othrys.titan()
    const set = ({ helper }: { helper: unknown }) => titan.ownerRefused({
      args: [
        'settings',
        'set',
        '--json',
        JSON.stringify({ helper }),
      ],
    })

    expect(await set({
      helper: {
        effort: 'low',
        models: [
          {
            harness: 'codex',
            account: 'codex:nobody',
          },
        ],
      },
    })).toMatchObject({ error: expect.stringContaining('account codex:nobody is not registered for codex') })
    expect(await set({
      helper: {
        effort: 'turbo',
        models: [{ harness: 'claude' }],
      },
    })).toMatchObject({ error: expect.stringContaining('helper needs an effort for all its models, one of ') })
    expect(await set({
      helper: {
        effort: 'low',
        models: [],
      },
    })).toMatchObject({ error: expect.stringContaining('helper.models: takes at least 1 item') })
    expect(savedSettings().titans[titan.id]?.helper).toBe('off')
  },
)

test(
  'a helper model with no named account runs only on an account of its Titan\'s polis, never on another registered login',
  async () => {
    const titan = await othrys.titan()
    const listed = mkdtempSync(join(
      tmpdir(),
      'helper-listed-',
    ))
    const work = mkdtempSync(join(
      tmpdir(),
      'helper-work-',
    ))
    editSettings({
      change: ({ document }) => {
        document.accounts['claude:work'] = {
          provider: 'claude',
          folder: work,
        }
        document.accounts['claude:listed'] = {
          provider: 'claude',
          folder: listed,
        }
        document.poleis = {
          shared: {
            folders: [],
            accounts: [
              'claude:listed',
              'codex:test',
            ],
          },
        }
      },
    })
    onTestFinished(() => {
      editSettings({
        change: ({ document }) => {
          delete document.poleis
          delete document.accounts['claude:work']
          delete document.accounts['claude:listed']
        },
      })

      for (const folder of [
        listed,
        work,
      ]) {
        rmSync(
          folder,
          {
            recursive: true,
            force: true,
          },
        )
      }
    })
    await titan.owner({
      args: [
        'settings',
        'set',
        '--json',
        JSON.stringify({
          helper: {
            effort: 'low',
            models: [
              {
                harness: 'claude',
                model: 'claude-haiku-5-5',
              },
            ],
          },
        }),
      ],
    })

    await routineUpdate({
      titan,
      harness: 'claude',
    })

    const folders = helperSessions({
      titan,
      harness: 'claude',
    }).map(session => session.env.CLAUDE_CONFIG_DIR)
    expect(folders).toContain(listed)
    expect(folders).not.toContain(work)
  },
)

test(
  'automatic global helper overrides a Titan\'s chosen helper',
  async () => {
    const titan = await othrys.titan()
    await titan.owner({
      args: [
        'settings',
        'set',
        '--json',
        JSON.stringify({
          helper: {
            effort: 'low',
            models: [
              {
                harness: 'codex',
                account: 'codex:test',
              },
            ],
          },
        }),
      ],
    })
    onTestFinished(() => editSettings({
      change: ({ document }) => {
        delete document.dispatch.helper
      },
    }))
    editSettings({
      change: ({ document }) => {
        document.dispatch.helper = 'auto'
      },
    })

    await routineUpdate({
      titan,
      harness: 'claude',
    })
    expect(helperSessions({
      titan,
      harness: 'claude',
    })).not.toEqual([])
    expect(helperSessions({
      titan,
      harness: 'codex',
    })).toEqual([])
  },
)

test(
  'one helper for every Titan in dispatch.helper runs before a Titan\'s own helper setting, and a bad one is refused',
  async () => {
    const titan = await othrys.titan()
    await titan.owner({
      args: [
        'settings',
        'set',
        '--json',
        JSON.stringify({ helper: 'auto' }),
      ],
    })
    onTestFinished(() => editSettings({
      change: ({ document }) => {
        delete document.dispatch.helper
      },
    }))
    editSettings({
      change: ({ document }) => {
        document.dispatch.helper = {
          effort: 'low',
          models: [
            {
              harness: 'codex',
              model: 'gpt-6-luna',
              account: 'codex:test',
            },
          ],
        }
      },
    })

    await routineUpdate({
      titan,
      harness: 'codex',
    })
    expect(helperSessions({
      titan,
      harness: 'codex',
    })).not.toEqual([])
    expect(helperSessions({
      titan,
      harness: 'claude',
    })).toEqual([])

    const { revision } = await titan.owner({
      args: [
        'rule',
        'show',
      ],
    })
    const run = await operation({
      env: process.env,
      args: [
        'rule',
        'apply',
        '--json',
        JSON.stringify({
          version: 1,
          expected: { revision },
          patch: {
            helper: {
              effort: 'turbo',
              models: [{ harness: 'codex' }],
            },
          },
        }),
        '--titan',
        titan.id,
      ],
    })
    expect(run.status).not.toBe(0)
    expect(JSON.stringify(parsed(run).errors)).toContain('needs an effort for all its models')

    for (const helper of [
      {
        effort: 'low',
        models: [],
      },
      {
        effort: 'low',
        models: [
          {
            harness: 'codex',
            account: 'codex:nobody',
          },
        ],
      },
    ]) {
      const result = await operation({
        env: process.env,
        args: [
          'rule',
          'apply',
          '--json',
          JSON.stringify({
            version: 1,
            expected: { revision },
            patch: { helper },
          }),
          '--titan',
          titan.id,
        ],
      })
      expect(result.status).not.toBe(0)
      expect(JSON.stringify(parsed(result).errors)).toContain(helper.models.length ? 'not a registered account' : 'needs at least one model')
    }
  },
)

test(
  'titan show names the helper that runs while dispatch.helper is set, and setting a Titan\'s own helper says it does not run',
  async () => {
    const titan = await othrys.titan()
    const helper = {
      effort: 'low',
      models: [
        {
          harness: 'codex' as const,
          model: 'gpt-6-luna',
        },
      ],
    }
    onTestFinished(() => editSettings({
      change: ({ document }) => {
        delete document.dispatch.helper
      },
    }))
    editSettings({
      change: ({ document }) => {
        document.dispatch.helper = helper
      },
    })
    const shownHelper = async () => (await titan.owner({
      args: [
        'titan',
        'show',
      ],
    })).settings.helper
    expect(await shownHelper()).toEqual(helper)

    const set = await titan.owner({
      args: [
        'titan',
        'set',
        '--helper',
        'claude',
      ],
    })
    expect(set.notices).toContainEqual(expect.objectContaining({ reason: expect.stringContaining('dispatch.helper') }))
    expect(await shownHelper()).toEqual(helper)
  },
)

test(
  'the global helper takes its account from the Titan\'s polis, like any other start',
  async () => {
    const titan = await othrys.titan()
    const login = mkdtempSync(join(
      tmpdir(),
      'helper-polis-',
    ))
    const saved = savedSettings()
    onTestFinished(() => {
      editSettings({
        change: ({ document }) => {
          document.poleis = saved.poleis
          document.accounts = saved.accounts
          delete document.dispatch.helper
          delete document.titans[titan.id]!.polis
        },
      })
      rmSync(
        login,
        {
          recursive: true,
          force: true,
        },
      )
    })
    editSettings({
      change: ({ document }) => {
        document.accounts['claude:polis'] = {
          provider: 'claude',
          folder: login,
        }
        document.poleis = {
          ...document.poleis,
          helper: {
            folders: [titan.folder({ name: 'helper-polis' })],
            accounts: [
              'claude:polis',
              'codex:test',
            ],
          },
        }
        document.titans[titan.id]!.polis = 'helper'
        document.dispatch.helper = {
          effort: 'low',
          models: [
            {
              harness: 'claude',
              model: 'claude-haiku-5-5',
            },
          ],
        }
      },
    })

    await routineUpdate({
      titan,
      harness: 'claude',
    })

    expect(helperSessions({
      titan,
      harness: 'claude',
    }).map(session => session.env.CLAUDE_CONFIG_DIR)).toEqual([login])
  },
)

test(
  'a new effort for a helper that is a list of models keeps the list, and a flag that would replace the list is refused',
  async () => {
    const titan = await othrys.titan()
    const models = [
      {
        harness: 'claude' as const,
        model: 'claude-haiku-5-5',
        account: 'claude:test',
      },
      {
        harness: 'codex' as const,
        model: 'gpt-6.1-sol',
      },
    ]
    const helperNow = () => savedSettings().titans[titan.id]?.helper
    editSettings({
      change: ({ document }) => {
        document.titans[titan.id]!.helper = {
          effort: 'low',
          models,
        }
      },
    })
    await titan.owner({
      args: [
        'titan',
        'set',
        '--helper-effort',
        'high',
      ],
    })
    const changed = {
      effort: 'high',
      models,
    }
    expect(helperNow()).toEqual(changed)

    expect((await titan.ownerRefused({
      args: [
        'titan',
        'set',
        '--helper-account',
        'claude:test',
      ],
    })).error).toContain('--helper-account would replace it')
    expect(helperNow()).toEqual(changed)
  },
)
