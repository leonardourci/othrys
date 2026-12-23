import { join } from 'node:path'
import { beforeAll, expect, onTestFinished, test } from 'vitest'
import { loadTitan } from '#core/store.ts'
import { editSettings, savedSettings } from './setup/settings-file.ts'
import { startOthrys, until, type Othrys, type Titan } from './setup/othrys.ts'
import { workerLine } from './setup/worker-log.ts'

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

// A worker's blocked line is a routine update the helper takes, answered here by the given harness.
const routineUpdate = async ({
  titan,
  harness,
}: {
  titan: Titan
  harness: 'claude' | 'codex'
}) => {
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

test(
  'a helper with models in order runs the first that can start, skipping one whose login folder is missing',
  async () => {
    const titan = await othrys.titan()
    const missing = join(
      process.env.TMPDIR!,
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
    onTestFinished(() => editSettings({
      change: ({ document }) => {
        delete document.accounts['claude:gone']
      },
    }))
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
  'a helper models list is refused for an unregistered account or an effort no agent knows',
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
    expect(savedSettings().titans[titan.id]?.helper).toBe('off')
  },
)
