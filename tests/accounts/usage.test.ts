// Runs for: apps/server/accounts, apps/server/routine-helper, apps/web/src/accounts
// Holds: `usage` as the page and a worker read it: each account with what is left, its plan windows and a signed-out login; opening it again reads no account until `--refresh`; the spend ledger counts each finished turn once across a restart, rebuilds itself from the transcripts, and counts a Claude message repeated across a restart once at its largest; `usage --period week` lists what each Titan spent, split by account; the routine helper's lines total by account and model with cost only where reported, and show as a Routine helper project under their Titan.
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, expect, onTestFinished, test, vi } from 'vitest'
import { transcriptPath } from '#agents/claude.ts'
import { periodStart } from '#accounts/spent.ts'
import { queueSpend } from '#accounts/usage.service.ts'
import { loadTitan } from '#store/store.ts'
import { agentCli, startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'
import { useFakeClock } from '../setup/clock.ts'
import { openHomePage } from '../setup/home-page.ts'
import { loginClis } from '../setup/login-clis.ts'
import { removeScratch } from '../setup/scratch.ts'
import { editSettings, savedSettings } from '../setup/settings-file.ts'
import { workerLine } from '../setup/worker-log.ts'

let othrys: Othrys

test(
  'spend periods start at local midnight, with weeks starting on Sunday',
  () => {
    const now = new Date(
      2026,
      0,
      3,
      15,
      30,
    )

    expect(periodStart({
      period: 'today',
      now,
    })).toEqual(new Date(
      2026,
      0,
      3,
    ))
    expect(periodStart({
      period: 'week',
      now,
    })).toEqual(new Date(
      2025,
      11,
      28,
    ))
    expect(periodStart({
      period: 'month',
      now,
    })).toEqual(new Date(
      2026,
      0,
      1,
    ))
    expect(periodStart({
      period: 'week',
      now: new Date(
        2026,
        0,
        4,
        15,
      ),
    })).toEqual(new Date(
      2026,
      0,
      4,
    ))
  },
)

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
    loginClis()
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
  'a new reading reaches every open page with its state, and asking for the last ones reads no account',
  async () => {
    const titan = await othrys.titan()
    const percent = ({ left }: { left: string }) => mark({
      harness: 'claude',
      name: 'percent',
      text: left,
    })
    percent({ left: '40' })
    const page = await titan.page()
    onTestFinished(() => page.close())
    const other = await openHomePage({ port: othrys.port() })
    onTestFinished(() => other.close())
    const pages = [
      () => othrys.home(),
      () => other.read().home,
    ]
    const left = () => pages.map(home => home().accounts.list.find(account => account.name === 'claude:test')?.left)
    const send = ({ args }: { args: string[] }) => page.send({
      name: 'usage',
      args,
    })

    await send({ args: ['--refresh'] })
    await until({
      what: 'both pages to show the first reading',
      check: () => left().every(shown => shown === 40),
    })

    percent({ left: '20' })
    const before = reads({ harness: 'claude' })
    const kept = await send({ args: ['--kept'] }) as unknown as {
      accounts: {
        name: string
        left?: number
      }[]
    }
    expect(kept.accounts.find(account => account.name === 'claude:test')?.left).toBe(40)
    expect(reads({ harness: 'claude' })).toBe(before)

    await send({ args: ['--refresh'] })
    await until({
      what: 'both pages to show the new reading',
      check: () => left().every(shown => shown === 20),
    })
    expect(reads({ harness: 'claude' })).toBe(before + 1)
  },
)

