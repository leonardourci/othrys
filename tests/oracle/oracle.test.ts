// Runs for: apps/server/oracle, apps/web/src/oracle
// Holds: search, its project and date filters and what it never reads.
import { readEvents } from '#store/event-log.ts'
import { workerLine } from '../setup/worker-log.ts'
import { sqlite } from '#store/sqlite.ts'
import { loadTitan } from '#store/store.ts'
import type { CurrentAction } from '#chat/calls.ts'
import { appendFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { logFiles } from '#diagnostics/log-files.ts'
import { taskRuntimeDir } from '#store/paths.ts'
import { transcriptPath } from '#agents/claude.ts'
import { beforeAll, expect, onTestFinished, test, vi } from 'vitest'
import type { WorkerOptions } from 'node:worker_threads'
import { startOthrys, until, type Titan, type Othrys } from '../setup/othrys.ts'
import { taskFolder } from '../setup/task-folder.ts'
import { columnOf } from '../setup/settings-file.ts'
import { createProject } from '../setup/projects.ts'

const SQLITE_PAGE_BYTES = 4096

let othrys: Othrys

const searchStart = vi.hoisted(() => ({
  enabled: false,
  release: undefined as (() => void) | undefined,
}))
const releaseCapturedSearch = () => searchStart.release?.()

vi.mock(
  'node:worker_threads',
  async () => {
    const native = await vi.importActual<typeof import('node:worker_threads')>('node:worker_threads')

    return {
      ...native,
      Worker: class extends native.Worker {
      // eslint-disable-next-line othrys/object-params -- Worker owns its constructor signature.
        constructor(
          filename: string | URL,
          options: WorkerOptions = {},
        ) {
          if (!searchStart.enabled || !String(filename).includes('/oracle/search-worker.')) {
            super(
              filename,
              options,
            )

            return
          }

          searchStart.enabled = false
          super(
            "const {parentPort,workerData}=require('node:worker_threads'); parentPort.once('message',()=>import(workerData.searchModule));",
            {
              ...options,
              eval: true,
              workerData: {
                ...options.workerData,
                searchModule: String(filename),
              },
            },
          )
          searchStart.release = () => this.postMessage('resume')
        }
      },
    }
  },
)

beforeAll(async () => {
  othrys = await startOthrys()
})

interface Result {
  card: string
  title: string
  snippets: {
    snippet: string
    parts?: {
      text: string
      matched: boolean
    }[]
  }[]
}

const search = async ({
  titan,
  text,
  filters,
}: {
  titan: Titan
  text: string
  filters?: {
    columns?: string[]
    projects?: string[]
    since?: string
  }
}) => {
  const page = await titan.page()

  try {
    const result = await page.send({
      name: 'oracle',
      args: [
        text,
        '',
        '',
        JSON.stringify(filters ?? {}),
      ],
    })

    return (result as unknown as { hits: Result[] }).hits
  } finally {
    page.close()
  }
}

test(
  'the Oracle finds a new task at once by its title, brief and status notes, ranks a title match first, hides secrets and never reads agent transcripts',
  async () => {
    const titan = await othrys.titan()
    const folder = titan.folder({ name: 'billing' })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Invoice export nightly',
        '--key',
        'export',
        '--folder',
        folder,
        '--brief',
        'Move the job to 2am UTC; token sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789',
      ],
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Tidy the ledger',
        '--key',
        'ledger',
        '--brief',
        'The invoice totals are off by a cent',
      ],
    })

    const byTitle = await search({
      titan,
      text: 'invoice',
    })
    expect(byTitle.map(result => result.title)).toEqual([
      'Invoice export nightly',
      'Tidy the ledger',
    ])
    expect(JSON.stringify(byTitle)).not.toContain('ABCDEFGHIJKLMNOPQRSTUVWXYZ')
    expect(JSON.stringify(byTitle)).toContain('[redacted]')
    const ledger = byTitle.find(result => result.title === 'Tidy the ledger')
    expect(ledger?.snippets).toContainEqual(expect.objectContaining({
      snippet: expect.stringContaining('[invoice]'),
    }))

    for (const query of [
      'invoices',
      'invoi*',
    ]) {
      expect((await search({
        titan,
        text: query,
      })).map(result => result.title)).toEqual([
        'Invoice export nightly',
        'Tidy the ledger',
      ])
    }

    expect(await search({
      titan,
      text: 'invoce',
    })).toContainEqual(expect.objectContaining({
      title: 'Tidy the ledger',
      match: 'fuzzy',
    }))

    othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('<othrys-worker'),
      reply: 'Checked the zebracorn scheduler config.',
    })
    await titan.owner({
      args: [
        'task',
        'start',
        'export',
      ],
    })
    const worker = await titan.agent({ cwd: folder })
    await until({
      what: 'the worker\'s turn',
      check: () => worker.answered === 1,
    })
    await workerLine({
      titan,
      key: 'export',
      line: 'note: Found the cron drift in the scheduler',
    })

    expect(await search({
      titan,
      text: 'cron drift',
    })).toEqual([expect.objectContaining({ title: 'Invoice export nightly' })])

    appendFileSync(
      transcriptPath({
        cwd: worker.cwd,
        session: worker.id,
        folder: worker.env.CLAUDE_CONFIG_DIR,
      }),
      [
        JSON.stringify({
          type: 'user',
          timestamp: new Date().toISOString(),
          uuid: 'ledger-owner-answer',
          message: {
            role: 'user',
            content: [
              {
                type: 'tool_result',
                tool_use_id: 'ledger-choice',
                content: 'Use cobalt',
              },
            ],
          },
          toolUseResult: {
            questions: [{ question: 'Which ledger color?' }],
            answers: { 'Which ledger color?': 'Use cobalt' },
          },
        }),
        JSON.stringify({
          type: 'summary',
          timestamp: new Date().toISOString(),
          leafUuid: 'ledger-summary',
          summary: 'Keep amber reconciliation enabled.',
        }),
        JSON.stringify({
          type: 'custom-title',
          timestamp: new Date().toISOString(),
          customTitle: 'Native title metadata only',
        }),
      ].join('\n') + '\n',
    )
    await titan.owner({
      args: [
        'harvest',
        '--card',
        'export',
      ],
    })
    const notes = await titan.owner({
      args: [
        'card',
        'export',
        '--full',
      ],
    })
    expect(notes.notes.decisions).toEqual([
      expect.objectContaining({
        text: 'Which ledger color?\nAnswer: Use cobalt',
      }),
    ])
    expect(notes.notes.summary).toBe('none')
    expect(readEvents({
      titanId: titan.id,
      cardId: notes.card.id,
      types: ['card.noted'],
    }).filter(event => event.actor === 'harvest')
      .map(event => event.data)).toEqual([expect.objectContaining({ kind: 'decision' })])
    expect(await search({
      titan,
      text: 'cobalt',
    })).toEqual([expect.objectContaining({ title: 'Invoice export nightly' })])
    expect(await search({
      titan,
      text: 'amber',
    })).toEqual([])
    await othrys.restart()
    const restored = await titan.owner({
      args: [
        'card',
        'export',
        '--full',
      ],
    })
    expect(restored.notes.decisions).toEqual([
      expect.objectContaining({
        text: 'Which ledger color?\nAnswer: Use cobalt',
      }),
    ])
    expect(restored.notes.summary).toBe('none')
    expect(await search({
      titan,
      text: 'cobalt',
    })).toEqual([expect.objectContaining({ title: 'Invoice export nightly' })])
    expect(await search({
      titan,
      text: 'amber',
    })).toEqual([])
    expect(await search({
      titan,
      text: 'cron drift',
    })).toEqual([expect.objectContaining({ title: 'Invoice export nightly' })])
    expect(await search({
      titan,
      text: 'zebracorn',
    })).toEqual([])
  },
)

