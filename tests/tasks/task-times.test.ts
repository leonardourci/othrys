// Runs for: apps/server/tasks
import { appendFileSync, chmodSync, existsSync, readdirSync, readFileSync, rmSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, test } from 'vitest'
import { queueChatWrite } from '#chat/log.ts'
import { captureTaskChat } from '#chat/task-chat.ts'
import { flushLogs } from '#diagnostics/diagnostics.ts'
import { nativeHome, openedNativeHome } from '#store/native-home.ts'
import { loadTitan } from '#store/store.ts'
import { logFiles } from '#diagnostics/log-files.ts'
import { titanFiles } from '#store/file-home.ts'
import { othrysHome } from '#store/paths.ts'
import { daysFilled } from '#tasks/times.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { transcriptPath } from '#agents/claude.ts'
import { othrys, startOthrys, until, type AgentSession, type Othrys, type Output, type Titan } from '../setup/othrys.ts'
import { removeScratch } from '../setup/scratch.ts'
import { scratchHome, taskFolder } from '../setup/task-folder.ts'
import { appendRecords } from '../setup/transcripts.ts'
import { workerLine } from '../setup/worker-log.ts'

const SUITE_MS = 30_000
const CALM_LONGER_THAN_THE_TEST_MS = 60 * 60_000

let app: Othrys

beforeAll(async () => {
  app = await startOthrys()
})

interface StateLine {
  v: number
  at: string
  by: string
  from: string
  to: string
  why: string
}

interface SpanRow {
  state: string
  from: string
  to: string
  ms: number
  why?: string
  open?: boolean
}

const logEntries = ({ path }: { path: string }): Output[] => readFileSync(
  path,
  'utf8',
).trimEnd()
  .split('\n')
  .map(line => JSON.parse(line) as Output)

const stateLines = ({ path }: { path: string }) =>
  logEntries({ path }).filter(entry => entry.t === 'state') as unknown as StateLine[]

const logOf = ({ task }: { task: string }) => join(
  taskFolder({ task }),
  'task.log',
)

const steps = ({ lines }: { lines: StateLine[] }) => lines.map(line => `${line.from} > ${line.to}: ${line.why}`)

const timesFileOf = ({ task }: { task: string }) => join(
  taskFolder({ task }),
  'times.jsonl',
)

const times = ({
  titan,
  args,
}: {
  titan: Titan
  args: string[]
}) => titan.owner({
  args: [
    'task',
    'times',
    ...args,
  ],
})

const sumOf = ({
  spans,
  state,
}: {
  spans: SpanRow[]
  state: string
}) => spans.filter(span => span.state === state).reduce(
  (
    sum,
    span,
  ) => sum + span.ms,
  0,
)

async function heldTurn({
  titan,
  key,
  worker,
}: {
  titan: Titan
  key: string
  worker: AgentSession
}) {
  const turn = app.claude.plan({
    titan: titan.id,
    reply: 'Checked.',
    hold: true,
  })
  const heard = worker.received.length
  await titan.owner({
    args: [
      'task',
      'send',
      key,
      '--text',
      'check it again',
      '--harness',
      'claude',
    ],
  })
  await until({
    what: 'the worker to take the message',
    check: () => worker.received.length > heard,
  })

  return turn
}

test.each([
  {
    harness: 'claude',
    launchTurns: 1,
  },
  {
    harness: 'codex',
    launchTurns: 2,
  },
  {
    harness: 'pi',
    launchTurns: 1,
  },
] as const)(
  'a $harness worker saves each change of its state once, with its reason, and a restart adds none',
  async ({
    harness,
    launchTurns,
  }) => {
    const titan = await app.titan()
    await titan.startTask({
      key: 'worked',
      harness,
    })
    const { id } = await titan.task({ key: 'worked' })
    const path = logOf({ task: id })
    const settled = await until({
      what: 'every launch turn to be saved as ended',
      check: () => {
        const lines = stateLines({ path })

        return lines.filter(line => line.to === 'idle').length === launchTurns && lines
      },
    })
    expect(steps({ lines: settled }).slice(
      0,
      2,
    )).toEqual([
      'not started > running: turn started',
      'running > idle: turn ended',
    ])

    for (const [
      index,
      line,
    ] of settled.entries()) {
      expect(line.v).toBe(2)
      expect(line.from).toBe(settled[index - 1]?.to ?? 'not started')
    }

    await app.restart({ restored: titan })
    expect(stateLines({ path })).toEqual(settled)
    expect(Object.keys(loadTitan({ titanId: titan.id }).state.eventIds)
      .filter(id => id.startsWith('state:'))).toEqual([])

    await titan.owner({
      args: [
        'outcome',
        'worked',
        'done',
      ],
    })
    expect(await until({
      what: 'the outcome to be saved as a state',
      check: () => {
        const later = stateLines({ path }).slice(settled.length)

        return later.length > 0 && later
      },
    })).toEqual([
      expect.objectContaining({
        by: 'owner',
        from: 'idle',
        to: 'done',
        why: 'outcome',
      }),
    ])
  },
)