test(
  'a stale reading without an auth status does not make an account usable',
  async () => {
    const titan = await othrys.titan()
    mark({
      harness: 'claude',
      name: 'stale',
    })
    mark({
      harness: 'claude',
      name: 'percent',
      text: '40',
    })
    const page = await titan.page()
    onTestFinished(() => page.close())

    const answer = await page.send({
      name: 'usage',
      args: ['--refresh'],
    }) as unknown as {
      accounts: {
        name: string
        state: string
      }[]
    }
    expect(answer.accounts.find(account => account.name === 'claude:test')).toMatchObject({ state: 'unknown' })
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

const ledger = () => {
  const dir = join(
    process.env.OTHRYS_HOME!,
    'usage',
  )

  return existsSync(dir) ? readdirSync(dir).filter(name => /^spend-.*\.jsonl$/.test(name))
    .flatMap(name => readFileSync(
      join(
        dir,
        name,
      ),
      'utf8',
    ).trim()
      .split('\n')
      .filter(Boolean)
      .map(line => JSON.parse(line) as {
        titan: string
        task?: string
        harness: string
        account?: string
        helper?: boolean
        model: string
        cost?: number
        tokens: Record<'input' | 'output' | 'cacheRead' | 'cacheWrite', number>
        transcript: string
      })) : []
}

const spent = ({ task }: { task: string }) => ledger().filter(line => line.task === task)
  .reduce(
    (
      total,
      line,
    ) => ({
      input: total.input + line.tokens.input,
      output: total.output + line.tokens.output,
      cacheRead: total.cacheRead + line.tokens.cacheRead,
      cacheWrite: total.cacheWrite + line.tokens.cacheWrite,
    }),
    {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
    },
  )

test(
  'each finished turn is counted once in the spend ledger, across a restart and a rebuild from the transcripts',
  async () => {
    const titan = await othrys.titan()
    await titan.startTask({
      key: 'ledger-pi',
      harness: 'pi',
    })
    const task = (await titan.task({ key: 'ledger-pi' })).id as string

    const send = ({ turn }: { turn: number }) => titan.owner({
      args: [
        'send',
        '--task',
        'ledger-pi',
        '--text',
        `Turn ${turn}`,
      ],
    })

    await until({
      what: 'the first turn in the ledger',
      check: () => spent({ task }).input === 10,
    })
    expect(ledger().find(line => line.task === task)).toMatchObject({
      titan: titan.id,
      harness: 'pi',
      tokens: {
        input: 10,
        output: 5,
      },
    })

    await send({ turn: 2 })
    await until({
      what: 'the second turn in the ledger',
      check: () => spent({ task }).input === 20,
    })

    await othrys.restart()
    await send({ turn: 3 })
    await until({
      what: 'the third turn in the ledger',
      check: () => spent({ task }).input >= 30,
    })
    expect(spent({ task })).toMatchObject({
      input: 30,
      output: 15,
    })

    await othrys.restart({
      whileStopped: () => removeScratch({
        path: join(
          process.env.OTHRYS_HOME!,
          'usage',
        ),
      }),
    })
    await until({
      what: 'the ledger rebuilt from the transcript',
      check: () => spent({ task }).input >= 30,
    })
    expect(spent({ task })).toMatchObject({
      input: 30,
      output: 15,
    })
  },
)

const assistant = ({
  id,
  usage,
}: {
  id: string
  usage: Record<string, number>
}) => JSON.stringify({
  type: 'assistant',
  timestamp: '2026-12-23T10:00:00.000Z',
  message: {
    id,
    model: 'claude-test',
    role: 'assistant',
    content: [],
    usage,
  },
})

test(
  'a Claude message whose usage repeats across a restart is counted once at its largest',
  async () => {
    const titan = await othrys.titan()
    const { worker } = await titan.startTask({ key: 'ledger-claude' })
    const task = (await titan.task({ key: 'ledger-claude' })).id as string
    const transcript = transcriptPath({
      cwd: worker.cwd,
      session: worker.id,
      folder: worker.env.CLAUDE_CONFIG_DIR,
    })
    appendFileSync(
      transcript,
      `${assistant({
        id: 'msg_a',
        usage: {
          input_tokens: 3,
          output_tokens: 1,
          cache_read_input_tokens: 100,
          cache_creation_input_tokens: 20,
        },
      })}\n`,
    )
    await othrys.restart()
    await until({
      what: 'the first block in the ledger',
      check: () => spent({ task }).output === 1,
    })

    appendFileSync(
      transcript,
      `${[
        assistant({
          id: 'msg_a',
          usage: {
            input_tokens: 3,
            output_tokens: 7,
            cache_read_input_tokens: 100,
            cache_creation_input_tokens: 20,
          },
        }),
        assistant({
          id: 'msg_b',
          usage: {
            input_tokens: 2,
            output_tokens: 4,
            cache_read_input_tokens: 50,
            cache_creation_input_tokens: 0,
          },
        }),
      ].join('\n')}\n`,
    )
    await othrys.restart()
    await until({
      what: 'the rest of the message in the ledger',
      check: () => spent({ task }).output >= 11,
    })
    expect(spent({ task })).toEqual({
      input: 5,
      output: 11,
      cacheRead: 150,
      cacheWrite: 20,
    })
  },
)

test(
  'a Titan moved to another account counts its earlier usage once, under the account that ran it',
  async () => {
    const titan = await othrys.titan()
    const other = mkdtempSync(join(
      tmpdir(),
      'ledger-other-',
    ))
    onTestFinished(() => rmSync(
      other,
      {
        recursive: true,
        force: true,
      },
    ))
    await titan.owner({
      args: [
        'account',
        'set',
        'claude:other',
        '--provider',
        'claude',
        '--folder',
        other,
      ],
    })
    onTestFinished(async () => {
      await titan.owner({
        args: [
          'account',
          'remove',
          'claude:other',
        ],
      })
    })
    const first = await titan.chat({ text: 'before the move' })
    appendFileSync(
      transcriptPath({
        cwd: first.cwd,
        session: first.id,
        folder: first.env.CLAUDE_CONFIG_DIR,
      }),
      `${assistant({
        id: 'msg_before',
        usage: {
          input_tokens: 1,
          output_tokens: 1,
        },
      })}\n`,
    )
    await othrys.restart()

    const byAccount = () => ledger().filter(line => line.titan === titan.id && !line.task)
      .reduce<Record<string, number>>(
        (
          sums,
          line,
        ) => ({
          ...sums,
          [String(line.account)]: (sums[String(line.account)] ?? 0) + line.tokens.output,
        }),
        {},
      )
    const before = await until({
      what: 'the usage before the move in the ledger',
      check: () => Object.keys(byAccount())[0],
    })

    const page = await titan.page()
    onTestFinished(() => page.close())
    expect((await page.send({
      name: 'titan-agent',
      args: [
        JSON.stringify({
          harness: 'claude',
          account: 'claude:other',
        }),
      ],
    })).type).toBe('receipt')
    const moved = await titan.chat({ text: 'after the move' })
    expect(moved.env.CLAUDE_CONFIG_DIR).toBe(other)
    appendFileSync(
      transcriptPath({
        cwd: moved.cwd,
        session: moved.id,
        folder: other,
      }),
      `${assistant({
        id: 'msg_after',
        usage: {
          input_tokens: 1,
          output_tokens: 4,
        },
      })}\n`,
    )
    await othrys.restart()

    await until({
      what: 'the usage after the move in the ledger',
      check: () => byAccount()['claude:other'],
    })
    expect(byAccount()).toEqual({
      [before]: 1,
      'claude:other': 4,
    })
  },
)

test(
  'the usage window lists what each Titan spent this week, split by project and account',
  async () => {
    const titan = await othrys.titan()
    await titan.owner({
      args: [
        'project',
        'add',
        titan.folder({ name: 'spent-shop' }),
      ],
    })

    for (const [
      key,
      project,
    ] of [
        [
          'spent-in-shop',
          'spent-shop',
        ],
        ['spent-alone'],
      ]) {
      const folder = titan.folder({ name: key! })
      await titan.owner({
        args: [
          'task',
          'create',
          '--no-start',
          '--key',
          key!,
          '--title',
          key!,
          '--folder',
          folder,
          ...project ? [
            '--project',
            project,
          ] : [],
        ],
      })
      await titan.owner({
        args: [
          'task',
          'start',
          key!,
          '--harness',
          'pi',
          '--folder',
          folder,
        ],
      })
      const task = (await titan.task({ key: key! })).id as string
      await until({
        what: 'the turn in the ledger',
        check: () => spent({ task }).input === 10,
      })
    }

    const page = await titan.page()
    onTestFinished(() => page.close())
    const answer = await page.send({
      name: 'usage',
      args: [
        '--period',
        'week',
      ],
    })

    expect(answer).toMatchObject({
      spent: {
        titans: expect.arrayContaining([
          expect.objectContaining({
            name: titan.id,
            tokens: 30,
            within: expect.objectContaining({
              projects: expect.arrayContaining([
                expect.objectContaining({
                  name: 'spent-shop',
                  tokens: 15,
                }),
                expect.objectContaining({
                  name: '',
                  tokens: 15,
                }),
              ]),
              accounts: [
                expect.objectContaining({
                  name: 'pi:default',
                  tokens: 30,
                }),
              ],
            }),
          }),
        ]),
      },
    })
  },
)

test(
  'the routine helper counts as its own line per account and model, with cost only where reported, and cached re-reads are named apart',
  async () => {
    useFakeClock({
      now: '2026-12-23T12:00:00Z',
      dateOnly: true,
    })
    const titan = await othrys.titan()
    const { accounts } = savedSettings()
    onTestFinished(() => editSettings({
      change: ({ document }) => {
        document.accounts = accounts
      },
    }))
    editSettings({
      change: ({ document }) => {
        document.accounts['claude:fixture'] = {
          provider: 'claude',
          folder: titan.folder({ name: 'fixture-login' }),
          label: 'Work login',
        }
      },
    })
    const line = ({
      model,
      input,
      cost,
      cacheRead = 0,
      account = 'claude:fixture',
      helper = true,
    }: {
      model: string
      input: number
      cost?: number
      cacheRead?: number
      account?: string
      helper?: boolean
    }) => JSON.stringify({
      at: '2026-12-23T12:00:00.000Z',
      titan: 'ledger-fixture',
      session: `fixture-${model}`,
      harness: 'claude',
      account,
      model,
      tokens: {
        input,
        output: 0,
        cacheRead,
        cacheWrite: 0,
      },
      transcript: `/fixture/${model}.jsonl`,
      ...helper ? { helper: true } : {},
      ...cost === undefined ? {} : { cost },
    })
    const dir = join(
      process.env.OTHRYS_HOME!,
      'usage',
    )
    mkdirSync(
      dir,
      { recursive: true },
    )
    appendFileSync(
      join(
        dir,
        'spend-2026-12.jsonl',
      ),
      `${[
        line({
          model: 'haiku',
          input: 300,
          cost: 0.5,
        }),
        line({
          model: 'sonnet',
          input: 100,
        }),
        line({
          model: 'opus',
          input: 1000,
          helper: false,
        }),
        line({
          model: 'cached',
          account: 'claude:cached-fixture',
          input: 110,
          cacheRead: 1000,
          helper: false,
        }),
      ].join('\n')}\n`,
    )
    const page = await titan.page()
    onTestFinished(() => page.close())

    const answer = await page.send({
      name: 'usage',
      args: [
        '--period',
        'today',
      ],
    }) as unknown as {
      spent: {
        titans: {
          name: string
          within: {
            projects: {
              name: string
              tokens: number
            }[]
          }
        }[]
        accounts: { name: string }[]
        helper: {
          accounts: {
            name: string
            cost?: number
            models: {
              name: string
              tokens: number
            }[]
          }[]
        }
      }
    }

    expect(answer.spent.helper.accounts.find(account => account.name === 'claude:fixture')).toEqual({
      name: 'claude:fixture',
      label: 'Work login',
      tokens: 400,
      cost: 0.5,
      models: [
        {
          name: expect.stringMatching(/^Claude Haiku /),
          tokens: 300,
        },
        {
          name: expect.stringMatching(/^Claude Sonnet /),
          tokens: 100,
        },
      ],
    })
    expect(answer.spent.titans.find(item => item.name === 'ledger-fixture')?.within.projects).toContainEqual(expect.objectContaining({
      name: '$helper',
      tokens: 400,
    }))
    expect(answer.spent.accounts.find(account => account.name === 'claude:fixture')).toMatchObject({ label: 'Work login' })
    expect(answer.spent.accounts.find(account => account.name === 'claude:cached-fixture')).toMatchObject({
      tokens: 1110,
      cached: 1000,
    })
  },
)

test(
  'a finished routine helper turn adds its usage to the ledger as a helper line',
  async () => {
    const titan = await othrys.titan()
    await titan.owner({
      args: [
        'titan',
        'set',
        '--helper',
        'auto',
      ],
    })
    await titan.chat({ text: 'Keep the checks green.' })
    await titan.startTask({ key: 'helper-spend' })
    const task = (await titan.task({ key: 'helper-spend' })).id as string
    const plan = othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Granted tasks:'),
      reply: JSON.stringify({
        outcomes: [
          {
            task,
            audience: 'routine',
            silent: true,
            summary: 'Counted the helper.',
          },
        ],
      }),
      hold: true,
    })
    onTestFinished(() => plan.release())
    await workerLine({
      titan,
      key: 'helper-spend',
      line: 'blocked: A check is flaky',
    })
    const session = await until({
      what: 'the helper session to start',
      check: () => othrys.claude.sessions.find(session => session.env.OTHRYS_TITAN === titan.id
        && session.env.OTHRYS_ACTOR?.startsWith('helper:') && session.received.length > 0),
    })
    appendFileSync(
      transcriptPath({
        cwd: session.cwd,
        session: session.id,
        folder: session.env.CLAUDE_CONFIG_DIR,
      }),
      `${assistant({
        id: 'msg_helper',
        usage: {
          input_tokens: 6,
          output_tokens: 2,
        },
      })}\n`,
    )
    plan.release()

    const counted = await until({
      what: 'the helper turn in the ledger',
      check: () => ledger().find(line => line.titan === titan.id && line.helper),
    })
    expect(counted).toMatchObject({
      account: 'claude:test',
      model: 'claude-test',
      tokens: {
        input: 6,
        output: 2,
      },
    })
  },
)