test(
  'a damaged search index is built again by the next search',
  async () => {
    const titan = await othrys.titan()
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Renew the passport',
        '--key',
        'passport',
      ],
    })
    await workerLine({
      titan,
      key: 'passport',
      line: 'note: consulate appointment evidence',
    })
    const found = async () => (await search({
      titan,
      text: 'consulate',
    })).map(result => result.title)
    expect(await found()).toEqual(['Renew the passport'])
    const index = join(
      process.env.OTHRYS_HOME!,
      'titans',
      titan.id,
      'oracle.db',
    )

    const pages = readFileSync(index).fill(
      0xff,
      SQLITE_PAGE_BYTES,
    )

    for (const damage of [
      'Not a database',
      pages,
    ]) {
      rmSync(
        `${index}-wal`,
        { force: true },
      )
      writeFileSync(
        index,
        damage,
      )
      expect(await found()).toEqual(['Renew the passport'])
    }
  },
)

test(
  'a search after a finished turn keeps what it indexed, though the logs end in chat and state lines',
  async () => {
    const titan = await othrys.titan()
    await titan.startTask({ key: 'indexed' })
    const { id } = await titan.task({ key: 'indexed' })
    const session = await titan.chat({ text: 'hello' })
    await until({
      what: 'the logs to end in lines that are no records',
      check: () => {
        const ending = readFileSync(
          join(
            taskFolder({ task: id }),
            'task.log',
          ),
          'utf8',
        ).trimEnd()
          .split('\n')
          .slice(-1)
          .map(line => (JSON.parse(line) as { t: string }).t)

        return session.answered === 1 && [
          'chat',
          'state',
        ].includes(ending[0]!)
      },
    })
    const query = () => search({
      titan,
      text: 'hello',
    })
    await query()
    const db = new (sqlite().DatabaseSync)(join(
      process.env.OTHRYS_HOME!,
      'titans',
      titan.id,
      'oracle.db',
    ))
    onTestFinished(() => db.close())
    const sources = [
      `task:${id}`,
      `titan:${titan.id}`,
    ]

    for (const source of sources) {
      db.prepare(`INSERT INTO docs(card, kind, at, text, source, pos, part)
        VALUES('kept', 'note', '2026-01-05T10:00:00.000Z', 'kept', ?, 0, 99)`).run(source)
    }

    await titan.owner({
      args: [
        'send',
        '--task',
        'indexed',
        '--text',
        'hello again',
      ],
    })
    await query()
    expect(db.prepare('SELECT source FROM docs WHERE card=\'kept\' ORDER BY source').all()
      .map(row => row.source)).toEqual(sources)
  },
)