test(
  'a question to the owner and its answer are saved, and task times sums the spans and lists the commands',
  async () => {
    const titan = await app.titan()
    const { worker } = await titan.startTask({ key: 'asked' })
    const { id } = await titan.task({ key: 'asked' })
    const path = logOf({ task: id })
    const turn = await heldTurn({
      titan,
      key: 'asked',
      worker,
    })
    const running = await until({
      what: 'the held turn to be saved as running',
      check: () => {
        const line = stateLines({ path }).at(-1)

        return line?.to === 'running' && line
      },
    })
    const suiteStarted = Date.parse(running.at) - SUITE_MS
    const recordedAfter = ({ ms }: { ms: number }) => ({
      timestamp: new Date(suiteStarted + ms).toISOString(),
    })
    await appendRecords({
      session: worker,
      records: [
        {
          type: 'assistant',
          content: [
            {
              type: 'tool_use',
              id: 'toolu_suite',
              name: 'Bash',
              input: { command: 'run the whole suite' },
            },
            {
              type: 'tool_use',
              id: 'toolu_quick',
              name: 'Bash',
              input: { command: 'a quick look' },
            },
          ],
          fields: recordedAfter({ ms: 0 }),
        },
        {
          type: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'toolu_quick',
              content: 'ok',
            },
          ],
          fields: recordedAfter({ ms: 500 }),
        },
        {
          type: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'toolu_suite',
              content: 'ok',
            },
          ],
          fields: recordedAfter({ ms: SUITE_MS }),
        },
      ],
    })
    turn.release()
    await until({
      what: 'the turn to be saved as ended',
      check: () => stateLines({ path }).at(-1)?.to === 'idle',
    })
    await workerLine({
      titan,
      key: 'asked',
      line: 'needs-you: Which one?',
    })
    await titan.owner({
      args: [
        'send',
        '--task',
        'asked',
        '--text',
        'The first one',
      ],
    })
    const lines = await until({
      what: 'the answered turn to be saved as ended',
      check: () => {
        const found = stateLines({ path })
        const answered = found.some(line => line.from === 'needs you')

        return answered && found.at(-1)?.to === 'idle' && found.at(-2)?.to === 'running' && found
      },
    })
    expect(steps({ lines })).toContain('idle > needs you: worker asked')
    expect(lines.find(line => line.from === 'needs you')).toMatchObject({
      by: 'owner',
      why: 'owner answered',
    })

    const shown = await until({
      what: 'the turn\'s commands to be saved',
      check: async () => {
        const found = await times({
          titan,
          args: ['asked'],
        })

        return found.commands.length > 0 && found
      },
    })
    const spans = shown.spans as SpanRow[]
    expect(shown).not.toHaveProperty('partial')
    expect(spans[0]?.state).toBe('not started')
    expect(spans.slice(1).map(span => [
      span.state,
      span.from,
      span.why,
    ])).toEqual(lines.map(line => [
      line.to,
      line.at,
      line.why,
    ]))
    expect(spans.at(-1)?.open).toBe(true)
    expect(shown.total.running).toBe(sumOf({
      spans,
      state: 'running',
    }))
    expect(shown.commands).toEqual([
      expect.objectContaining({
        tool: 'Bash',
        what: 'run the whole suite',
        ms: SUITE_MS,
      }),
    ])

    const asked = spans.find(span => span.state === 'needs you')!
    const onlyAsked = await times({
      titan,
      args: [
        'asked',
        '--from',
        asked.from,
        '--to',
        asked.to,
      ],
    })
    expect(onlyAsked.total).toEqual({ 'needs you': asked.ms })

    const plain = await othrys({
      args: [
        'task',
        'times',
        'asked',
        '--titan',
        titan.id,
      ],
      env: process.env,
    })
    expect(plain.stdout).toMatch(/idle \(turn ended\) until now/)
    expect(plain.stdout).toContain('30s Bash: run the whole suite')
  },
)