test(
  'a usage line written just after a turn ends reaches the ledger without another turn or a restart',
  async () => {
    const titan = await othrys.titan()
    const { worker } = await titan.startTask({ key: 'late-write' })
    const task = (await titan.task({ key: 'late-write' })).id as string
    const transcript = transcriptPath({
      cwd: worker.cwd,
      session: worker.id,
      folder: worker.env.CLAUDE_CONFIG_DIR,
    })
    await until({
      what: 'the first turn to end',
      check: () => {
        const session = Object.values(loadTitan({ titanId: titan.id }).state.sessions ?? {})
          .find(candidate => candidate.taskId === task)

        return session && (session.sessionActivity ?? session.activity) !== 'working'
      },
    })
    // The ledger takes jobs in order, so a line from a job queued now shows the turn-end read is done.
    const marker = join(
      mkdtempSync(join(
        tmpdir(),
        'ledger-marker-',
      )),
      'marker.jsonl',
    )
    writeFileSync(
      marker,
      `${assistant({
        id: 'msg_marker',
        usage: {
          input_tokens: 1,
          output_tokens: 1,
        },
      })}\n`,
    )
    queueSpend({
      jobs: [
        {
          titan: 'ledger-marker',
          session: marker,
          provider: 'claude-code',
          transcriptPath: marker,
        },
      ],
    })
    await until({
      what: 'the ledger to finish what was queued before',
      check: () => ledger().some(line => line.titan === 'ledger-marker'),
    })
    const late = assistant({
      id: 'msg_late',
      usage: {
        input_tokens: 1,
        output_tokens: 4,
      },
    })

    appendFileSync(
      transcript,
      late.slice(
        0,
        20,
      ),
    )
    appendFileSync(
      transcript,
      `${late.slice(20)}\n`,
    )

    await until({
      what: 'the late usage line in the ledger',
      check: () => spent({ task }).output === 4,
    })
  },
)