test(
  'column, project and date filters narrow browser Oracle searches and a bad filter is refused',
  async () => {
    const titan = await othrys.titan()
    const done = 'ideas'

    for (const key of [
      'open',
      'closed',
    ]) {
      await titan.owner({
        args: [
          'task',
          'create',
          '--no-start',
          '--title',
          `Release checklist ${key}`,
          '--key',
          key,
        ],
      })
    }

    await titan.owner({
      args: [
        'outcome',
        'closed',
        'done',
      ],
    })

    const project = await createProject({
      titan,
      landing: 'branch',
      name: 'other-column',
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Checklist elsewhere',
        '--project',
        project,
      ],
    })
    expect((await search({
      titan,
      text: 'checklist',
    })).map(result => result.title).toSorted()).toEqual([
      'Checklist elsewhere',
      'Release checklist closed',
      'Release checklist open',
    ])

    const inDone = await search({
      titan,
      text: 'checklist',
      filters: { columns: [done] },
    })
    expect(inDone.map(result => result.title).toSorted()).toEqual([
      'Release checklist closed',
      'Release checklist open',
    ])

    expect((await search({
      titan,
      text: 'checklist',
      filters: { projects: [columnOf({ path: project })!] },
    })).map(result => result.title)).toEqual(['Checklist elsewhere'])

    expect(inDone.some(hit => hit.snippets.some(snippet =>
      snippet.parts?.some(part => part.matched && part.text.toLowerCase() === 'checklist')))).toBe(true)

    expect((await search({
      titan,
      text: 'ship',
    })).map(result => result.title).toSorted()).toEqual([
      'Release checklist closed',
      'Release checklist open',
    ])

    expect(await search({
      titan,
      text: 'checklist',
      filters: { since: '2099-01-01' },
    })).toEqual([])
    expect((await search({
      titan,
      text: 'checklist',
      filters: { since: '2020-01-01' },
    })).map(result => result.title).toSorted()).toEqual([
      'Checklist elsewhere',
      'Release checklist closed',
      'Release checklist open',
    ])
    const invalid = await titan.page()

    try {
      expect(await invalid.send({
        name: 'oracle',
        args: [
          'checklist',
          '',
          '',
          JSON.stringify({ since: 'not-a-date' }),
        ],
      })).toMatchObject({ code: 'VALIDATION_ERROR' })
    } finally {
      invalid.close()
    }
  },
)

test(
  'a task folder can move after an Oracle snapshot is captured and before its worker reads',
  async () => {
    const source = await othrys.titan()
    const target = await othrys.titan()
    const created = await source.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'captured',
        '--title',
        'Captured notes',
      ],
    })
    await workerLine({
      titan: source,
      key: 'captured',
      line: 'note: snapshotorbit evidence',
    })
    await workerLine({
      titan: source,
      key: 'captured',
      line: 'note: a later report',
    })
    searchStart.enabled = true
    searchStart.release = undefined
    const pending = search({
      titan: source,
      text: 'snapshotorbit',
    })
    void pending.catch(() => {})
    onTestFinished(() => {
      searchStart.enabled = false
      releaseCapturedSearch()
      searchStart.release = undefined
    })

    try {
      const release = await until({
        what: 'the Oracle worker to hold its captured snapshot',
        check: () => searchStart.release,
      })
      await source.owner({
        args: [
          'task',
          'move',
          'captured',
          '--to-titan',
          target.id,
        ],
      })
      release()
      expect(await pending).toEqual([expect.objectContaining({ card: created.card.id })])
      expect(await search({
        titan: target,
        text: 'snapshotorbit',
      })).toEqual([expect.objectContaining({ card: created.card.id })])
    } finally {
      releaseCapturedSearch()
      await Promise.allSettled([pending])
    }
  },
)