test(
  'a turn the server\'s stop cut ends at the agent\'s last write and the resumed turn opens a new span',
  async () => {
    const titan = await app.titan()
    const { worker } = await titan.startTask({ key: 'cut' })
    const { id } = await titan.task({ key: 'cut' })
    const path = logOf({ task: id })
    await heldTurn({
      titan,
      key: 'cut',
      worker,
    })
    const before = await until({
      what: 'the held turn to be saved as running',
      check: () => {
        const lines = stateLines({ path })

        return lines.at(-1)?.to === 'running' && lines
      },
    })
    const lastWrite = new Date(Date.parse(before.at(-1)!.at) + 1)
    await app.restart({
      restored: titan,
      whileStopped: () => {
        expect(stateLines({ path })).toEqual(before)
        utimesSync(
          transcriptPath({
            cwd: worker.cwd,
            session: worker.id,
            folder: worker.env.CLAUDE_CONFIG_DIR,
          }),
          lastWrite,
          lastWrite,
        )
      },
    })
    const after = await until({
      what: 'the resumed turn to be saved',
      check: () => {
        const lines = stateLines({ path }).slice(before.length)

        return lines.length > 1 && lines
      },
    })
    expect(after[0]).toMatchObject({
      at: lastWrite.toISOString(),
      from: 'running',
      to: 'ended',
      why: 'Othrys stopped during this turn',
    })
    expect(after[1]).toMatchObject({
      from: 'ended',
      to: 'running',
      why: 'turn resumed',
    })
  },
)

test(
  'a task from before state lines shows its turns and outcome as partial, and its next change is saved',
  async () => {
    const titan = await app.titan()
    await titan.startTask({ key: 'older' })
    const { id } = await titan.task({ key: 'older' })
    const path = logOf({ task: id })
    await until({
      what: 'the turn to be saved as ended',
      check: () => stateLines({ path }).at(-1)?.to === 'idle',
    })
    await app.restart({
      restored: titan,
      whileStopped: () => {
        const older = logEntries({ path }).filter(entry => entry.t !== 'state')
        writeFileSync(
          path,
          older.map((
            entry,
            index,
          ) => `${JSON.stringify({
            ...entry,
            n: index + 1,
          })}\n`).join(''),
        )
        const titanDir = titanFiles({
          home: scratchHome(),
          titan: titan.id,
        })

        for (const cache of [
          join(
            titanDir,
            'state.json',
          ),
          timesFileOf({ task: id }),
        ]) {
          if (existsSync(cache)) {
            unlinkSync(cache)
          }
        }
      },
    })
    expect(stateLines({ path })).toEqual([])
    const shown = await times({
      titan,
      args: ['older'],
    })
    expect(shown.partial).toEqual(expect.any(String))
    expect((shown.spans as SpanRow[]).map(span => span.state)).toEqual([
      'not started',
      'running',
      'idle',
    ])

    await titan.owner({
      args: [
        'outcome',
        'older',
        'cancelled',
      ],
    })
    const later = await until({
      what: 'the outcome to be saved as a state',
      check: () => {
        const lines = stateLines({ path })

        return lines.length > 0 && lines
      },
    })
    expect(steps({ lines: later })).toEqual(['idle > cancelled: outcome'])
  },
)