test(
  'a Claude worker\'s sub-agent usage is counted once under its task, across restarts',
  async () => {
    const titan = await othrys.titan()
    const { worker } = await titan.startTask({ key: 'subagents' })
    const task = (await titan.task({ key: 'subagents' })).id as string
    const subagents = join(
      transcriptPath({
        cwd: worker.cwd,
        session: worker.id,
        folder: worker.env.CLAUDE_CONFIG_DIR,
      }).replace(
        /\.jsonl$/,
        '',
      ),
      'subagents',
    )
    mkdirSync(
      subagents,
      { recursive: true },
    )
    writeFileSync(
      join(
        subagents,
        'agent-a1.jsonl',
      ),
      `${assistant({
        id: 'msg_subagent',
        usage: {
          input_tokens: 2,
          output_tokens: 3,
        },
      })}\n`,
    )

    await othrys.restart()
    await until({
      what: 'the sub-agent usage in the ledger',
      check: () => spent({ task }).output === 3,
    })

    await othrys.restart()
    const marker = join(
      mkdtempSync(join(
        tmpdir(),
        'ledger-marker-',
      )),
      'marker.jsonl',
    )
    writeFileSync(
      marker,
      `${assistant({
        id: 'msg_marker',
        usage: {
          input_tokens: 1,
          output_tokens: 1,
        },
      })}\n`,
    )
    queueSpend({
      jobs: [
        {
          titan: 'ledger-marker',
          session: marker,
          provider: 'claude-code',
          transcriptPath: marker,
        },
      ],
    })
    await until({
      what: 'the ledger to finish the startup catch-up',
      check: () => ledger().some(line => line.transcript === marker),
    })
    expect(spent({ task })).toMatchObject({
      input: 2,
      output: 3,
    })
  },
)