const loggedLines = () => logFiles().flatMap(({ path }) => readFileSync(
  path,
  'utf8',
).trim()
  .split('\n')
  .filter(Boolean)
  .map(line => JSON.parse(line)))

const createdWithNotes = async ({
  titan,
  title,
  notes,
}: {
  titan: Titan
  title: string
  notes: string[]
}): Promise<string> => {
  const { card } = await titan.owner({
    args: [
      'task',
      'create',
      '--no-start',
      '--title',
      title,
    ],
  })

  for (const note of notes) {
    await workerLine({
      titan,
      key: card.id,
      line: `note: ${note}`,
    })
  }

  return card.id
}

test(
  'the Oracle reads the log a task has now, also when an old, shorter copy of it lies in its runtime folder',
  async () => {
    const titan = await othrys.titan()
    const task = await createdWithNotes({
      titan,
      title: 'Two logs',
      notes: [
        'quasarone before the folders moved',
        'quasartwo after they moved',
      ],
    })
    await othrys.restart({
      restored: titan,
      whileStopped: () => {
        const copy = join(
          taskRuntimeDir({ task }),
          'task.log',
        )
        const [created] = readFileSync(
          copy,
          'utf8',
        ).split('\n')
        rmSync(copy)
        writeFileSync(
          copy,
          `${created}\n`,
        )
      },
    })

    expect(await search({
      titan,
      text: 'quasartwo',
    })).toEqual([expect.objectContaining({ card: task })])
  },
)

test(
  'a task whose log cannot be read is left out of a search, the other tasks are found, and Othrys logs which one it was',
  async () => {
    const titan = await othrys.titan()
    const broken = await createdWithNotes({
      titan,
      title: 'Cut short',
      notes: ['meteorline here too'],
    })
    const whole = await createdWithNotes({
      titan,
      title: 'Whole',
      notes: ['meteorline is here'],
    })
    const log = join(
      taskFolder({ task: broken }),
      'task.log',
    )
    const saved = readFileSync(log)
    onTestFinished(() => writeFileSync(
      log,
      saved,
    ))
    writeFileSync(
      log,
      saved.subarray(
        0,
        saved.length / 2,
      ),
    )

    expect(await search({
      titan,
      text: 'meteorline',
    })).toEqual([expect.objectContaining({ card: whole })])
    await expect.poll(() => loggedLines().filter(line => line.operation === 'oracle.log-skipped'
      && line.titanId === titan.id)).toEqual([
      expect.objectContaining({
        level: 'warn',
        taskId: broken,
        error: expect.objectContaining({ code: 'LOG_CHANGED' }),
      }),
    ])
  },
)

test(
  'the Oracle follows task log tails across restart and a folder move',
  async () => {
    const source = await othrys.titan()
    const destination = await othrys.titan()
    const created = await source.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'travel',
        '--title',
        'Portable notes',
      ],
    })
    await workerLine({
      titan: source,
      key: 'travel',
      line: 'note: nebularocket continuity evidence',
    })
    expect(await search({
      titan: source,
      text: 'nebularocket',
    })).toEqual([expect.objectContaining({ card: created.card.id })])
    await workerLine({
      titan: source,
      key: 'travel',
      line: 'note: latercomet tail evidence',
    })
    const find = async ({ titan }: { titan: Titan }) => search({
      titan,
      text: 'nebularocket',
    })
    const portable = expect.objectContaining({ card: created.card.id })
    const concurrent = await Promise.all([
      find({ titan: source }),
      find({ titan: source }),
    ])
    expect(concurrent).toEqual([
      [portable],
      [portable],
    ])
    expect(await search({
      titan: source,
      text: 'latercomet',
    })).toEqual([portable])
    await othrys.restart()
    expect(await find({ titan: source })).toEqual([portable])
    await source.owner({
      args: [
        'task',
        'rename',
        'travel',
        '--title',
        'Moved notes',
      ],
    })
    await source.owner({
      args: [
        'task',
        'move',
        'travel',
        '--to-titan',
        destination.id,
      ],
    })
    expect(await find({ titan: source })).toEqual([])
    expect(await find({ titan: destination })).toEqual([
      expect.objectContaining({
        card: created.card.id,
        title: 'Moved notes',
      }),
    ])
    await othrys.restart()
    expect(await find({ titan: destination })).toEqual([
      expect.objectContaining({
        card: created.card.id,
        title: 'Moved notes',
      }),
    ])
  },
)