test(
  'without a task it lists what ran in the span on every Titan, for the command and the page, from the small files',
  async () => {
    const titan = await app.titan()
    const other = await app.titan()
    const { worker } = await titan.startTask({ key: 'busy' })
    await titan.startTask({ key: 'quiet' })
    await other.startTask({ key: 'elsewhere' })
    const { id } = await titan.task({ key: 'busy' })
    const quiet = await titan.task({ key: 'quiet' })
    const elsewhere = await other.task({ key: 'elsewhere' })
    const path = logOf({ task: id })

    for (const task of [
      id,
      quiet.id as string,
      elsewhere.id as string,
    ]) {
      await until({
        what: 'the first turn to be saved as ended',
        check: () => stateLines({ path: logOf({ task }) }).at(-1)?.to === 'idle',
      })
    }

    const turn = await heldTurn({
      titan,
      key: 'busy',
      worker,
    })
    const running = await until({
      what: 'the held turn to be saved as running',
      check: () => {
        const line = stateLines({ path }).at(-1)

        return line?.to === 'running' && line
      },
    })
    turn.release()
    const ended = await until({
      what: 'the held turn to be saved as ended',
      check: () => {
        const line = stateLines({ path }).at(-1)

        return line?.to === 'idle' && line
      },
    })
    const small = timesFileOf({ task: id })
    writeFileSync(
      small,
      readFileSync(
        small,
        'utf8',
      ).replaceAll(
        'turn started',
        'said only here',
      ),
    )
    const ranIn = ({ answer }: { answer: Output }) => (answer.tasks as {
      task: string
      titan: string
      ms: number
    }[]).filter(row => row.task !== TITAN_CARD)

    const span = [
      '--from',
      running.at,
      '--to',
      ended.at,
    ]
    const listed = await times({
      titan,
      args: span,
    })
    expect(ranIn({ answer: listed })).toEqual([
      expect.objectContaining({
        task: id,
        title: 'Task busy',
        titan: titan.id,
        ms: Date.parse(ended.at) - Date.parse(running.at),
        spans: [expect.objectContaining({ why: 'said only here' })],
      }),
    ])

    await flushLogs()
    const logLines = logFiles().flatMap(file => logEntries({ path: file.path }))
    const readLine = logLines.findLast(line => line.operation === 'times.read')
    expect(readLine).toMatchObject({
      level: 'info',
      ms: expect.any(Number),
    })
    expect(readLine?.count).toBeGreaterThan(0)
    expect(logLines.filter(line => line.operation === 'times.build' && line.taskId === id)).toEqual([])

    const page = await other.page()

    try {
      const answer = await page.send({
        name: 'task',
        args: [
          'times',
          ...span,
        ],
      })
      expect(answer).toMatchObject({ tasks: listed.tasks })
    } finally {
      page.close()
    }

    const everything = await times({
      titan,
      args: [
        '--from',
        new Date(0).toISOString(),
      ],
    })
    expect(ranIn({ answer: everything }).map(row => row.task)).toEqual(expect.arrayContaining([
      id,
      quiet.id,
      elsewhere.id,
    ]))
  },
)

test(
  'a missing, damaged or older times file, and one that missed a change, is built again from the logs',
  async () => {
    const titan = await app.titan()
    await titan.startTask({ key: 'rebuilt' })
    const { id } = await titan.task({ key: 'rebuilt' })
    const path = timesFileOf({ task: id })
    await until({
      what: 'the turn to be saved as ended',
      check: () => stateLines({ path: logOf({ task: id }) }).at(-1)?.to === 'idle',
    })
    const saved = readFileSync(
      path,
      'utf8',
    )
    const states = async () => (await times({
      titan,
      args: ['rebuilt'],
    })).spans.map((span: SpanRow) => [
      span.state,
      span.from,
      span.why,
    ])
    const expected = await states()
    expect(expected).toHaveLength(3)

    const [
      created,
      started,
    ] = saved.split('\n')

    for (const broken of [
      undefined,
      '',
      `${saved}{"v":1,"at":"2026`,
      saved.replaceAll(
        '"v":1',
        '"v":0',
      ),
      `${created}\n${started}\n`,
    ]) {
      if (broken === undefined) {
        unlinkSync(path)
      } else {
        writeFileSync(
          path,
          broken,
        )
      }

      expect(await states()).toEqual(expected)
      expect(readFileSync(
        path,
        'utf8',
      )).toBe(saved)
    }
  },
)

const suiteRecords = ({ endedAt }: { endedAt: number }) => [
  {
    type: 'assistant' as const,
    content: [
      {
        type: 'tool_use',
        id: 'toolu_late',
        name: 'Bash',
        input: { command: 'a late suite' },
      },
    ],
    fields: { timestamp: new Date(endedAt - SUITE_MS).toISOString() },
  },
  {
    type: 'user' as const,
    content: [
      {
        type: 'tool_result',
        tool_use_id: 'toolu_late',
        content: 'ok',
      },
    ],
    fields: { timestamp: new Date(endedAt).toISOString() },
  },
]