test(
  'a helper turn reports its cost only once when it has a sub-agent',
  async () => {
    const dir = mkdtempSync(join(
      tmpdir(),
      'helper-subagent-',
    ))
    onTestFinished(() => rmSync(
      dir,
      {
        recursive: true,
        force: true,
      },
    ))
    const transcript = join(
      dir,
      'session.jsonl',
    )
    const subagents = join(
      dir,
      'session',
      'subagents',
    )
    mkdirSync(
      subagents,
      { recursive: true },
    )
    const subagent = join(
      subagents,
      'agent-a.jsonl',
    )
    writeFileSync(
      transcript,
      `${assistant({
        id: 'main',
        usage: {
          input_tokens: 1,
          output_tokens: 1,
        },
      })}\n`,
    )
    writeFileSync(
      subagent,
      `${assistant({
        id: 'child',
        usage: {
          input_tokens: 2,
          output_tokens: 3,
        },
      })}\n`,
    )
    queueSpend({
      jobs: [
        {
          titan: 'helper-subagent',
          session: transcript,
          provider: 'claude-code',
          transcriptPath: transcript,
          helper: true,
          cost: 0.5,
        },
      ],
    })
    await until({
      what: 'the helper sub-agent in the ledger',
      check: () => ledger().some(line => line.transcript === subagent),
    })
    const lines = ledger().filter(line => line.titan === 'helper-subagent')
    expect(lines.find(line => line.transcript === transcript)).toMatchObject({ cost: 0.5 })
    expect(lines.find(line => line.transcript === subagent)).not.toHaveProperty('cost')
  },
)