test(
  'Oracle results include a child’s live native work and its hidden parent’s project',
  async () => {
    const titan = await othrys.titan()
    const project = await createProject({
      titan,
      landing: 'branch',
      name: 'preview-project',
    })
    const parent = await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Family preview',
        '--key',
        'preview-family',
        '--project',
        project,
      ],
    })
    const child = await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Live child',
        '--parent',
        'preview-family',
      ],
    })
    const held = othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes(`<othrys-worker task="${child.card.id}"`),
      reply: 'Child turn complete',
      hold: true,
    })
    onTestFinished(held.release)
    await titan.owner({
      args: [
        'task',
        'start',
        child.card.id,
        '--folder',
        titan.folder({ name: 'preview-child' }),
      ],
    })
    await until({
      what: 'the child turn to start',
      check: async () => (await titan.task({ key: child.card.id })).status === 'running',
    })
    const state = structuredClone(loadTitan({ titanId: titan.id }).state)
    const actions: Record<string, CurrentAction> = {}
    // Web modules are source-only; a runtime import keeps them out of the CLI's TypeScript emit graph.
    const resultsModule: string = '#web-oracle/results.ts'
    const {
      resultMeta,
      oracleResults,
    } = await import(resultsModule)
    const result = {
      kind: 'task',
      id: parent.card.id,
      card: state.cards[parent.card.id],
      title: 'Family preview',
      at: parent.card.updatedAt,
    }
    expect(resultMeta({
      result,
      state,
      actions,
      keys: () => '',
      now: Date.now(),
    })).toContain('Thinking')
    const nativeTools: Record<string, CurrentAction> = {
      [child.card.id]: {
        at: '2000-01-01T00:00:00.000Z',
        done: false,
        calls: [
          {
            id: 'current-native-tool',
            tool: 'Bash',
          },
        ],
        work: {
          runningTurns: ['current-turn'],
          runningTools: ['current-native-tool'],
          unsettledInputs: [],
          pendingControls: [],
          queue: {
            knowledge: 'known',
            count: 0,
          },
          background: {
            knowledge: 'known',
            tasks: [],
          },
        },
      },
    }
    expect(resultMeta({
      result,
      state,
      actions: nativeTools,
      keys: () => '',
      now: Date.now(),
    })).toContain('Working')
    const matches = ({
      text,
      actions,
    }: {
      text: string
      actions: Record<string, CurrentAction>
    }) => oracleResults({
      state,
      hits: [],
      projects: [],
      actions: [],
      cardActions: actions,
      titan: {
        id: titan.id,
        name: 'Status search',
      },
      text,
      badges: [],
      now: Date.now(),
    }).flatMap((group: { results: { id: string }[] }) => group.results.map(result => result.id))
    expect(matches({
      text: 'working',
      actions: nativeTools,
    })).toContain(`task:${child.card.id}`)
    expect(matches({
      text: 'thinking',
      actions: nativeTools,
    })).not.toContain(`task:${child.card.id}`)
    expect(matches({
      text: 'thinking',
      actions,
    })).toContain(`task:${child.card.id}`)
    expect(matches({
      text: 'working',
      actions,
    })).not.toContain(`task:${child.card.id}`)
    await titan.owner({
      args: [
        'task',
        'hide',
        parent.card.id,
      ],
    })
    const { page } = await titan.owner({
      args: [
        'page',
        '--full',
      ],
    })
    expect(page.cards[parent.card.id]).toBeUndefined()
    expect(page.references[parent.card.id].project).toBe(columnOf({ path: project }))
    const hiddenParentResults = oracleResults({
      state: page,
      hits: [],
      projects: [],
      actions: [],
      cardActions: actions,
      titan: {
        id: titan.id,
        name: 'Status search',
      },
      text: 'Live child',
      badges: [],
      now: Date.now(),
    }).flatMap((group: {
      results: {
        id: string
        column?: string
      }[]
    }) => group.results)
    expect(hiddenParentResults).toContainEqual(expect.objectContaining({
      id: `task:${child.card.id}`,
      column: columnOf({ path: project }),
    }))
    held.release()
  },
)