async function idleTask({
  titan,
  key,
}: {
  titan: Titan
  key: string
}) {
  const { worker } = await titan.startTask({ key })
  const { id } = await titan.task({ key })
  const settled = await until({
    what: 'the turn and its chat lines to be saved',
    check: () => {
      const lines = stateLines({ path: logOf({ task: id }) })
      const chatSaved = logEntries({ path: logOf({ task: id }) }).some(line => line.t === 'chat')

      return chatSaved && lines.at(-1)?.to === 'idle' && lines
    },
  })

  return {
    id,
    worker,
    endedAt: Date.parse(settled.at(-1)!.at),
  }
}

const commandsOf = async ({
  titan,
  key,
}: {
  titan: Titan
  key: string
}) => (await times({
  titan,
  args: [key],
})).commands.map((command: { what: string }) => command.what)

test(
  'a command whose times line could not be written still shows, read again from the log',
  async () => {
    const titan = await app.titan()
    const {
      id,
      worker,
      endedAt,
    } = await idleTask({
      titan,
      key: 'refused',
    })
    await appendRecords({
      session: worker,
      records: suiteRecords({ endedAt }),
    })
    chmodSync(
      timesFileOf({ task: id }),
      0o400,
    )
    await captureTaskChat({
      titanId: titan.id,
      task: id,
      closed: () => false,
    })
    expect(await commandsOf({
      titan,
      key: 'refused',
    })).toEqual(['a late suite'])
  },
)

test(
  'a times file is built only after the chat lines being saved, so it holds their command',
  async () => {
    const titan = await app.titan()
    const { id } = await idleTask({
      titan,
      key: 'raced',
    })
    await idleTask({
      titan,
      key: 'beside',
    })
    const { files } = nativeHome()
    const saving = Promise.withResolvers<void>()
    const saved = queueChatWrite({
      path: join(
        files.locateTask({ task: id })!.dir,
        'task.log',
      ),
      run: () => saving.promise,
    })
    unlinkSync(timesFileOf({ task: id }))
    const asked = commandsOf({
      titan,
      key: 'raced',
    })
    await commandsOf({
      titan,
      key: 'beside',
    })
    const line = {
      by: 'daemon' as const,
      t: 'chat',
      kind: 'tool',
      text: 'a late suite',
      src: { call: 'toolu_late' },
    }
    await files.changeTask({
      titan: titan.id,
      task: id,
      decide: () => [
        {
          ...line,
          id: 'late:use',
          at: '2026-01-05T10:00:00.000Z',
          summary: {
            id: 'toolu_late',
            tool: 'Bash',
            command: 'a late suite',
          },
        },
        {
          ...line,
          id: 'late:result',
          at: '2026-01-05T10:00:30.000Z',
        },
      ],
    })
    saving.resolve()
    await saved
    expect(await asked).toEqual(['a late suite'])
    expect(await commandsOf({
      titan,
      key: 'raced',
    })).toEqual(['a late suite'])
  },
)

test(
  'a span near the end of a long history is answered from the end of its file, the same as from the whole file',
  async () => {
    const titan = await app.titan()
    await titan.startTask({ key: 'long' })
    const { id } = await titan.task({ key: 'long' })
    const path = timesFileOf({ task: id })
    const settled = await until({
      what: 'the turn to be saved as ended',
      check: () => {
        const lines = stateLines({ path: logOf({ task: id }) })

        return lines.at(-1)?.to === 'idle' && lines
      },
    })
    const last = readFileSync(
      path,
      'utf8',
    )
    const history = Array.from(
      { length: 2000 },
      (
        _,
        index,
      ) => JSON.stringify({
        v: 1,
        at: new Date(Date.UTC(
          2020,
          0,
          1,
          0,
          index,
        )).toISOString(),
        state: index % 2 ? 'idle' : 'running',
      }),
    ).join('\n')
    const asked = settled.at(-2)!.at
    writeFileSync(
      path,
      `damaged\n${history}\n`,
    )
    appendFileSync(
      path,
      `${last}${JSON.stringify({
        v: 1,
        id: 'toolu_across',
        from: new Date(Date.parse(asked) - SUITE_MS).toISOString(),
        to: new Date(Date.parse(asked) + 1).toISOString(),
        tool: 'Bash',
        what: 'started before the span',
      })}\n`,
    )
    const shown = await times({
      titan,
      args: [
        'long',
        '--from',
        asked,
      ],
    })
    expect(shown.commands).toEqual([expect.objectContaining({ what: 'started before the span' })])
    expect((shown.spans as SpanRow[]).map(span => span.state)).toEqual([
      'running',
      'idle',
    ])
    expect(readFileSync(
      path,
      'utf8',
    )).toMatch(/^damaged/)
  },
)