test(
  'a helper turn\'s cost is counted once when the next turn writes to the same transcript',
  async () => {
    const dir = mkdtempSync(join(
      tmpdir(),
      'helper-next-turn-',
    ))
    onTestFinished(() => rmSync(
      dir,
      {
        recursive: true,
        force: true,
      },
    ))
    const transcript = join(
      dir,
      'session.jsonl',
    )
    const reply = ({ id }: { id: string }) => `${assistant({
      id,
      usage: {
        input_tokens: 1,
        output_tokens: 1,
      },
    })}\n`
    const lines = () => ledger().filter(line => line.transcript === transcript)
    writeFileSync(
      transcript,
      reply({ id: 'first-turn' }),
    )
    queueSpend({
      jobs: [
        {
          titan: 'helper-next-turn',
          session: transcript,
          provider: 'claude-code',
          transcriptPath: transcript,
          turnEnd: true,
          helper: true,
          cost: 0.5,
        },
      ],
    })
    await until({
      what: 'the first turn in the ledger',
      check: () => lines().length === 1,
    })
    appendFileSync(
      transcript,
      reply({ id: 'second-turn' }),
    )
    await until({
      what: 'the second turn\'s first reply in the ledger',
      check: () => lines().length === 2,
    })
    expect(lines().map(line => line.cost)).toEqual([
      0.5,
      undefined,
    ])
  },
)

const accountState = async ({
  titan,
  name,
}: {
  titan: Titan
  name: string
}) => ((await titan.owner({
  args: [
    'usage',
    '--refresh',
  ],
})).accounts as {
  name: string
  state: string
}[]).find(account => account.name === name)?.state

test(
  'an account the quota tool cannot read is signed out only when its own CLI says so, not when the CLI fails',
  async () => {
    const titan = await othrys.titan()
    loginClis()
    mark({
      harness: 'claude',
      name: 'unreadable',
    })

    expect(await accountState({
      titan,
      name: 'claude:test',
    })).toBe('unreadable')

    mark({
      harness: 'claude',
      name: 'signed-out',
    })
    expect(await accountState({
      titan,
      name: 'claude:test',
    })).toBe('signed-out')

    mark({
      harness: 'codex',
      name: 'unreadable',
    })
    mark({
      harness: 'codex',
      name: 'cli-broken',
    })
    expect(await accountState({
      titan,
      name: 'codex:test',
    })).toBe('unreadable')
  },
)

test(
  'an account whose read fails keeps its last numbers with the time they were read, also after a restart',
  async () => {
    const titan = await othrys.titan()
    const claude = async ({ args }: { args: string[] }) => ((await titan.owner({
      args: [
        'usage',
        ...args,
      ],
    })).accounts as {
      name: string
      state: string
      left?: number
      windows: { used: number }[]
      readAt: string
    }[]).find(account => account.name === 'claude:test')!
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
    const read = await claude({ args: ['--refresh'] })
    expect(read).toMatchObject({
      state: 'usable',
      left: 40,
    })
    const last = {
      ...read,
      state: 'unreadable',
    }

    mark({
      harness: 'claude',
      name: 'unreadable',
    })
    loginClis()
    expect(await claude({ args: ['--refresh'] })).toEqual(last)

    await othrys.restart()
    await claude({ args: ['--refresh'] })
    await expect.poll(() => othrys.home().accounts.list.find(account => account.name === 'claude:test')).toMatchObject(last)

    mark({
      harness: 'claude',
      name: 'signed-out',
    })
    const signedOut = await claude({ args: ['--refresh'] })
    expect(signedOut.state).toBe('signed-out')
    expect(signedOut).not.toHaveProperty('left')
  },
)

test(
  'Claude is read without --profile-only so a Keychain login counts, while Codex stays held to its folder',
  async () => {
    const titan = await othrys.titan()
    await accountState({
      titan,
      name: 'claude:test',
    })
    const lastRead = ({ harness }: { harness: 'claude' | 'codex' }) => readFileSync(
      join(
        login({ harness }),
        'quota-reads',
      ),
      'utf8',
    ).trim()
      .split('\n')
      .at(-1)

    expect(lastRead({ harness: 'claude' })).not.toContain('--profile-only')
    expect(lastRead({ harness: 'codex' })).toContain('--profile-only')
  },
)

test(
  'a login file that changes is read again on the next ask, without waiting for its backoff',
  async () => {
    const titan = await othrys.titan()
    const page = await titan.page()
    onTestFinished(() => page.close())
    const usage = () => page.send({
      name: 'usage',
      args: [],
    })
    await usage()
    const before = reads({ harness: 'codex' })
    await usage()
    expect(reads({ harness: 'codex' })).toBe(before)

    mark({
      harness: 'codex',
      name: 'auth.json',
      text: '{}',
    })
    await until({
      what: 'the changed login to be read again',
      check: async () => {
        await usage()

        return reads({ harness: 'codex' }) > before
      },
    })
  },
)

test(
  'a Pi account is ready or needs sign-in by pi auth check for its models\' providers, and an empty folder runs nothing',
  async () => {
    const titan = await othrys.titan()
    loginClis()
    const folder = mkdtempSync(join(
      tmpdir(),
      'pi-login-',
    ))
    await titan.owner({
      args: [
        'account',
        'set',
        'pi:test',
        '--provider',
        'pi',
        '--folder',
        folder,
      ],
    })
    const shown = await titan.owner({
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
          expected: { revision: shown.revision },
          patch: {
            rules: {
              'pi-anthropic': {
                when: 'Anthropic work for the Pi account',
                candidates: [
                  {
                    harness: 'pi',
                    account: 'pi:test',
                    model: 'anthropic/claude-test',
                  },
                ],
              },
              'pi-openai': {
                when: 'OpenAI work for the Pi account',
                candidates: [
                  {
                    harness: 'pi',
                    account: 'pi:test',
                    model: 'openai/codex-test',
                  },
                ],
              },
            },
          },
        }),
      ],
    })
    onTestFinished(async () => {
      const current = await titan.owner({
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
            expected: { revision: current.revision },
            patch: {
              rules: {
                'pi-anthropic': null,
                'pi-openai': null,
              },
            },
          }),
        ],
      })
      await titan.owner({
        args: [
          'account',
          'remove',
          'pi:test',
        ],
      })
      rmSync(
        folder,
        {
          recursive: true,
          force: true,
        },
      )
    })
    const piState = () => accountState({
      titan,
      name: 'pi:test',
    })
    const runs = join(
      folder,
      'pi-runs',
    )

    expect(await piState()).toBe('signed-out')
    expect(existsSync(runs)).toBe(false)

    writeFileSync(
      join(
        folder,
        'auth.json',
      ),
      '{}',
    )
    writeFileSync(
      join(
        folder,
        'ready',
      ),
      '',
    )
    expect(await piState()).toBe('usable')
    expect(readFileSync(
      runs,
      'utf8',
    )).toContain('auth check --provider anthropic')
    expect(readFileSync(
      runs,
      'utf8',
    )).toContain('auth check --provider openai')

    rmSync(join(
      folder,
      'ready',
    ))
    expect(await piState()).toBe('signed-out')
  },
)

test(
  'the sign-in command names the login folder only when it is not the default login',
  async () => {
    const titan = await othrys.titan()
    vi.stubEnv(
      'CODEX_HOME',
      '',
    )
    onTestFinished(() => {
      vi.unstubAllEnvs()
    })
    const signIn = async ({ folder }: { folder: string }) => (await titan.owner({
      args: [
        'account',
        'sign-in',
        '--provider',
        'codex',
        '--folder',
        folder,
      ],
    })).command

    expect(await signIn({ folder: '~/.codex' })).toBe('codex login')
    expect(await signIn({ folder: '~/.codex-work' })).toBe('CODEX_HOME=~/.codex-work codex login')
  },
)