test(
  'a Titan\'s own turns are saved in titan.log and shown the same way',
  async () => {
    const titan = await app.titan()
    app.claude.plan({
      titan: titan.id,
      text: 'hello',
      reply: 'Hi.',
    })
    await titan.chat({ text: 'hello' })
    const path = join(
      titanFiles({
        home: scratchHome(),
        titan: titan.id,
      }),
      'titan.log',
    )
    const lines = await until({
      what: 'Titan\'s turn to be saved as ended',
      check: () => {
        const found = stateLines({ path })

        return found.at(-1)?.to === 'idle' && found
      },
    })
    expect(steps({ lines })).toContain('running > idle: turn ended')
    const shown = await times({
      titan,
      args: [TITAN_CARD],
    })
    expect(shown.total.running).toBeGreaterThanOrEqual(0)
    expect((shown.spans as SpanRow[]).at(-1)?.state).toBe('idle')
  },
)

test(
  'a span without a start, or one that ends before it starts, is refused with what to pass',
  async () => {
    const titan = await app.titan()

    for (const [
      args,
      message,
    ] of [
        [
          [],
          'Name a task, or pass --from',
        ],
        [
          [
            '--from',
            'yesterday',
          ],
          '--from takes a time such as',
        ],
        [
          [
            '--from',
            '2026-12-24T12:00:00Z',
            '--to',
            '2026-12-24T11:00:00Z',
          ],
          '--from must be before --to',
        ],
      ] as const) {
      const refusal = await titan.ownerRefused({
        args: [
          'task',
          'times',
          ...args,
        ],
      })
      expect(refusal.error).toContain(message)
    }
  },
)

test(
  'the day files of what ran are filled again when they are gone, and a filling that stopped in the middle adds nothing twice',
  async () => {
    const titan = await app.titan()
    await titan.startTask({ key: 'indexed' })
    const { id } = await titan.task({ key: 'indexed' })

    const turnsOf = async () => {
      const { tasks } = await times({
        titan,
        args: [
          '--from',
          new Date(0).toISOString(),
        ],
      })

      return (tasks as {
        task: string
        spans: { from: string }[]
      }[]).find(row => row.task === id)?.spans.map(span => span.from)
    }

    await until({
      what: 'the first turn to be saved as ended',
      check: () => stateLines({ path: logOf({ task: id as string }) }).at(-1)?.to === 'idle',
    })
    const before = await turnsOf()
    expect(before).toHaveLength(1)
    const folder = join(
      othrysHome(),
      'ran',
    )
    const dayFiles = () => readdirSync(folder).filter(name => name.endsWith('.jsonl'))
    const linesOfTask = () => dayFiles().flatMap(name => readFileSync(
      join(
        folder,
        name,
      ),
      'utf8',
    ).split('\n'))
      .filter(line => line.includes(id as string))
    expect(linesOfTask()).toHaveLength(1)

    rmSync(
      folder,
      { recursive: true },
    )
    await app.restart()
    expect(await turnsOf()).toEqual(before)
    expect(linesOfTask()).toHaveLength(1)

    rmSync(join(
      folder,
      'filled',
    ))
    await app.restart()
    expect(await turnsOf()).toEqual(before)
    expect(linesOfTask()).toHaveLength(1)
  },
)

test(
  'a server stopped while the day files still wait to be filled leaves its home closed',
  async () => {
    await app.restart({
      calmAfterStartMs: CALM_LONGER_THAN_THE_TEST_MS,
      whileStopped: () => removeScratch({
        path: join(
          othrysHome(),
          'ran',
        ),
      }),
    })
    const filled = daysFilled()
    await app.stop()

    try {
      await filled
      expect(openedNativeHome()).toBeUndefined()
    } finally {
      await app.restart()
    }
  },
)