test(
  'a Pi account no level uses is ready when any provider in its own model list is, and needs sign-in when none is',
  async () => {
    const titan = await othrys.titan()
    loginClis()
    const folder = mkdtempSync(join(
      tmpdir(),
      'pi-listed-',
    ))
    writeFileSync(
      join(
        folder,
        'auth.json',
      ),
      '{}',
    )
    const catalog = join(
      process.env.OTHRYS_HOME!,
      'harness-models.json',
    )
    const before = existsSync(catalog) ? readFileSync(
      catalog,
      'utf8',
    ) : undefined
    writeFileSync(
      catalog,
      JSON.stringify({
        ...before ? JSON.parse(before) as object : {},
        [`pi:${folder}`]: [
          {
            value: 'anthropic/claude-test',
            label: 'Claude test',
          },
          {
            value: 'openai/codex-test',
            label: 'Codex test',
          },
        ],
      }),
    )
    await titan.owner({
      args: [
        'account',
        'set',
        'pi:listed',
        '--provider',
        'pi',
        '--folder',
        folder,
      ],
    })
    onTestFinished(async () => {
      await titan.owner({
        args: [
          'account',
          'remove',
          'pi:listed',
        ],
      })

      if (before === undefined) {
        rmSync(
          catalog,
          { force: true },
        )
      } else {
        writeFileSync(
          catalog,
          before,
        )
      }

      rmSync(
        folder,
        {
          recursive: true,
          force: true,
        },
      )
    })
    const piState = () => accountState({
      titan,
      name: 'pi:listed',
    })

    expect(await piState()).toBe('signed-out')

    writeFileSync(
      join(
        folder,
        'ready-openai',
      ),
      '',
    )
    expect(await piState()).toBe('usable')
    expect(readFileSync(
      join(
        folder,
        'pi-runs',
      ),
      'utf8',
    )).toContain('auth check --provider anthropic')
  },
)

test(
  'a rate-limited account shows its last numbers and when Othrys asks again, and nothing reads it before then, across Refresh, a worker start and a restart',
  async () => {
    const clock = useFakeClock({
      now: '2026-12-23T19:50:00Z',
      dateOnly: true,
    })
    const titan = await othrys.titan()
    const claude = async () => ((await titan.owner({
      args: [
        'usage',
        '--refresh',
      ],
    })).accounts as {
      name: string
      state: string
      left?: number
      nextReadAt?: string
    }[]).find(account => account.name === 'claude:test')
    mark({
      harness: 'claude',
      name: 'percent',
      text: '40',
    })
    expect(await claude()).toMatchObject({
      state: 'usable',
      left: 40,
    })

    const retryAfter = '2026-12-23T19:55:51.920Z'
    mark({
      harness: 'claude',
      name: 'rate-limited',
      text: retryAfter,
    })
    const waiting = {
      state: 'usable',
      left: 40,
      nextReadAt: retryAfter,
    }
    expect(await claude()).toMatchObject(waiting)
    const limited = reads({ harness: 'claude' })

    expect(await claude()).toMatchObject(waiting)
    const started = await titan.owner({
      args: [
        'task',
        'create',
        '--level',
        'medium',
        '--key',
        'while-limited',
        '--title',
        'While limited',
        '--folder',
        titan.folder({ name: 'while-limited' }),
      ],
    })
    expect(started).toMatchObject({ launch: 'started' })
    expect(JSON.parse(readFileSync(
      join(
        process.env.OTHRYS_HOME!,
        'runtime',
        'quota',
        `usage-${encodeURIComponent('claude:test')}.json`,
      ),
      'utf8',
    ))).toMatchObject({ retryAfter })

    await othrys.restart()
    expect(await claude()).toMatchObject(waiting)
    expect(reads({ harness: 'claude' })).toBe(limited)

    clock.set({ at: '2026-12-23T19:56:00Z' })
    rmSync(
      join(
        login({ harness: 'claude' }),
        'rate-limited',
      ),
      { force: true },
    )
    const after = ((await titan.owner({ args: ['usage'] })).accounts as {
      name: string
      state: string
      left?: number
      nextReadAt?: string
    }[]).find(account => account.name === 'claude:test')
    expect(after).toMatchObject({
      state: 'usable',
      left: 40,
    })
    expect(after).not.toHaveProperty('nextReadAt')
    expect(reads({ harness: 'claude' })).toBe(limited + 1)
  },
)
