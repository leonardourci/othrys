import fs, { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'
import { beforeAll, expect, test, vi } from 'vitest'
import { backfillChat } from '#chat/backfill.ts'
import { captureCurrentChat, eventEntries } from '#chat/capture.ts'
import { chatRowsReady, readLogRows } from '#chat/rows.ts'
import { expandChat, readChat } from '#chat/read.ts'
import { appendChat, chatDir, chatLogPath, commitHistory, stageChat, type ChatInput } from '#chat/log.ts'
import { transcriptPath } from '#workers/claude.ts'
import { loadTitan } from '#core/store.ts'
import { scanEvents } from '#core/event-log.ts'
import { createThreadReceiver } from '#titan/thread-receive.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { titanThreadView } from '#titan/thread-view.ts'
import { readThread, type ThreadPage, type ThreadEntry } from '#titan/transcripts-read.ts'
import { wireThread } from '#titan/thread-wire.ts'
import { appendRecords, appendToolCalls } from './setup/transcripts.ts'
import { othrysHome } from '#store/paths.ts'
import { othrys as runCli, openPage, startOthrys, until, type Othrys, type Titan } from './setup/othrys.ts'

let othrys: Othrys
beforeAll(async () => {
  othrys = await startOthrys()
})

const chat = ({
  titan,
  args = [],
}: {
  titan: Titan
  args?: string[]
}) => titan.owner({
  args: [
    'titan',
    'chat',
    ...args,
  ],
})

const words = ({ output }: { output: { lines?: string[] } }) => (output.lines ?? []).map(line => line.split(' ').slice(3)
  .join(' '))

async function converse({
  titan,
  turns,
  waitForLoggedTurn = false,
}: {
  titan: Titan
  waitForLoggedTurn?: boolean
  turns: {
    text: string
    reply: string
  }[]
}) {
  for (const turn of turns) {
    othrys.claude.plan({
      titan: titan.id,
      ...turn,
    })
  }

  const session = await titan.chat({ text: turns[0].text })

  for (const [
    index,
    turn,
  ] of turns.entries()) {
    if (index > 0) {
      await titan.owner({
        args: [
          'titan',
          'send',
          '--text',
          turn.text,
        ],
      })
    }

    await until({
      what: `Titan to answer ${turn.text}`,
      check: () => session.answered === index + 1,
    })

    if (waitForLoggedTurn) {
      await until({
        what: `the chat log to hold ${turn.text}`,
        check: async () => ((await chat({ titan })).lines ?? []).length >= 2 * (index + 1),
      })
    }
  }

  return session
}

test(
  'the chat log holds the owner\'s messages and Titan\'s replies in order, pages back from its end, filters by kind, and keeps a long reply inline',
  async () => {
    const titan = await othrys.titan()
    const page = await titan.page()
    await page.send({
      name: 'thread',
      args: ['$titan'],
    })
    const preview = `Here is the plan. ${'a'.repeat(281)}🌍`
    const long = `${preview}${'It has many steps. '.repeat(40)}Done.`
    const question = `second question ${'with details '.repeat(40)}complete.`
    await converse({
      titan,
      waitForLoggedTurn: true,
      turns: [
        {
          text: 'first question',
          reply: 'first answer',
        },
        {
          text: question,
          reply: long,
        },
        {
          text: 'third question',
          reply: 'third answer',
        },
      ],
    })
    await until({
      what: 'the chat log to hold all six entries',
      check: async () => ((await chat({ titan })).lines ?? []).length === 6,
    })

    const all = await chat({ titan })
    expect(words({ output: all })).toEqual([
      expect.stringContaining('first question'),
      expect.stringContaining('first answer'),
      expect.stringContaining('second question'),
      expect.stringContaining('Here is the plan.'),
      expect.stringContaining('third question'),
      expect.stringContaining('third answer'),
    ])
    expect(words({ output: all })[2]).toBe(question)
    expect(all.lines.map((line: string) => Number(line.split(' ')[0]))).toEqual([
      1,
      2,
      3,
      4,
      5,
      6,
    ])

    const newest = await chat({
      titan,
      args: [
        '--limit',
        '2',
      ],
    })
    expect(words({ output: newest })).toEqual([
      expect.stringContaining('third question'),
      expect.stringContaining('third answer'),
    ])
    expect(newest.older).toBe(5)
    expect(newest.newer).toBe(6)

    const plain = await runCli({
      args: [
        'titan',
        'chat',
        '--titan',
        titan.id,
        '--limit',
        '1',
      ],
      env: process.env,
    })
    expect(
      plain.status,
      plain.stderr,
    ).toBe(0)
    expect(plain.stdout).toContain('third answer')
    expect(plain.stdout).not.toContain('third question')

    const earlier = await chat({
      titan,
      args: [
        '--limit',
        '2',
        '--before',
        String(newest.older),
      ],
    })
    expect(words({ output: earlier })).toEqual([
      expect.stringContaining('second question'),
      expect.stringContaining('Here is the plan.'),
    ])

    const later = await chat({
      titan,
      args: [
        '--limit',
        '2',
        '--after',
        '2',
      ],
    })
    expect(later.lines.map((line: string) => Number(line.split(' ')[0]))).toEqual([
      3,
      4,
    ])

    const replies = await chat({
      titan,
      args: [
        '--kinds',
        'agent',
      ],
    })
    expect(replies.lines).toHaveLength(3)
    expect(words({ output: replies })[1]).toBe(long)
    const saved = readFileSync(
      chatLogPath({ dir: chatDir({ titanId: titan.id }) }),
      'utf8',
    )
      .trim()
      .split('\n')
      .map(line => JSON.parse(line))

    for (const text of [
      question,
      long,
    ]) {
      const message = saved.find(line => line.text === text)
      expect.assert(message)
      expect(message.full).toBeUndefined()
    }

    page.close()
  },
)

test(
  'opening a conversation with two finished turns logs each question beside its reply',
  async () => {
    const titan = await othrys.titan()
    await converse({
      titan,
      turns: [
        {
          text: 'Which color?',
          reply: 'Green.',
        },
        {
          text: 'Which size?',
          reply: 'Large.',
        },
      ],
    })
    await othrys.restart({ restored: titan })
    expect((await chat({ titan })).lines).toEqual([])
    const page = await titan.page()
    await page.send({
      name: 'thread',
      args: ['$titan'],
    })
    await until({
      what: 'both turns to reach the log',
      check: async () => (await chat({ titan })).lines.length >= 4,
    })
    expect(words({ output: await chat({ titan }) })).toEqual([
      expect.stringContaining('Which color?'),
      expect.stringContaining('Green.'),
      expect.stringContaining('Which size?'),
      expect.stringContaining('Large.'),
    ])
    page.close()
  },
)

test(
  'a notice saved after a later owner message still reaches the chat log',
  async () => {
    const titan = await othrys.titan()
    await converse({
      titan,
      turns: [
        {
          text: 'Is the copy gone?',
          reply: 'Checking.',
        },
      ],
    })
    const state = () => loadTitan({ titanId: titan.id }).state
    await captureCurrentChat({
      titanId: titan.id,
      state,
    })
    const owner = state().titanMessages?.find(message => message.text === 'Is the copy gone?')
    expect.assert(owner)
    const notice = {
      ...owner,
      id: 'late-notice',
      actor: 'othrys',
      text: 'The copy was kept.',
      at: new Date(Date.parse(owner.at) - 600).toISOString(),
    }
    await captureCurrentChat({
      titanId: titan.id,
      state: () => {
        const current = state()

        return {
          ...current,
          titanMessages: [
            ...current.titanMessages ?? [],
            notice,
          ],
        }
      },
    })

    expect(words({ output: await chat({ titan }) })).toContain('The copy was kept.')
  },
)

test(
  'an import cut off after reading the owner\'s messages reads them again, so each question stays beside its reply',
  async () => {
    const titan = await othrys.titan()
    const migration = await prepareChatMigration({ titanId: titan.id })
    const interrupted = JSON.parse(readFileSync(
      migration.progressPath,
      'utf8',
    )) as Record<string, unknown>
    delete interrupted.committed
    await converse({
      titan,
      turns: [
        {
          text: 'Which color?',
          reply: 'Green.',
        },
        {
          text: 'Which size?',
          reply: 'Large.',
        },
      ],
    })
    await othrys.restart({
      restored: titan,
      whileStopped: () => writeFileSync(
        migration.progressPath,
        JSON.stringify(interrupted),
      ),
    })
    await backfillChat({
      titanId: titan.id,
      state: () => loadTitan({ titanId: titan.id }).state,
    })

    expect(words({ output: await chat({ titan }) })).toEqual([
      expect.stringContaining('Which color?'),
      expect.stringContaining('Green.'),
      expect.stringContaining('Which size?'),
      expect.stringContaining('Large.'),
    ])
  },
)

test.each([
  { priorRecovery: false },
  { priorRecovery: true },
])(
  'a restart recovers an unseen reply once after its owner and a later page were logged (prior recovery: $priorRecovery)',
  async ({ priorRecovery }) => {
    const titan = await othrys.titan()
    const migration = await prepareChatMigration({ titanId: titan.id })
    const liveSession = await converse({
      titan,
      turns: [
        {
          text: 'while watching',
          reply: 'seen live',
        },
      ],
    })
    await captureCurrentChat({
      titanId: titan.id,
      state: () => loadTitan({ titanId: titan.id }).state,
    })
    expect(readChat({ titanId: titan.id }).lines).toHaveLength(2)
    const saved = readFileSync(chatLogPath({ dir: chatDir({ titanId: titan.id }) }))

    if (priorRecovery) {
      await othrys.restart({ restored: titan })
      await until({
        what: 'the prior chat recovery to finish',
        check: migration.recoveryReady,
      })
    }

    const unseen = 'while nobody looked'
    othrys.claude.plan({
      titan: titan.id,
      text: unseen,
      reply: 'unseen reply',
    })
    const session = priorRecovery ? await titan.chat({ text: unseen }) : liveSession

    if (!priorRecovery) {
      await titan.owner({
        args: [
          'titan',
          'send',
          '--text',
          unseen,
        ],
      })
    }

    await until({
      what: 'Titan to answer with no screen open',
      check: () => session.answered === (priorRecovery ? 1 : 2),
    })
    const owner = eventEntries({
      events: [
        ...scanEvents({
          titanId: titan.id,
          types: ['titan.message'],
        }),
      ],
    }).filter(entry => entry.kind === 'owner' && entry.text === unseen)
    expect(owner).toHaveLength(1)
    const threeHoursLater = new Date(Date.now() + 3 * 3_600_000)
    let before: string[] = []

    await othrys.restart({
      restored: titan,
      whileStopped: async () => {
        writeFileSync(
          chatLogPath({ dir: chatDir({ titanId: titan.id }) }),
          saved,
        )
        await appendChat({
          dir: chatDir({ titanId: titan.id }),
          entries: [
            ...owner,
            {
              id: 'later-page',
              at: threeHoursLater.toISOString(),
              kind: 'milestone',
              text: 'A later page',
            },
          ],
        })
        const lines = readChat({ titanId: titan.id }).lines
        before = lines.map(line => line.id)
        expect(before).toHaveLength(4)
        expect(lines.some(line => line.text.includes('unseen reply'))).toBe(false)
      },
    })
    await until({
      what: 'the catch-up to add the unseen turn',
      check: async () => ((await chat({ titan })).lines ?? []).length >= 5,
    })

    const after = words({ output: await chat({ titan }) })
    expect(readChat({ titanId: titan.id }).lines.map(line => line.id).slice(
      0,
      before.length,
    )).toEqual(before)
    expect(after).toHaveLength(5)
    expect(after).toEqual(expect.arrayContaining([
      expect.stringContaining('while watching'),
      expect.stringContaining('seen live'),
      expect.stringContaining('A later page'),
      expect.stringContaining('while nobody looked'),
      expect.stringContaining('unseen reply'),
    ]))
  },
)

test(
  'tool notes keep their first line and expand at byte offsets after multibyte output',
  async () => {
    const titan = await othrys.titan()
    const at = '2026-01-01T00:00:00.000Z'
    const note = `Read: ${'a'.repeat(140_000)}`
    const result = `${note}\nsecond line`
    await appendChat({
      dir: chatDir({ titanId: titan.id }),
      entries: [
        {
          id: 'tool-1',
          kind: 'tool',
          at,
          text: 'Search: café\nfound',
        },
        {
          id: 'tool-2',
          kind: 'tool',
          at,
          text: result,
        },
        {
          id: 'milestone-1',
          kind: 'milestone',
          at,
          text: 'Review\r\nfinished',
        },
      ],
    })
    const page = await chat({
      titan,
      args: [
        '--kinds',
        'tool',
      ],
    })
    const pointer = /\[full: (\S+)\]/.exec(page.lines[1])?.[1]
    expect.assert(pointer)
    expect(words({ output: page })).toEqual([
      expect.stringMatching(/^Search: café \[full: \S+\]$/),
      expect.stringMatching(/^Read: a+… \[full: \S+\]$/),
    ])
    expect((await chat({
      titan,
      args: [
        '--expand',
        pointer,
      ],
    })).text).toBe(result)
    const truncatedPointer = pointer.replace(
      /\+\d+$/,
      '+1',
    )
    expect((await titan.ownerRefused({
      args: [
        'titan',
        'chat',
        '--expand',
        truncatedPointer,
      ],
    })).error).toContain('does not name chat text')
    const next = await chat({
      titan,
      args: [
        '--after',
        '2',
      ],
    })
    expect(words({ output: next })).toEqual(['Review finished'])
    const lastTool = await chat({
      titan,
      args: [
        '--after',
        '1',
        '--limit',
        '1',
        '--kinds',
        'tool',
      ],
    })
    expect(words({ output: page })[1].length).toBeLessThan(500)
    expect(words({ output: lastTool })).toEqual([words({ output: page })[1]])
    expect(lastTool.newer).toBeUndefined()
  },
)

test(
  'replaying a complete last record without its newline makes it visible to forward paging exactly once',
  async () => {
    const titan = await othrys.titan()
    const directory = join(
      othrysHome(),
      'titans',
      titan.id,
      'chat',
    )
    mkdirSync(
      directory,
      { recursive: true },
    )
    const entry = {
      id: 'last-reply',
      at: '2026-01-01T00:00:00.000Z',
      kind: 'agent' as const,
      text: 'Saved reply',
    }
    writeFileSync(
      join(
        directory,
        'chat.log',
      ),
      [
        JSON.stringify({
          n: 1,
          id: 'question',
          at: entry.at,
          kind: 'owner',
          text: 'Any update?',
        }),
        JSON.stringify({
          n: 2,
          ...entry,
        }),
      ].join('\n'),
    )
    const beforeReplay = await chat({
      titan,
      args: [
        '--after',
        '1',
      ],
    })
    expect(words({ output: beforeReplay })).toEqual(['Saved reply'])
    await appendChat({
      dir: chatDir({ titanId: titan.id }),
      entries: [entry],
    })
    const page = await chat({
      titan,
      args: [
        '--after',
        '1',
      ],
    })
    expect(words({ output: page })).toEqual(['Saved reply'])
  },
)

test(
  'a chat log that does not exist yet reads as empty, and a made-up pointer is refused',
  async () => {
    const titan = await othrys.titan()
    expect((await chat({ titan })).lines).toEqual([])
    expect((await titan.ownerRefused({
      args: [
        'titan',
        'chat',
        '--before',
        '3',
        '--after',
        '1',
      ],
    })).error).toContain('not both')
    expect((await titan.ownerRefused({
      args: [
        'titan',
        'chat',
        '--kinds',
        'agent,unknown',
      ],
    })).error).toContain('--kinds')
    expect((await titan.ownerRefused({
      args: [
        'titan',
        'chat',
        '--expand',
        'nonsense',
      ],
    })).error).toContain('pointer')
  },
)

async function prepareChatMigration({ titanId }: { titanId: string }) {
  await until({
    what: 'the initial empty chat import to finish',
    check: () => chatRowsReady({ titanId }),
  })
  const folder = chatDir({ titanId })
  const progressPath = join(
    folder,
    'backfill.json',
  )
  const recoveredPath = join(
    folder,
    'recovered.json',
  )

  return {
    progressPath,
    recoveredPath,
    resetBackfill() {
      rmSync(progressPath)
      rmSync(
        recoveredPath,
        { force: true },
      )
    },
    recoveryReady: () => chatRowsReady({ titanId }) && existsSync(recoveredPath),
  }
}

test(
  'a first start brings earlier turns into the log before the live ones, once, with matching counts',
  async () => {
    const titan = await othrys.titan()
    const migration = await prepareChatMigration({ titanId: titan.id })
    const session = await converse({
      titan,
      turns: [
        {
          text: 'asked before the log',
          reply: 'answered before the log',
        },
      ],
    })
    await appendRecords({
      session,
      records: [
        {
          type: 'user',
          content: 'A question from native history.',
        },
        {
          type: 'assistant',
          content: 'The native history answer.',
        },
      ],
    })
    const folder = session.env.CLAUDE_CONFIG_DIR
    expect.assert(folder)
    const original = transcriptPath({
      cwd: session.cwd,
      session: session.id,
      folder,
    })
    const moved = join(
      folder,
      'projects',
      'previous-project',
    )
    mkdirSync(
      moved,
      { recursive: true },
    )
    const relocated = join(
      moved,
      `${session.id}.jsonl`,
    )
    const discovering = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    const originalReaddir = fs.promises.readdir
    let paused = false
    const readdir = vi.spyOn(
      fs.promises,
      'readdir',
    // eslint-disable-next-line othrys/object-params -- readdir owns this callback signature.
    ).mockImplementation(async (...args) => {
      if (args[0] === join(
        folder,
        'projects',
      ) && !paused) {
        paused = true
        discovering.resolve()
        await resume.promise

        return []
      }

      return Reflect.apply(
        originalReaddir,
        fs.promises,
        args,
      )
    })
    syncBuiltinESMExports()

    try {
      await othrys.restart({
        restored: titan,
        whileStopped: () => {
          renameSync(
            original,
            relocated,
          )
          migration.resetBackfill()
        },
      })
      await discovering.promise
      expect(readdir).toHaveBeenCalledWith(join(
        folder,
        'projects',
      ))
      await othrys.restart({ restored: titan })
      const resuming = backfillChat({
        titanId: titan.id,
        state: () => loadTitan({ titanId: titan.id }).state,
      })
      resume.resolve()
      await resuming
      expect(chatRowsReady({ titanId: titan.id })).toBe(true)
    } finally {
      resume.resolve()
      readdir.mockRestore()
      syncBuiltinESMExports()
    }

    await until({
      what: 'the backfill to find the moved transcript',
      check: async () => migration.recoveryReady()
        && ((await chat({ titan })).lines ?? []).length === 4,
    })

    const progress = JSON.parse(readFileSync(
      migration.progressPath,
      'utf8',
    )) as {
      committed: {
        expected: number
        written: number
      }
      sources: Record<string, { entries: number }>
    }
    expect(progress.committed).toEqual({
      expected: 4,
      written: 4,
    })
    await othrys.restart({
      restored: titan,
      whileStopped: () => {
        renameSync(
          relocated,
          `${relocated}.expired`,
        )
        rmSync(chatLogPath({ dir: chatDir({ titanId: titan.id }) }))
        rmSync(migration.recoveredPath)
        writeFileSync(
          migration.progressPath,
          JSON.stringify({
            ...progress,
            committed: undefined,
          }),
        )
      },
    })
    await until({
      what: 'the interrupted backfill to recover the staged reply after its transcript expired',
      check: async () => migration.recoveryReady()
        && words({ output: await chat({ titan }) }).some(text => text.includes('answered before the log')),
    })
    renameSync(
      `${relocated}.expired`,
      original,
    )

    const page = await titan.page()
    await page.send({
      name: 'thread',
      args: ['$titan'],
    })
    othrys.claude.plan({
      titan: titan.id,
      text: 'asked after the log',
      reply: 'answered after the log',
    })
    const live = await titan.chat({ text: 'asked after the log' })
    await until({
      what: 'Titan to answer live',
      check: () => live.answered === 1,
    })
    await until({
      what: 'the live turn to reach the log',
      check: async () => ((await chat({ titan })).lines ?? []).length === 6,
    })
    page.close()

    expect(words({ output: await chat({ titan }) })).toEqual([
      expect.stringContaining('asked before the log'),
      expect.stringContaining('answered before the log'),
      'A question from native history.',
      'The native history answer.',
      expect.stringContaining('asked after the log'),
      expect.stringContaining('answered after the log'),
    ])
    const committed = readFileSync(
      migration.progressPath,
      'utf8',
    )
    await othrys.restart({ restored: titan })
    expect((await chat({ titan })).lines).toHaveLength(6)
    expect(readFileSync(
      migration.progressPath,
      'utf8',
    )).toBe(committed)
  },
)

test(
  'committing history puts it before the live lines in time order, drops repeats, keeps the old log and its long texts',
  async () => {
    const titan = await othrys.titan()
    const live = {
      id: 'live-1',
      at: '2026-03-01T00:00:00.000Z',
      kind: 'agent' as const,
      text: 'live reply',
    }
    const long = `old reply ${'x'.repeat(400)}`
    await appendChat({
      dir: chatDir({ titanId: titan.id }),
      entries: [live],
    })
    const file = join(
      othrysHome(),
      'titans',
      titan.id,
      'chat',
      'staged.jsonl',
    )
    await stageChat({
      dir: chatDir({ titanId: titan.id }),
      file,
      entries: [
        {
          id: 'old-2',
          at: '2026-02-02T00:00:00.000Z',
          kind: 'agent',
          text: long,
        },
        {
          id: 'old-1',
          at: '2026-02-01T00:00:00.000Z',
          kind: 'owner',
          text: 'old question',
        },
        live,
      ],
    })

    const result = await commitHistory({
      dir: chatDir({ titanId: titan.id }),
      staged: [file],
    })
    expect(result).toEqual({
      expected: 3,
      written: 3,
    })

    const log = await chat({ titan })
    expect(log.lines.map((line: string) => line.split(' ')[0])).toEqual([
      '1',
      '2',
      '3',
    ])
    expect(words({ output: log }).map((text: string) => text.slice(
      0,
      12,
    ))).toEqual([
      'old question',
      'old reply xx',
      'live reply',
    ])
    const backup = `${chatLogPath({ dir: chatDir({ titanId: titan.id }) })}.before-backfill`
    expect(existsSync(backup)).toBe(true)
    expect(JSON.parse(readFileSync(
      backup,
      'utf8',
    ))).toEqual({
      ...live,
      n: 1,
    })
    expect(words({ output: log })[1]).toBe(long)
  },
)

test(
  'history import lets queued owner work run before it finishes merging the saved rows',
  async () => {
    const titan = await othrys.titan()
    const file = join(
      chatDir({ titanId: titan.id }),
      'yielding-history.jsonl',
    )
    const entries: ChatInput[] = Array.from(
      { length: 1000 },
      (
        _,
        index,
      ) => ({
        id: `yielding-${index}`,
        at: '2026-03-01T00:00:00.000Z',
        kind: 'agent',
        text: `Saved reply ${index} ${'x'.repeat(1024)}`,
      }),
    )
    await stageChat({
      dir: chatDir({ titanId: titan.id }),
      file,
      entries,
    })
    let ownerWorkRan = false
    let merged = 0
    let rowsWhenOwnerRan = 0
    const result = await commitHistory({
      dir: chatDir({ titanId: titan.id }),
      staged: [file],
      restoreLine: ({ line }) => {
        merged++

        if (merged === 1) {
          setImmediate(() => {
            ownerWorkRan = true
            rowsWhenOwnerRan = merged
          })
        }

        return line
      },
    })
    expect(ownerWorkRan).toBe(true)
    expect(rowsWhenOwnerRan).toBeLessThan(entries.length)
    expect(result).toEqual({
      expected: 1000,
      written: 1000,
    })
    expect(readChat({ titanId: titan.id }).lines.at(-1)?.text).toBe(entries[999].text)
  },
)

test(
  'a missing transcript is listed as unavailable and the owner message still imports',
  async () => {
    const titan = await othrys.titan()
    const migration = await prepareChatMigration({ titanId: titan.id })
    const session = await converse({
      titan,
      turns: [
        {
          text: 'saved owner message',
          reply: 'expired reply',
        },
      ],
    })
    const folder = session.env.CLAUDE_CONFIG_DIR
    expect.assert(folder)
    await othrys.restart({
      restored: titan,
      whileStopped: () => {
        rmSync(transcriptPath({
          cwd: session.cwd,
          session: session.id,
          folder,
        }))
        migration.resetBackfill()
      },
    })
    await until({
      what: 'the owner message to import without its transcript',
      check: async () => migration.recoveryReady()
        && words({ output: await chat({ titan }) }).includes('saved owner message'),
    })
    const progress = JSON.parse(readFileSync(
      migration.progressPath,
      'utf8',
    )) as { sources: Record<string, { unavailable?: string }> }

    expect(Object.entries(progress.sources)).toContainEqual([
      expect.stringContaining(session.id),
      expect.objectContaining({ unavailable: expect.any(String) }),
    ])
    expect(words({ output: await chat({ titan }) })).toEqual(['saved owner message'])
  },
)

test(
  'concurrent stages keep distinct full texts in the same monthly output file',
  async () => {
    const titan = await othrys.titan()
    const titanId = titan.id
    const replies = [
      'a'.repeat(401) + '\noutput',
      'b'.repeat(402) + '\noutput',
    ]
    const staged = replies.map((
      _,
      index,
    ) => join(
      chatDir({ titanId }),
      `history-${index}.jsonl`,
    ))

    await Promise.all(staged.map((
      file,
      index,
    ) => stageChat({
      dir: chatDir({ titanId }),
      file,
      entries: [
        {
          id: `entry-${index}`,
          at: `2026-02-0${index + 1}T00:00:00.000Z`,
          kind: 'tool',
          text: replies[index],
        },
      ],
    })))
    await commitHistory({
      dir: chatDir({ titanId }),
      staged,
    })

    const page = await chat({ titan })
    expect(page.lines).toHaveLength(2)

    for (const [
      index,
      text,
    ] of replies.entries()) {
      const pointer = /\[full: (\S+)\]/.exec(page.lines[index])?.[1]
      expect.assert(pointer)
      expect((await chat({
        titan,
        args: [
          '--expand',
          pointer,
        ],
      })).text).toBe(text)
    }
  },
)

const shownRows = ({
  titanId,
  fromTranscript,
}: {
  titanId: string
  fromTranscript: boolean
}) => {
  const { state } = loadTitan({ titanId })
  const card = state.cards[TITAN_CARD]
  expect.assert(card)
  const page = readThread({
    titanId,
    state,
    card,
    fromTranscript,
  })
  const view = titanThreadView({
    state,
    page,
    tools: true,
    thinking: false,
  })

  const { conversation } = wireThread({
    page: view,
    tools: true,
    thinking: false,
  })

  expect.assert(conversation)

  return {
    rows: conversation.entries.map(entry => ({
      kind: entry.kind,
      role: entry.role,
      text: entry.text,
      at: entry.at,
    })),
    folds: conversation.folds,
    trailing: conversation.trailing,
  }
}

test(
  'with its transcript gone, Titan\'s page is built from the chat log and shows the rows the transcript gave',
  async () => {
    const longReply = `second answer ${'long '.repeat(300)}`
    const titan = await othrys.titan()
    const page = await titan.page()
    await page.send({
      name: 'thread',
      args: ['$titan'],
    })
    const session = await converse({
      titan,
      waitForLoggedTurn: true,
      turns: [
        {
          text: 'first question',
          reply: 'first answer',
        },
        {
          text: 'second question',
          reply: longReply,
        },
      ],
    })
    await appendToolCalls({
      session,
      tools: 2,
    })
    await until({
      what: 'the tool notes to reach the log',
      check: async () => ((await chat({
        titan,
        args: [
          '--kinds',
          'tool',
        ],
      })).lines ?? []).length >= 4,
    })
    page.close()

    const expected = shownRows({
      titanId: titan.id,
      fromTranscript: true,
    })
    expect(expected.rows.length).toBeGreaterThanOrEqual(4)
    expect(expected.rows.map(row => row.text.trim())).toEqual(expect.arrayContaining([
      'first question',
      'first answer',
      'second question',
      longReply.trim(),
    ]))
    expect(JSON.stringify(expected)).toContain('echo')

    const path = transcriptPath({
      cwd: session.cwd,
      session: session.id,
      folder: session.env.CLAUDE_CONFIG_DIR,
    })
    renameSync(
      path,
      `${path}.deleted`,
    )
    expect(shownRows({
      titanId: titan.id,
      fromTranscript: false,
    })).toEqual(expected)
  },
)

test(
  'Titan reads an earlier reply from the log and the current reply from its transcript',
  async () => {
    const titan = await othrys.titan()
    const titanId = titan.id
    const earlier = 'claude-code:expired'
    await appendChat({
      dir: chatDir({ titanId }),
      entries: [
        {
          id: 'earlier-reply',
          kind: 'agent',
          at: '2020-01-01T00:00:00.000Z',
          text: 'earlier answer',
          src: {
            session: earlier,
            offset: 0,
            role: 'assistant',
            reference: 'earlier-reply',
          },
        },
      ],
    })
    await converse({
      titan,
      turns: [
        {
          text: 'current question',
          reply: 'current answer',
        },
      ],
    })
    const { state } = loadTitan({ titanId })
    const card = state.cards[TITAN_CARD]
    expect.assert(card)
    state.titanSessions = [
      earlier,
      ...state.titanSessions ?? [],
    ]
    state.sessions = {
      ...state.sessions,
      [earlier]: {
        id: earlier,
        agent: {
          provider: 'claude-code',
          sessionId: 'expired',
          transcriptPath: join(
            chatDir({ titanId }),
            'expired.jsonl',
          ),
        },
        originCardId: TITAN_CARD,
        taskId: null,
        attention: [],
        sourceRefs: [],
      },
    }
    const socket = await titan.page()
    await socket.send({
      name: 'thread',
      args: [TITAN_CARD],
    })
    socket.close()
    const page = readThread({
      titanId,
      state,
      card,
    })
    expect(page.entries.filter(entry => entry.role.startsWith('assistant')).map(entry => entry.text.trim())).toEqual([
      'earlier answer',
      'current answer',
    ])
  },
)

function pagedRows({
  titanId,
  fromTranscript,
  restoreAfterFirstPage,
}: {
  titanId: string
  fromTranscript: boolean
  restoreAfterFirstPage?: string
}) {
  const { state } = loadTitan({ titanId })
  const card = state.cards[TITAN_CARD]
  expect.assert(card)
  const rows: Pick<ThreadEntry, 'role' | 'text' | 'session' | 'reference'>[] = []
  let before: string | undefined
  let pages = 0

  do {
    const page = readThread({
      titanId,
      state,
      card,
      before,
      fromTranscript,
    })
    const { conversation } = titanThreadView({
      state,
      page,
      tools: true,
      thinking: false,
    })

    rows.unshift(...conversation.entries.map(entry => ({
      role: entry.role,
      text: entry.text,
      session: entry.session,
      reference: entry.reference,
    })))
    before = page.older
    pages++

    if (pages === 1 && restoreAfterFirstPage) {
      expect(before).toMatch(/^n(?:\d+\.)?L\d+;/)
      renameSync(
        `${restoreAfterFirstPage}.deleted`,
        restoreAfterFirstPage,
      )
    }
  } while (before && pages < 50)

  expect(before).toBeUndefined()

  return {
    rows,
    pages,
  }
}

test(
  'older pages come from the log with the same rows as from the transcript, and still do once the transcript is gone',
  async () => {
    const titan = await othrys.titan()
    const session = await converse({
      titan,
      turns: Array.from(
        { length: 26 },
        (
          _,
          turn,
        ) => ({
          text: `question ${turn}`,
          reply: `answer ${turn} ${'detail '.repeat(4000)}`,
        }),
      ),
    })

    const progress = join(
      chatDir({ titanId: titan.id }),
      'backfill.json',
    )
    rmSync(
      progress,
      { force: true },
    )
    await othrys.restart({ restored: titan })
    await until({
      what: 'the first import to finish',
      check: () => chatRowsReady({ titanId: titan.id }),
    })
    const logPath = chatLogPath({ dir: chatDir({ titanId: titan.id }) })
    const oldLines = readFileSync(
      logPath,
      'utf8',
    ).trimEnd()
      .split('\n')
      .map(text => {
        const line = JSON.parse(text) as { src?: unknown }
        delete line.src

        return JSON.stringify(line)
      })
    writeFileSync(
      logPath,
      `${oldLines.join('\n')}\n`,
    )
    writeFileSync(
      progress,
      JSON.stringify({
        version: 1,
        sources: {},
        committed: {
          expected: oldLines.length,
          written: oldLines.length,
        },
      }),
    )
    await othrys.restart({ restored: titan })
    await until({
      what: 'the backfill to bring the history in',
      check: () => chatRowsReady({ titanId: titan.id }),
    })

    const withTranscript = pagedRows({
      titanId: titan.id,
      fromTranscript: false,
    })
    const fromTranscript = pagedRows({
      titanId: titan.id,
      fromTranscript: true,
    })
    expect(withTranscript.pages).toBeGreaterThan(1)
    expect(withTranscript.rows).toEqual(fromTranscript.rows)

    const path = transcriptPath({
      cwd: session.cwd,
      session: session.id,
      folder: session.env.CLAUDE_CONFIG_DIR,
    })
    renameSync(
      path,
      `${path}.deleted`,
    )
    const afterDeletion = pagedRows({
      titanId: titan.id,
      fromTranscript: false,
    })
    expect(afterDeletion.pages).toBeGreaterThan(1)
    expect(afterDeletion.rows).toEqual(fromTranscript.rows)
    expect(pagedRows({
      titanId: titan.id,
      fromTranscript: false,
      restoreAfterFirstPage: path,
    }).rows).toEqual(fromTranscript.rows)
  },
)

test(
  'paging back across a transcript that vanishes between two page requests still shows every session in order',
  async () => {
    const titan = await othrys.titan()
    const titanId = titan.id
    await prepareChatMigration({ titanId })
    const sessions = [
      'claude-code:older',
      'claude-code:middle',
    ]
    const rowsPerSession = 8
    const maximumPages = 50
    const oldestOffsets: number[] = []
    const files = sessions.map(session => join(
      chatDir({ titanId }),
      `${session.split(':')[1]}.jsonl`,
    ))

    for (const [
      index,
      session,
    ] of sessions.entries()) {
      const label = session.split(':')[1]
      let offset = 0
      const records: string[] = []
      const entries: ChatInput[] = []

      for (let row = 0; row < rowsPerSession; row++) {
        if (label === 'older') {
          oldestOffsets.push(offset)
        }

        const text = `${label} ${row} ${'detail '.repeat(4000)}`
        const record = JSON.stringify({
          type: 'assistant',
          uuid: `${label}-${row}`,
          timestamp: `2020-01-0${index + 1}T00:00:0${row}.000Z`,
          message: {
            id: `msg_${label}_${row}`,
            role: 'assistant',
            content: [
              {
                type: 'text',
                text,
              },
            ],
          },
        })
        entries.push({
          id: `${label}-${row}`,
          kind: 'agent',
          at: `2020-01-0${index + 1}T00:00:0${row}.000Z`,
          text,
          src: {
            session,
            offset,
            role: 'assistant',
            reference: `${label}-${row}`,
          },
        })
        records.push(record)
        offset += Buffer.byteLength(record) + 1
      }

      writeFileSync(
        files[index]!,
        `${records.join('\n')}\n`,
      )
      await appendChat({
        dir: chatDir({ titanId }),
        entries,
      })
    }

    await converse({
      titan,
      waitForLoggedTurn: true,
      turns: [
        {
          text: 'current question',
          reply: 'current answer',
        },
      ],
    })

    const prepare = ({ state }: { state: ReturnType<typeof loadTitan>['state'] }) => {
      state.titanSessions = [
        ...sessions,
        ...state.titanSessions ?? [],
      ]
      state.sessions = {
        ...state.sessions,
        ...Object.fromEntries(sessions.map((
          session,
          index,
        ) => [
          session,
          {
            id: session,
            agent: {
              provider: 'claude-code' as const,
              sessionId: session.split(':')[1]!,
              transcriptPath: files[index]!,
            },
            originCardId: TITAN_CARD,
            taskId: null,
            attention: [],
            sourceRefs: [],
          },
        ])),
      }
    }

    const expected = sessions.flatMap(session => Array.from(
      { length: rowsPerSession },
      (
        _,
        row,
      ) => `${session.split(':')[1]} ${row}`,
    ))

    const { state } = loadTitan({ titanId })
    prepare({ state })
    const card = state.cards[TITAN_CARD]
    expect.assert(card)
    const rows: string[] = []
    let before: string | undefined
    let pages = 0

    do {
      const page = readThread({
        titanId,
        state,
        card,
        before,
        fromTranscript: pages === 0,
      })
      rows.unshift(...page.entries.map(entry => entry.text))
      before = page.older
      pages++

      if (pages === 1) {
        renameSync(
          files[1]!,
          `${files[1]}.deleted`,
        )
      }
    } while (before && pages < maximumPages)

    expect(before).toBeUndefined()
    expect(rows.flatMap(text => /^(older|middle) \d+/.exec(text)?.[0] ?? [])).toEqual(expected)
    expect(rows.filter(text => text.trim() === 'current answer')).toHaveLength(1)
    expect(rows.at(-1)?.trim()).toBe('current answer')

    renameSync(
      files[0]!,
      `${files[0]}.deleted`,
    )

    for (const row of [
      0,
      1,
    ]) {
      const resumed = readThread({
        titanId,
        state,
        card,
        before: `n0.${oldestOffsets[row]}:0;r`,
      })
      expect(resumed.entries.flatMap(entry => /^(older|middle) \d+/.exec(entry.text)?.[0] ?? [])).toEqual(
        expected.slice(
          0,
          row,
        ),
      )
      expect(resumed.older).toBeUndefined()
    }
  },
)

test.each([
  {
    oversized: false,
    interrupted: false,
    numbers: [
      '16000',
      '16001',
    ],
  },
  {
    oversized: true,
    interrupted: false,
    numbers: [
      '15999',
      '16000',
      '16001',
    ],
  },
  {
    oversized: true,
    interrupted: true,
    numbers: [
      '15999',
      '16000',
      '16001',
    ],
  },
])(
  'appending to a long log keeps numbering and skips a recent repeat (oversized last line: $oversized, interrupted append: $interrupted)',
  async ({
    oversized,
    interrupted,
    numbers,
  }) => {
    const titan = await othrys.titan()
    const directory = join(
      othrysHome(),
      'titans',
      titan.id,
      'chat',
    )
    mkdirSync(
      directory,
      { recursive: true },
    )
    const padding = 'x'.repeat(280)
    const largeTool = oversized ? 'x'.repeat(5 * 1024 * 1024) : undefined
    const lines = Array.from(
      { length: 16000 },
      (
        _,
        index,
      ) => JSON.stringify({
        n: index + 1,
        id: `old-${index}`,
        at: '2026-01-01T00:00:00.000Z',
        kind: oversized && index === 15999 ? 'tool' : 'agent',
        text: index === 15999 ? largeTool ?? padding : padding,
      }),
    )
    writeFileSync(
      join(
        directory,
        'chat.log',
      ),
      `${lines.join('\n')}\n${interrupted ? '{"n":16001,' : ''}`,
    )

    await appendChat({
      dir: chatDir({ titanId: titan.id }),
      entries: [
        {
          id: 'old-15999',
          at: '2026-01-01T00:00:00.000Z',
          kind: 'agent',
          text: 'a repeat of a recent entry',
        },
        {
          id: 'older-than-the-window',
          at: '2025-01-01T00:00:00.000Z',
          kind: 'agent',
          text: 'an entry from before the ids the writer read',
        },
        {
          id: 'new-one',
          at: '2026-01-02T00:00:00.000Z',
          kind: 'agent',
          text: 'a new entry',
        },
      ],
    })

    const page = await chat({
      titan,
      args: [
        '--limit',
        '2',
      ],
    })
    expect(page.lines.map((line: string) => line.split(' ')[0])).toEqual(numbers)
    expect(words({ output: page }).at(-1)).toBe('a new entry')
  },
)

test(
  'lines saved before they kept their source still show their text once the transcript is gone',
  async () => {
    const longReply = `old reply ${'detail '.repeat(80)}end`
    const titan = await othrys.titan()
    const page = await titan.page()
    await page.send({
      name: 'thread',
      args: ['$titan'],
    })
    const session = await converse({
      titan,
      waitForLoggedTurn: true,
      turns: [
        {
          text: 'an old question',
          reply: 'an old answer saved without its source',
        },
        {
          text: 'another old question',
          reply: longReply,
        },
      ],
    })
    page.close()

    const path = chatLogPath({ dir: chatDir({ titanId: titan.id }) })
    writeFileSync(
      path,
      readFileSync(
        path,
        'utf8',
      ).split('\n')
        .filter(Boolean)
        .map(text => {
          const line = JSON.parse(text) as { src?: unknown }

          delete line.src

          return JSON.stringify(line)
        })
        .join('\n') + '\n',
    )
    const transcript = transcriptPath({
      cwd: session.cwd,
      session: session.id,
      folder: session.env.CLAUDE_CONFIG_DIR,
    })
    renameSync(
      transcript,
      `${transcript}.deleted`,
    )

    const texts = shownRows({
      titanId: titan.id,
      fromTranscript: false,
    }).rows.map(row => row.text)
    expect(texts).toContain('an old answer saved without its source')
    expect(texts).toContain(longReply)
  },
)

test(
  'a page the log started keeps paging in the log once the view shows thinking traces',
  async () => {
    const titan = await othrys.titan()
    const page = await titan.page()
    await page.send({
      name: 'thread',
      args: ['$titan'],
    })
    const session = await converse({
      titan,
      waitForLoggedTurn: true,
      turns: [
        {
          text: 'first question',
          reply: 'first answer',
        },
        {
          text: 'second question',
          reply: 'second answer',
        },
      ],
    })
    page.close()

    const transcript = transcriptPath({
      cwd: session.cwd,
      session: session.id,
      folder: session.env.CLAUDE_CONFIG_DIR,
    })
    renameSync(
      transcript,
      `${transcript}.deleted`,
    )
    const { state } = loadTitan({ titanId: titan.id })
    const card = state.cards[TITAN_CARD]
    expect.assert(card)
    const latest = readThread({
      titanId: titan.id,
      state,
      card,
      allTraces: true,
    })
    expect(latest.entries.map(entry => entry.text)).toContain('first answer')
    const replies = await chat({
      titan,
      args: [
        '--kinds',
        'agent',
      ],
    })
    expect.assert(replies.newer)
    const older = readThread({
      titanId: titan.id,
      state,
      card,
      before: `nL${replies.newer};r`,
      allTraces: true,
    })

    const texts = older.entries.map(entry => entry.text)
    expect(texts).toContain('first answer')
    expect(texts).not.toContain('second answer')

    mkdirSync(transcript)
    const reopened = await titan.page()

    try {
      const saved = await reopened.send({
        name: 'thread',
        args: [TITAN_CARD],
      }) as unknown as { thread: ThreadPage }
      expect(saved.thread.conversation?.entries.map(entry => entry.text)).toContain('second answer')
      expect(readThread({
        titanId: titan.id,
        state,
        card,
        allTraces: true,
      }).entries.map(entry => entry.text)).toContain('first answer')
    } finally {
      reopened.close()
      rmSync(
        transcript,
        { recursive: true },
      )
    }
  },
)

test(
  'rewriting history inlines saved messages even when their transcript is gone',
  async () => {
    const titan = await othrys.titan()
    const directory = chatDir({ titanId: titan.id })
    mkdirSync(
      join(
        directory,
        'outputs',
      ),
      { recursive: true },
    )
    const text = 'A preserved reply 🌍 '.repeat(50)
    const body = JSON.stringify(text)
    const at = '2026-01-01T00:00:00.000Z'
    const first = {
      n: 1,
      id: 'first',
      at,
      kind: 'agent',
      text: 'First reply',
    }
    const second = {
      n: 2,
      id: 'preserved',
      at,
      kind: 'agent',
      text: text.slice(
        0,
        300,
      ),
      full: `2026-01.log@0+${Buffer.byteLength(body)}`,
    }
    writeFileSync(
      chatLogPath({ dir: directory }),
      `${JSON.stringify(first)}\n${JSON.stringify(second)}\n`,
    )
    writeFileSync(
      join(
        directory,
        'backfill.json',
      ),
      JSON.stringify({
        version: 2,
        sources: {},
        committed: {
          expected: 2,
          written: 2,
        },
      }),
    )
    const history = {
      titanId: titan.id,
      state: () => loadTitan({ titanId: titan.id }).state,
    }
    const path = chatLogPath({ dir: directory })
    const original = readFileSync(
      path,
      'utf8',
    )
    await expect(backfillChat(history)).rejects.toThrow('No chat output file')
    expect(readFileSync(
      path,
      'utf8',
    )).toBe(original)
    expect(chatRowsReady({ titanId: titan.id })).toBe(false)
    const output = join(
      directory,
      'outputs',
      '2026-01.log',
    )
    writeFileSync(
      output,
      body.replace(
        'reply',
        'other',
      ) + '\n',
    )
    await expect(backfillChat(history)).rejects.toThrow('preserved')
    expect(readFileSync(
      path,
      'utf8',
    )).toBe(original)
    writeFileSync(
      output,
      body + '\n',
    )
    await backfillChat(history)
    expect(words({ output: await chat({ titan }) })).toEqual([
      first.text,
      text,
    ])
    const lines = readFileSync(
      path,
      'utf8',
    ).trim()
      .split('\n')
    const line = JSON.parse(lines[1])
    expect(line.full).toBeUndefined()
    expect(line.text).toBe(text)
  },
)

test(
  'history import restores a missing output blob from the recorded transcript',
  async () => {
    const titan = await othrys.titan()
    const page = await titan.page()
    await page.send({
      name: 'thread',
      args: ['$titan'],
    })
    const reply = `An answer ${'with details '.repeat(40)}complete.`
    await converse({
      titan,
      waitForLoggedTurn: true,
      turns: [
        {
          text: 'Restore this reply',
          reply,
        },
      ],
    })
    const directory = chatDir({ titanId: titan.id })
    const lines = readFileSync(
      chatLogPath({ dir: directory }),
      'utf8',
    ).trim()
      .split('\n')
      .map(text => JSON.parse(text))
    writeFileSync(
      chatLogPath({ dir: directory }),
      lines.map(line => JSON.stringify(line.kind === 'agent' ? {
        ...line,
        text: reply.slice(
          0,
          300,
        ),
        full: '2000-01.log@0+1000',
      } : line)).join('\n') + '\n',
    )
    writeFileSync(
      join(
        directory,
        'backfill.json',
      ),
      JSON.stringify({
        version: 2,
        sources: {},
        committed: {
          expected: 2,
          written: 2,
        },
      }),
    )
    await backfillChat({
      titanId: titan.id,
      state: () => loadTitan({ titanId: titan.id }).state,
    })
    expect(words({ output: await chat({ titan }) })).toEqual([
      'Restore this reply',
      reply,
    ])
    page.close()
  },
)

test(
  'log-backed tool rows open without output reads and load full details on demand',
  async () => {
    const titan = await othrys.titan()
    await titan.owner({
      args: [
        'view',
        'set',
        '--json',
        JSON.stringify({
          cardTraceOverrides: {
            [TITAN_CARD]: {
              tools: true,
              thinking: false,
            },
          },
        }),
      ],
    })
    const page = await titan.page()
    await page.send({
      name: 'thread',
      args: ['$titan'],
    })
    const session = await converse({
      titan,
      waitForLoggedTurn: true,
      turns: [
        {
          text: 'Inspect the file',
          reply: 'I will inspect it.',
        },
      ],
    })
    const detail = 'x'.repeat(500)
    await appendRecords({
      session,
      records: [
        {
          type: 'assistant',
          content: [
            {
              type: 'tool_use',
              id: 'toolu_file',
              name: 'Bash',
              input: {
                detail,
                command: 'printf first; printf second',
              },
            },
          ],
        },
        {
          type: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'toolu_file',
              content: 'first\rsecond\nthird',
            },
          ],
        },
      ],
    })
    await until({
      what: 'both tool rows in the log',
      check: async () => ((await chat({
        titan,
        args: [
          '--kinds',
          'tool',
        ],
      })).lines ?? []).length === 2,
    })
    const before = await page.send({
      name: 'thread',
      args: ['$titan'],
    }) as unknown as { thread: ThreadPage }
    expect(JSON.stringify(before.thread.conversation)).toContain('printf first; printf second')
    page.close()
    const lines = readFileSync(
      chatLogPath({ dir: chatDir({ titanId: titan.id }) }),
      'utf8',
    ).trim()
      .split('\n')
      .map(text => JSON.parse(text))
    const result = lines.find(line => line.kind === 'tool' && line.src?.role === 'tool')
    expect.assert(result?.full)
    expect(result.text).toBe('tool: first')
    const savedCall = lines.find(line => line.src?.role === 'Bash')
    expect.assert(savedCall?.full)
    const output = join(
      chatDir({ titanId: titan.id }),
      'outputs',
      result.full.split('@')[0],
    )
    renameSync(
      output,
      `${output}.held`,
    )
    const transcript = transcriptPath({
      cwd: session.cwd,
      session: session.id,
      folder: session.env.CLAUDE_CONFIG_DIR,
    })
    renameSync(
      transcript,
      `${transcript}.held`,
    )
    const reopened = await titan.page()
    const opened = await reopened.send({
      name: 'thread',
      args: [
        '$titan',
        `nL${lines.at(-1).n + 1};r`,
      ],
    }) as unknown as {
      type: string
      thread: ThreadPage
    }
    expect(opened.type).not.toBe('error')
    const conversation = opened.thread.conversation
    expect.assert(conversation)
    expect(JSON.stringify(opened.thread)).not.toContain(result.full)
    expect(JSON.stringify(opened.thread)).not.toContain(savedCall.full)
    const notes = [
      ...conversation.entries,
      ...Object.values(conversation.folds).flatMap(fold => fold.notes),
      ...Object.values(conversation.trailing).flat(),
    ]
    const call = notes.find(entry => entry.kind === 'tool' && entry.summary?.tool === 'Bash')
    expect.assert(call?.results)
    expect(call.summary).toMatchObject({
      tool: 'Bash',
      command: 'printf first; printf second',
    })
    expect(call.results).toHaveLength(1)
    renameSync(
      `${output}.held`,
      output,
    )
    const details = await reopened.send({
      name: 'thread',
      args: [
        '$titan',
        '--entry',
        call.id,
        ...call.results,
      ],
    }) as unknown as { texts: Record<string, string> }
    expect(JSON.parse(details.texts[call.id])).toEqual({
      detail,
      command: 'printf first; printf second',
    })
    expect(details.texts[call.results[0]]).toBe('first\rsecond\nthird')
    reopened.close()
  },
)

test(
  'the tool format upgrade preserves old output pointers and gives short results a pointer',
  async () => {
    const titan = await othrys.titan()
    await prepareChatMigration({ titanId: titan.id })
    const directory = chatDir({ titanId: titan.id })
    mkdirSync(
      join(
        directory,
        'outputs',
      ),
      { recursive: true },
    )
    const input = JSON.stringify(
      {
        command: 'echo legacy',
        detail: 'x'.repeat(500),
      },
      null,
      2,
    )
    const call = `Bash: ${input}`
    const body = JSON.stringify(call)
    const at = '2026-01-01T00:00:00.000Z'
    const lines = [
      {
        n: 1,
        id: 'old-call',
        at,
        kind: 'tool',
        text: 'Bash: {',
        full: `2026-01.log@0+${Buffer.byteLength(body)}`,
        src: {
          session: 'claude-code:gone',
          offset: 0,
          role: 'Bash',
          reference: 'old-call',
          call: 'old',
        },
      },
      {
        n: 2,
        id: 'old-result',
        at,
        kind: 'tool',
        text: 'tool: completed',
        src: {
          session: 'claude-code:gone',
          offset: 1,
          role: 'tool',
          reference: 'old-result',
          call: 'old',
        },
      },
      {
        n: 3,
        id: 'missing-call',
        at,
        kind: 'tool',
        text: 'Read: {',
        full: '2000-01.log@0+500',
        src: {
          session: 'claude-code:gone',
          offset: 2,
          role: 'Read',
          reference: 'missing-call',
          call: 'missing',
        },
      },
      {
        n: 4,
        id: 'after-tools',
        at,
        kind: 'agent',
        text: 'Finished',
      },
      {
        n: 5,
        id: 'empty-preview',
        at,
        kind: 'tool',
        text: 'Bash: ',
        full: '2000-01.log@500+100',
      },
      {
        n: 6,
        id: 'legacy-search',
        at,
        kind: 'tool',
        text: 'mcp__project-tools__search: {"query":"history"}',
      },
    ]
    writeFileSync(
      chatLogPath({ dir: directory }),
      lines.map(line => JSON.stringify(line)).join('\n') + '\n',
    )
    writeFileSync(
      join(
        directory,
        'outputs',
        '2026-01.log',
      ),
      body + '\n',
    )
    writeFileSync(
      join(
        directory,
        'backfill.json',
      ),
      JSON.stringify({
        version: 3,
        sources: {},
        committed: {
          expected: 6,
          written: 6,
        },
      }),
    )
    await backfillChat({
      titanId: titan.id,
      state: () => loadTitan({ titanId: titan.id }).state,
    })
    const migrated = readFileSync(
      chatLogPath({ dir: directory }),
      'utf8',
    ).trim()
      .split('\n')
      .map(text => JSON.parse(text))
    expect(migrated.map(line => line.id)).toEqual([
      'old-call',
      'old-result',
      'missing-call',
      'after-tools',
      'empty-preview',
      'legacy-search',
    ])
    expect(migrated[5].summary).toMatchObject({
      tool: 'mcp__project-tools__search',
      query: 'history',
    })
    const history = readLogRows({
      titanId: titan.id,
      enough: () => true,
    })
    expect(history.found.find(row => row.item.id === 'empty-preview')?.item.role).toBe('Bash')
    expect(chatRowsReady({ titanId: titan.id })).toBe(true)
    expect(migrated[2].summary).toMatchObject({ tool: 'Read' })
    expect(migrated[2].text).toBe('Read: {')
    expect(migrated[2].full).toBe('2000-01.log@0+500')
    expect(migrated[0].summary).toMatchObject({
      tool: 'Bash',
      command: 'echo legacy',
    })
    expect(migrated[0].full).toBe(lines[0].full)
    expect(migrated[0].text.length).toBeLessThanOrEqual(120)
    expect(migrated[1].full).toBeTypeOf('string')
    expect((await chat({
      titan,
      args: [
        '--expand',
        migrated[0].full,
      ],
    })).text).toBe(call)
    expect((await chat({
      titan,
      args: [
        '--expand',
        migrated[1].full,
      ],
    })).text).toBe('tool: completed')
  },
)

test.each([
  {
    staged: false,
    interrupted: false,
  },
  {
    staged: true,
    interrupted: false,
  },
  {
    staged: false,
    interrupted: true,
  },
])(
  'recreating a missing output file preserves old pointer refusal (staged: $staged, interrupted: $interrupted)',
  async ({
    staged,
    interrupted,
  }) => {
    const titan = await othrys.titan()
    await prepareChatMigration({ titanId: titan.id })
    const titanId = titan.id
    const at = '2020-02-01T00:00:00.000Z'
    const oldText = 'tool: same preview\nold result'
    const newText = 'tool: same preview\nnew result'
    const directory = join(
      chatDir({ titanId }),
      'backfill',
    )
    mkdirSync(
      directory,
      { recursive: true },
    )
    const oldStage = join(
      directory,
      'source-old.jsonl',
    )
    const newStage = join(
      directory,
      'source-new.jsonl',
    )
    const oldEntry = {
      id: 'old-output',
      at,
      kind: 'tool' as const,
      text: oldText,
    }
    const newEntry = {
      id: 'new-output',
      at,
      kind: 'tool' as const,
      text: newText,
    }

    if (staged) {
      await stageChat({
        dir: chatDir({ titanId }),
        file: oldStage,
        entries: [oldEntry],
      })
    } else {
      await appendChat({
        dir: chatDir({ titanId }),
        entries: [oldEntry],
      })
    }

    const oldFile = staged ? oldStage : chatLogPath({ dir: chatDir({ titanId }) })
    const oldLine = JSON.parse(readFileSync(
      oldFile,
      'utf8',
    ).trim()) as { full: string }
    expect(expandChat({
      titanId,
      pointer: oldLine.full,
    })).toBe(oldText)
    const output = join(
      chatDir({ titanId }),
      'outputs',
      '2020-02.log',
    )
    rmSync(output)

    if (interrupted) {
      writeFileSync(
        output,
        '',
      )
    }

    if (staged) {
      await stageChat({
        dir: chatDir({ titanId }),
        file: newStage,
        entries: [newEntry],
      })
      await commitHistory({
        dir: chatDir({ titanId }),
        staged: [
          oldStage,
          newStage,
        ],
      })
    } else {
      await appendChat({
        dir: chatDir({ titanId }),
        entries: [newEntry],
      })
    }

    const lines = readFileSync(
      chatLogPath({ dir: chatDir({ titanId }) }),
      'utf8',
    ).trim()
      .split('\n')
      .map(text => JSON.parse(text) as {
        id: string
        full: string
      })
    const newLine = lines.find(line => line.id === newEntry.id)
    expect.assert(newLine)
    expect(() => expandChat({
      titanId,
      pointer: oldLine.full,
    })).toThrow()
    expect(expandChat({
      titanId,
      pointer: newLine.full,
    })).toBe(newText)
  },
)

test(
  'chat log pages count 50 messages while tools and markers ride along in both directions',
  async () => {
    const titan = await othrys.titan()
    await prepareChatMigration({ titanId: titan.id })
    const entries: ChatInput[] = Array.from(
      { length: 115 },
      (
        _,
        index,
      ): ChatInput => ({
        id: `paged-message-${index}`,
        at: '2020-03-01T00:00:00.000Z',
        kind: index % 2 === 0 ? 'owner' : 'agent',
        text: `${index % 2 === 0 ? 'owner' : 'agent'} message ${index}`,
      }),
    )
    entries.splice(
      60,
      0,
      ...Array.from(
        { length: 600 },
        (
          _,
          index,
        ): ChatInput => ({
          id: `paged-tool-${index}`,
          at: '2020-03-01T00:00:00.000Z',
          kind: 'tool',
          text: `Bash: step ${index}`,
        }),
      ),
      {
        id: 'paged-marker',
        at: '2020-03-01T00:00:00.000Z',
        kind: 'milestone',
        text: 'Compacted within the task',
      },
    )
    entries.unshift({
      id: 'paged-head-marker',
      at: '2020-03-01T00:00:00.000Z',
      kind: 'milestone',
      text: 'Session started',
    })
    entries.push({
      id: 'paged-tail-marker',
      at: '2020-03-01T00:00:00.000Z',
      kind: 'milestone',
      text: 'Saved memory after the last reply',
    })
    await appendChat({
      dir: chatDir({ titanId: titan.id }),
      entries,
    })
    const socket = await titan.page()

    try {
      const first = await socket.send({
        name: 'thread',
        args: [TITAN_CARD],
      }) as unknown as { thread: ThreadPage }
      expect(first.thread.conversation?.entries.filter(entry => entry.kind === 'message')).toHaveLength(50)
      expect(first.thread.conversation?.entries.find(entry => entry.kind === 'message')?.text).toBe('agent message 65')
      expect.assert(first.thread.older)
      const second = await socket.send({
        name: 'thread',
        args: [
          TITAN_CARD,
          first.thread.older,
        ],
      }) as unknown as { thread: ThreadPage }
      expect(second.thread.conversation?.entries.filter(entry => entry.kind === 'message')).toHaveLength(100)
      expect(JSON.stringify(second.thread.conversation)).toContain('Compacted within the task')
      expect.assert(second.thread.older)
      const third = await socket.send({
        name: 'thread',
        args: [
          TITAN_CARD,
          second.thread.older,
        ],
      }) as unknown as { thread: ThreadPage }
      expect(third.thread.older).toBeUndefined()
      expect(third.thread.conversation?.entries.filter(entry => entry.kind === 'message').map(entry => entry.text))
        .toEqual(entries.filter(entry => entry.kind === 'owner' || entry.kind === 'agent').map(entry => entry.text))
    } finally {
      socket.close()
    }

    const messages = ({ lines = [] }: { lines?: string[] }) => words({
      output: {
        lines: lines.filter(line => /^\d+ \S+ (owner|agent) /.test(line)),
      },
    })
    const newest = await chat({ titan })
    expect(messages(newest)).toHaveLength(50)
    expect(messages(newest)[0]).toBe('agent message 65')
    expect(messages(newest).at(-1)).toBe('owner message 114')
    expect(words({ output: newest }).at(-1)).toBe('Saved memory after the last reply')
    const middle = await chat({
      titan,
      args: [
        '--before',
        String(newest.older),
      ],
    })
    expect(messages(middle)).toHaveLength(50)
    expect(messages(middle)[0]).toBe('agent message 15')
    expect(messages(middle).at(-1)).toBe('owner message 64')
    expect(middle.lines.filter((line: string) => line.includes(' tool '))).toHaveLength(600)
    expect(words({ output: middle })).toContain('Compacted within the task')
    const oldest = await chat({
      titan,
      args: [
        '--before',
        String(middle.older),
      ],
    })
    expect(messages(oldest)).toHaveLength(15)
    expect(messages(oldest)[0]).toBe('owner message 0')
    expect(messages(oldest).at(-1)).toBe('owner message 14')
    expect(oldest.older).toBeUndefined()
    const reverse = [
      ...oldest.lines,
      ...middle.lines,
      ...newest.lines,
    ]
    expect(reverse).toHaveLength(718)
    expect(new Set(reverse).size).toBe(718)
    const first = await chat({
      titan,
      args: [
        '--after',
        '0',
      ],
    })
    const second = await chat({
      titan,
      args: [
        '--after',
        String(first.newer),
      ],
    })
    const last = await chat({
      titan,
      args: [
        '--after',
        String(second.newer),
      ],
    })
    expect(messages(first)).toHaveLength(50)
    expect(messages(second)).toHaveLength(50)
    expect(messages(last)).toHaveLength(15)
    expect(last.newer).toBeUndefined()
    expect([
      ...first.lines,
      ...second.lines,
      ...last.lines,
    ]).toEqual(reverse)
    const whole = await chat({
      titan,
      args: [
        '--limit',
        '115',
      ],
    })
    expect(messages(whole)).toHaveLength(115)
    expect(whole.older).toBeUndefined()
    expect(whole.lines).toEqual(reverse)
    const wholeForward = await chat({
      titan,
      args: [
        '--after',
        '0',
        '--limit',
        '115',
      ],
    })
    expect(wholeForward.newer).toBeUndefined()
    expect(wholeForward.lines).toEqual(reverse)

    const throughTools = await chat({
      titan,
      args: [
        '--after',
        '0',
        '--limit',
        '60',
      ],
    })
    expect(String(throughTools.newer)).toBe('662')
    expect(words({ output: throughTools }).at(-1)).toBe('Compacted within the task')
    const backThroughTools = await chat({
      titan,
      args: [
        '--limit',
        '55',
      ],
    })
    expect(String(backThroughTools.older)).toBe('62')
    expect(backThroughTools.lines[0]).toMatch(/^62 \S+ tool /)

    for (const {
      kind,
      firstNumber,
      secondNumber,
      penultimateNumber,
      lastNumber,
    } of [
        {
          kind: 'tool',
          firstNumber: '62',
          secondNumber: '63',
          penultimateNumber: '660',
          lastNumber: '661',
        },
        {
          kind: 'milestone',
          firstNumber: '1',
          secondNumber: '662',
          penultimateNumber: '662',
          lastNumber: '718',
        },
      ]) {
      const back = await chat({
        titan,
        args: [
          '--limit',
          '1',
          '--kinds',
          kind,
        ],
      })
      expect(back.lines).toHaveLength(1)
      expect(back.older).toBeDefined()
      const backAgain = await chat({
        titan,
        args: [
          '--limit',
          '1',
          '--kinds',
          kind,
          '--before',
          String(back.older),
        ],
      })
      expect(backAgain.lines).toHaveLength(1)
      expect(backAgain.lines[0]).not.toBe(back.lines[0])
      const forward = await chat({
        titan,
        args: [
          '--limit',
          '1',
          '--kinds',
          kind,
          '--after',
          '0',
        ],
      })
      expect(forward.lines).toHaveLength(1)
      expect(forward.newer).toBeDefined()
      const forwardAgain = await chat({
        titan,
        args: [
          '--limit',
          '1',
          '--kinds',
          kind,
          '--after',
          String(forward.newer),
        ],
      })
      expect(forwardAgain.lines).toHaveLength(1)
      expect(forwardAgain.lines[0]).not.toBe(forward.lines[0])
      expect(back.lines[0].split(' ')[0]).toBe(lastNumber)
      expect(backAgain.lines[0].split(' ')[0]).toBe(penultimateNumber)
      expect(forward.lines[0].split(' ')[0]).toBe(firstNumber)
      expect(forwardAgain.lines[0].split(' ')[0]).toBe(secondNumber)
    }

    const beforeTools = reverse.find(line => line.endsWith('owner message 58'))?.split(' ')[0]
    expect.assert(beforeTools)
    const mixed = await chat({
      titan,
      args: [
        '--limit',
        '2',
        '--kinds',
        'owner,tool',
        '--after',
        beforeTools,
      ],
    })
    expect(messages(mixed)).toEqual([
      'owner message 60',
      'owner message 62',
    ])
    expect(mixed.lines.filter((line: string) => line.includes(' tool '))).toHaveLength(600)
  },
)

test(
  'restart recovers tool calls and results before the reply that advances the saved position',
  async () => {
    const titan = await othrys.titan()
    await prepareChatMigration({ titanId: titan.id })
    const session = await converse({
      titan,
      turns: [
        {
          text: 'Start the conversation.',
          reply: 'Ready.',
        },
      ],
    })
    const { state } = loadTitan({ titanId: titan.id })
    await captureCurrentChat({
      titanId: titan.id,
      state: () => state,
    })
    await appendToolCalls({
      session,
      tools: 1,
    })
    await appendRecords({
      session,
      records: [
        {
          type: 'assistant',
          content: 'Finished after the tool ran.',
        },
      ],
    })
    await othrys.restart({ restored: titan })
    await until({
      what: 'the reply after the tool to reach the log',
      check: () => readChat({ titanId: titan.id }).lines.some(line => line.text === 'Finished after the tool ran.'),
    })
    const tools = readChat({ titanId: titan.id }).lines.filter(line => line.kind === 'tool')
    expect(tools.map(line => line.src?.role)).toEqual([
      'Bash',
      'tool',
    ])
  },
)

test(
  'an open and live refresh use the saved full-text rows while the native transcript is still present',
  async () => {
    const titan = await othrys.titan()
    const socket = await titan.page()
    await socket.send({
      name: 'thread',
      args: [TITAN_CARD],
    })
    const session = await converse({
      titan,
      waitForLoggedTurn: true,
      turns: [
        {
          text: 'Which source supplies the page?',
          reply: 'Original native answer.',
        },
      ],
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--title',
        'Direct answer',
        '--key',
        'direct-answer',
      ],
    })
    await titan.as({ session }).run({
      args: [
        'send',
        '--task',
        'direct-answer',
        '--to-owner',
        '--text',
        'A direct Titan message.',
      ],
    })
    await socket.send({
      name: 'thread',
      args: [TITAN_CARD],
    })
    await titan.owner({
      args: [
        'titan',
        'send',
        '--actor',
        'titan',
        '--text',
        'An ordinary Titan answer.',
      ],
    })
    await titan.as({ session }).run({
      args: [
        'settings',
        'set',
        '--json',
        '{"fontSize":15}',
      ],
    })
    await socket.send({
      name: 'thread',
      args: [TITAN_CARD],
    })
    socket.close()
    await othrys.restart({
      restored: titan,
      whileStopped: () => {
        const path = chatLogPath({ dir: chatDir({ titanId: titan.id }) })
        const lines = readFileSync(
          path,
          'utf8',
        ).trimEnd()
          .split('\n')
          .map(text => {
            const line = JSON.parse(text)

            if (line.kind === 'agent' && line.text.trim() === 'Original native answer.') {
              line.text = 'Full answer from the saved chat line.'
            }

            return JSON.stringify(line)
          })
        writeFileSync(
          path,
          `${lines.join('\n')}\n`,
        )
      },
    })
    const received = createThreadReceiver()
    const reopened = await openPage({
      port: othrys.port(),
      titanId: titan.id,
      receive: ({ message }) => {
        received.receive({ message })
      },
    })

    try {
      const opened = await reopened.send({
        name: 'thread',
        args: [TITAN_CARD],
      }) as unknown as { thread: ThreadPage }
      expect(opened.thread.conversation?.entries.map(entry => entry.text)).toContain('Full answer from the saved chat line.')
      expect(opened.thread.conversation?.entries.map(entry => entry.text)).not.toContain('Original native answer.')
      expect(opened.thread.conversation?.entries.map(entry => entry.text)).toContain('A direct Titan message.')
      expect(opened.thread.conversation?.entries.map(entry => entry.text)).toContain('An ordinary Titan answer.')
      expect(opened.thread.conversation?.entries.find(entry => entry.text === 'Changed settings: fontSize'))
        .toMatchObject({
          role: 'Othrys',
          kind: 'message',
        })
      await appendRecords({
        session,
        records: [
          {
            type: 'user',
            content: 'A question from the native suffix.',
          },
          {
            type: 'assistant',
            content: [
              {
                type: 'text',
                text: 'New native suffix.',
              },
            ],
          },
        ],
      })
      await until({
        what: 'the native suffix to be captured and pushed beside the log-backed answer',
        check: () => received.read({ card: TITAN_CARD })?.conversation?.entries.some(entry => entry.text === 'New native suffix.'),
      })
      expect(received.read({ card: TITAN_CARD })?.conversation?.entries.map(entry => entry.text)).toContain('Full answer from the saved chat line.')
      expect(words({ output: await chat({ titan }) })).toContain('New native suffix.')
      const conversation = received.read({ card: TITAN_CARD })?.conversation
      const texts = conversation?.entries.map(entry => entry.text)
      expect(texts?.slice(-2)).toEqual([
        'A question from the native suffix.',
        'New native suffix.',
      ])
      const originalQuestion = texts?.filter(text => text === 'Which source supplies the page?')
      expect(originalQuestion).toHaveLength(1)
    } finally {
      reopened.close()
    }

    const previous = received.read({ card: TITAN_CARD })
    const oldest = previous?.conversation?.entries[0]?.id
    expect.assert(oldest)
    const path = transcriptPath({
      cwd: session.cwd,
      session: session.id,
      folder: session.env.CLAUDE_CONFIG_DIR,
    })
    writeFileSync(
      path,
      '',
    )
    await appendRecords({
      session,
      records: [
        {
          type: 'assistant',
          content: [
            {
              type: 'text',
              text: 'Answer after truncation.',
            },
          ],
        },
      ],
    })
    const reconnected = await titan.page()

    try {
      const restored = await reconnected.send({
        name: 'thread',
        args: [
          TITAN_CARD,
          '--retain',
          JSON.stringify({
            session: previous?.session,
            oldest,
          }),
        ],
      }) as unknown as { thread: ThreadPage }
      const answers = restored.thread.conversation?.entries.map(entry => entry.text)
      expect(answers).toContain('Full answer from the saved chat line.')
      expect(answers).toContain('Answer after truncation.')
    } finally {
      reconnected.close()
    }

    const { state } = loadTitan({ titanId: titan.id })
    const card = state.cards[TITAN_CARD]
    expect.assert(card?.agent)
    card.agent = {
      ...card.agent,
      host: undefined,
    }
    const external = titanThreadView({
      state,
      page: readThread({
        titanId: titan.id,
        state,
        card,
      }),
      tools: false,
      thinking: false,
    })
    const question = external.conversation.entries.find(entry => entry.text === 'Which source supplies the page?')
    expect.assert(question)
    expect(question.receipt).toBeUndefined()
  },
)

test(
  'thinking and task actions between two message pages travel with the older page',
  async () => {
    const titan = await othrys.titan()
    await prepareChatMigration({ titanId: titan.id })
    await titan.owner({
      args: [
        'task',
        'create',
        '--actor',
        'titan',
        '--title',
        'Between pages',
        '--key',
        'between-pages',
      ],
    })
    const { state } = loadTitan({ titanId: titan.id })
    const task = Object.values(state.cards).find(card => card.title === 'Between pages')
    expect.assert(task?.createdAt)
    const at = Date.parse(task.createdAt)
    const path = join(
      chatDir({ titanId: titan.id }),
      'thinking.jsonl',
    )
    writeFileSync(
      path,
      JSON.stringify({
        type: 'assistant',
        uuid: 'initial-thought',
        timestamp: new Date(at - 4000).toISOString(),
        message: {
          id: 'initial-thought',
          content: [
            {
              type: 'thinking',
              thinking: 'Thinking before the first saved message.',
            },
          ],
        },
      }) + '\n' + JSON.stringify({
        type: 'assistant',
        uuid: 'boundary-thought',
        timestamp: new Date(at - 1000).toISOString(),
        message: {
          id: 'boundary-thought',
          content: [
            {
              type: 'thinking',
              thinking: 'Thinking between the owner and answer.',
            },
          ],
        },
      }) + '\n',
    )
    const card = state.cards[TITAN_CARD]
    expect.assert(card)
    card.agent = {
      provider: 'claude-code',
      sessionId: 'boundary-session',
      transcriptPath: path,
    }
    await appendChat({
      dir: chatDir({ titanId: titan.id }),
      entries: Array.from(
        { length: 52 },
        (
          _,
          index,
        ) => ({
          id: `boundary-message-${index}`,
          at: new Date(at + (index < 2 ? index - 3 : index - 1) * 1000).toISOString(),
          kind: index % 2 === 0 ? 'agent' as const : 'owner' as const,
          text: `Boundary message ${index}`,
        }),
      ),
    })
    const newest = readThread({
      titanId: titan.id,
      state,
      card,
      allTraces: true,
    })
    expect(newest.entries.some(entry => entry.kind === 'thinking')).toBe(false)
    expect(newest.entries.filter(entry => entry.kind === 'message')).toHaveLength(50)
    expect(newest.older).toBeTruthy()
    const older = readThread({
      titanId: titan.id,
      state,
      card,
      before: newest.older,
      allTraces: true,
    })
    expect(older.entries.filter(entry => entry.kind === 'message').map(entry => entry.text))
      .toEqual([
        'Boundary message 0',
        'Boundary message 1',
      ])
    expect.soft(older.entries.filter(entry => entry.kind === 'thinking').map(entry => entry.text))
      .toEqual([
        'Thinking before the first saved message.',
        'Thinking between the owner and answer.',
      ])
    expect(new Set(older.actions?.map(event => state.cards[event.cardId]?.title))).toEqual(new Set(['Between pages']))

    const empty = await othrys.titan()
    await prepareChatMigration({ titanId: empty.id })
    const emptyState = loadTitan({ titanId: empty.id }).state
    const emptyCard = emptyState.cards[TITAN_CARD]
    expect.assert(emptyCard)
    emptyCard.agent = card.agent
    const thinkingOnly = readThread({
      titanId: empty.id,
      state: emptyState,
      card: emptyCard,
      allTraces: true,
    })
    expect.soft(thinkingOnly.entries.filter(entry => entry.kind === 'thinking').map(entry => entry.text))
      .toEqual([
        'Thinking before the first saved message.',
        'Thinking between the owner and answer.',
      ])
    expect(thinkingOnly.entries.filter(entry => entry.kind === 'message')).toEqual([])

    const live = await othrys.titan()
    await prepareChatMigration({ titanId: live.id })
    const session = await converse({
      titan: live,
      turns: [
        {
          text: 'Start retained history',
          reply: 'Ready for retained history.',
        },
      ],
    })
    const thought = 'Thinking in the retained older page.'
    const records: {
      type: 'assistant' | 'user'
      content: unknown
    }[] = []

    for (let index = 0; index < 130; index++) {
      if (index === 40) {
        records.push({
          type: 'assistant',
          content: [
            {
              type: 'thinking',
              thinking: thought,
            },
          ],
        })
      }

      records.push({
        type: index % 2 === 0 ? 'assistant' : 'user',
        content: `Retained message ${index}`,
      })
    }

    await appendRecords({
      session,
      records,
    })
    await live.owner({
      args: [
        'view',
        'set',
        '--json',
        '{"focusMode":true}',
      ],
    })
    const receiver = createThreadReceiver()
    const socket = await openPage({
      port: othrys.port(),
      titanId: live.id,
      receive: ({ message }) => receiver.receive({ message }),
    })

    try {
      const opened = await socket.send({
        name: 'thread',
        args: [TITAN_CARD],
      }) as unknown as { thread: ThreadPage }
      expect.assert(opened.thread.older)
      expect(opened.thread.entries.filter(entry => entry.kind === 'message')).toHaveLength(50)
      await socket.send({
        name: 'thread',
        args: [
          TITAN_CARD,
          opened.thread.older,
        ],
      })
      const retained = receiver.read({ card: TITAN_CARD })
      expect.assert(retained)
      const ids = retained.entries.map(entry => entry.id)
      const first = retained.entries[0]?.id
      expect(retained.entries.some(entry => entry.kind === 'thinking')).toBe(false)
      expect(Object.values(retained.conversation?.folds ?? {})
        .some(fold => fold.notes.some(entry => entry.text === thought))).toBe(false)
      expect(retained.conversation?.entries.some(entry => entry.text === 'Retained message 0')).toBe(false)
      await live.owner({
        args: [
          'view',
          'set',
          '--json',
          '{"focusMode":false}',
        ],
      })
      await until({
        what: 'thinking from the retained older page after leaving Focus mode',
        check: () => Object.values(receiver.read({ card: TITAN_CARD })?.conversation?.folds ?? {})
          .some(fold => fold.notes.some(entry => entry.text === thought)),
      })
      const revealed = receiver.read({ card: TITAN_CARD })
      expect(revealed?.entries[0]?.id).toBe(first)
      expect(revealed?.older).toBe(retained.older)
      expect(revealed?.entries.filter(entry => ids.includes(entry.id)).map(entry => entry.id))
        .toEqual(ids)
      expect(revealed?.conversation?.entries.some(entry => entry.text === 'Retained message 0')).toBe(false)
    } finally {
      socket.close()
      await live.owner({
        args: [
          'view',
          'set',
          '--json',
          '{"focusMode":true}',
        ],
      })
    }
  },
)

test(
  'a committed v4 log imports omitted Titan answers ahead of its recent messages',
  async () => {
    const titan = await othrys.titan()
    const migration = await prepareChatMigration({ titanId: titan.id })
    await titan.owner({
      args: [
        'titan',
        'send',
        '--actor',
        'titan',
        '--text',
        'An earlier direct answer.',
      ],
    })
    const recent = Array.from(
      { length: 50 },
      (
        _,
        index,
      ): ChatInput => ({
        id: `recent-${index}`,
        at: new Date(Date.now() + index + 1).toISOString(),
        kind: 'owner',
        text: `Recent owner ${index}`,
      }),
    )
    await appendChat({
      dir: chatDir({ titanId: titan.id }),
      entries: recent,
    })
    await othrys.restart({
      restored: titan,
      whileStopped: () => {
        const progress = JSON.parse(readFileSync(
          migration.progressPath,
          'utf8',
        ))
        writeFileSync(
          migration.progressPath,
          JSON.stringify({
            ...progress,
            version: 4,
          }),
        )
      },
    })
    const socket = await titan.page()

    try {
      const newest = await socket.send({
        name: 'thread',
        args: [TITAN_CARD],
      }) as unknown as { thread: ThreadPage }
      const shown = newest.thread.conversation?.entries.map(entry => entry.text)
      expect(shown).toEqual(recent.map(entry => entry.text))
      expect(words({
        output: await chat({
          titan,
          args: [
            '--after',
            '0',
            '--limit',
            '500',
          ],
        }),
      }))
        .toEqual([
          'An earlier direct answer.',
          ...recent.map(entry => entry.text),
        ])
    } finally {
      socket.close()
    }
  },
)

test(
  'a native reply after an owner-only log page retains only the history already opened',
  async () => {
    const titan = await othrys.titan()
    await prepareChatMigration({ titanId: titan.id })
    const owner = Array.from(
      { length: 60 },
      (
        _,
        index,
      ): ChatInput => ({
        id: `owner-only-${index}`,
        at: new Date(Date.UTC(
          2020,
          0,
          1,
        ) + index).toISOString(),
        kind: 'owner',
        text: `Saved owner ${index}`,
      }),
    )
    await appendChat({
      dir: chatDir({ titanId: titan.id }),
      entries: owner,
    })
    const socket = await titan.page()

    try {
      const opened = await socket.send({
        name: 'thread',
        args: [TITAN_CARD],
      }) as unknown as { thread: ThreadPage }
      const firstTexts = opened.thread.conversation?.entries.map(entry => entry.text)
      expect(firstTexts).toEqual(owner.slice(10).map(entry => entry.text))
      await appendChat({
        dir: chatDir({ titanId: titan.id }),
        entries: [
          {
            id: 'native-after-owners',
            at: new Date(Date.UTC(
              2020,
              0,
              1,
            ) + 60).toISOString(),
            kind: 'agent',
            text: 'A native reply after the owner page.',
            src: {
              session: 'claude-code:native-after-owners',
              offset: 0,
              role: 'assistant',
              reference: 'native-after-owners',
              final: true,
            },
          },
        ],
      })
      const refreshed = await socket.send({
        name: 'thread',
        args: [TITAN_CARD],
      }) as unknown as { thread: ThreadPage }
      expect(refreshed.thread.conversation?.entries.map(entry => entry.text))
        .toEqual([
          ...owner.slice(10).map(entry => entry.text),
          'A native reply after the owner page.',
        ])
      expect(refreshed.thread.older).toBeTruthy()
    } finally {
      socket.close()
    }
  },
)

test(
  'a long Codex owner input is logged once across native transport parts',
  async () => {
    const titan = await othrys.titan()
    await prepareChatMigration({ titanId: titan.id })
    const page = await titan.page()

    try {
      await page.send({
        name: 'titan-agent',
        args: [JSON.stringify({ harness: 'codex' })],
      })
      const text = `${'A long native owner question. '.repeat(100)}Done.`
      othrys.codex.plan({
        titan: titan.id,
        text,
        reply: 'The long input is stored once.',
      })
      const session = await titan.chat({ text })
      await until({
        what: 'the Codex answer',
        check: () => session.answered === 1
          && othrys.home().scopes[titan.id]?.queue?.chat?.working === false,
      })
      const opened = await page.send({
        name: 'thread',
        args: [TITAN_CARD],
      }) as unknown as { thread: ThreadPage }
      expect(opened.thread.conversation?.entries.filter(entry => entry.role === 'user').map(entry => entry.text)).toEqual([text])
      expect(words({
        output: await chat({
          titan,
          args: [
            '--kinds',
            'owner',
          ],
        }),
      })).toEqual([text])
      await othrys.restart({ restored: titan })
      expect(words({
        output: await chat({
          titan,
          args: [
            '--kinds',
            'owner',
          ],
        }),
      })).toEqual([text])
    } finally {
      page.close()
    }
  },
)

test(
  'an owner input arriving while capture awaits import keeps its canonical identity once',
  async () => {
    const titan = await othrys.titan()
    await prepareChatMigration({ titanId: titan.id })
    const initial = loadTitan({ titanId: titan.id }).state
    const card = initial.cards[TITAN_CARD]
    expect.assert(card)
    expect.assert(initial.config)
    const path = join(
      chatDir({ titanId: titan.id }),
      'arriving-input.jsonl',
    )
    writeFileSync(
      path,
      '',
    )
    let current = {
      ...initial,
      cards: {
        ...initial.cards,
        [TITAN_CARD]: {
          ...card,
          agent: {
            provider: 'codex',
            sessionId: 'arriving-input',
            transcriptPath: path,
          },
        },
      },
    }
    const state = () => current
    const capturing = captureCurrentChat({
      titanId: titan.id,
      state,
    })
    const message = {
      id: 'arriving-canonical-input',
      at: '2026-12-15T10:00:00.000Z',
      actor: 'web',
      text: 'Keep the input that arrived during capture once.',
      action: 'send' as const,
      titan: initial.config.titan.id,
    }
    current = {
      ...current,
      titanMessages: [
        ...current.titanMessages ?? [],
        message,
      ],
    }
    writeFileSync(
      path,
      JSON.stringify({
        type: 'response_item',
        timestamp: message.at,
        payload: {
          type: 'message',
          id: 'arriving-native-input',
          role: 'user',
          content: [
            {
              type: 'input_text',
              text: message.text,
            },
          ],
        },
      }) + '\n',
    )
    await capturing
    await captureCurrentChat({
      titanId: titan.id,
      state,
    })
    expect(readChat({
      titanId: titan.id,
      kinds: ['owner'],
    }).lines.map(line => line.id)).toEqual([message.id])
    expect(words({
      output: await chat({
        titan,
        args: [
          '--kinds',
          'owner',
        ],
      }),
    })).toEqual([message.text])
    const page = readThread({
      titanId: titan.id,
      state: current,
      card: current.cards[TITAN_CARD],
    })
    expect(titanThreadView({
      state: current,
      page,
      tools: false,
      thinking: false,
    }).conversation.entries.map(entry => entry.reference)).toEqual([message.id])
  },
)

test(
  'a native answer arriving during the log append is visible when capture finishes',
  async () => {
    const titan = await othrys.titan()
    await prepareChatMigration({ titanId: titan.id })
    const initial = loadTitan({ titanId: titan.id }).state
    const card = initial.cards[TITAN_CARD]
    expect.assert(card)
    const path = join(
      chatDir({ titanId: titan.id }),
      'answer-during-append.jsonl',
    )
    writeFileSync(
      path,
      '',
    )
    const current = {
      ...initial,
      cards: {
        ...initial.cards,
        [TITAN_CARD]: {
          ...card,
          agent: {
            provider: 'codex',
            sessionId: 'answer-during-append',
            transcriptPath: path,
          },
        },
      },
    }
    const question = 'Which answer arrived during the append?'
    const answer = 'The answer captured before the page is returned.'
    await appendChat({
      dir: chatDir({ titanId: titan.id }),
      entries: [
        {
          id: 'append-owner',
          at: '2026-12-15T10:00:00.000Z',
          kind: 'owner',
          text: question,
        },
      ],
    })
    let arriving = false

    const state = () => {
      if (arriving) {
        arriving = false
        queueMicrotask(() => writeFileSync(
          path,
          JSON.stringify({
            type: 'response_item',
            timestamp: '2026-12-15T10:00:01.000Z',
            payload: {
              type: 'message',
              id: 'append-native-answer',
              role: 'assistant',
              phase: 'final_answer',
              content: [
                {
                  type: 'output_text',
                  text: answer,
                },
              ],
            },
          }) + '\n',
        ))
      }

      return current
    }

    const capturing = captureCurrentChat({
      titanId: titan.id,
      state,
    })
    arriving = true
    await capturing
    expect(readChat({ titanId: titan.id }).lines.map(line => line.text)).toEqual([
      question,
      answer,
    ])
    const socket = await titan.page()

    try {
      const opened = await socket.send({
        name: 'thread',
        args: [TITAN_CARD],
      }) as unknown as { thread: ThreadPage }
      expect(opened.thread.conversation?.entries.map(entry => entry.text)).toEqual([
        question,
        answer,
      ])
    } finally {
      socket.close()
    }
  },
)

test(
  'a Titan message arriving during append reaches the page without a transcript change',
  async () => {
    const titan = await othrys.titan()
    await prepareChatMigration({ titanId: titan.id })
    const initial = loadTitan({ titanId: titan.id }).state
    expect.assert(initial.config)
    const message = {
      id: 'answer-without-transcript',
      at: '2026-12-15T10:00:00.000Z',
      actor: 'titan',
      text: 'An answer saved during capture.',
      action: 'send' as const,
      titan: initial.config.titan.id,
    }
    let current = initial
    let arriving = false
    let reporting = true

    const state = () => {
      if (reporting) {
        current = {
          ...current,
          titanMessages: [
            ...current.titanMessages ?? [],
            {
              ...message,
              id: `report-${current.titanMessages?.length ?? 0}`,
              actor: 'worker:reporter',
            },
          ],
        }
      }

      if (arriving) {
        arriving = false
        queueMicrotask(() => {
          current = {
            ...initial,
            titanMessages: [
              ...initial.titanMessages ?? [],
              message,
            ],
          }
        })
      }

      return current
    }

    await captureCurrentChat({
      titanId: titan.id,
      state,
    })
    expect(readChat({ titanId: titan.id }).lines).toEqual([])
    reporting = false
    await appendChat({
      dir: chatDir({ titanId: titan.id }),
      entries: [
        {
          id: 'native-question',
          at: '2026-12-15T10:00:01.000Z',
          kind: 'owner',
          text: 'A native question with a later timestamp.',
          src: {
            session: 'codex:native-question',
            offset: 0,
            role: 'user',
            reference: 'native-question',
          },
        },
      ],
    })
    const capturing = captureCurrentChat({
      titanId: titan.id,
      state,
    })
    arriving = true
    await capturing
    expect(readChat({ titanId: titan.id }).lines.map(line => line.text)).toContain(message.text)
  },
)

test(
  'capture stops with the last source observation when the transcript never settles',
  async () => {
    const titan = await othrys.titan()
    await prepareChatMigration({ titanId: titan.id })
    const initial = loadTitan({ titanId: titan.id }).state
    const card = initial.cards[TITAN_CARD]
    expect.assert(card)
    const path = join(
      chatDir({ titanId: titan.id }),
      'changing-transcript.jsonl',
    )
    writeFileSync(
      path,
      '',
    )
    const current = {
      ...initial,
      cards: {
        ...initial.cards,
        [TITAN_CARD]: {
          ...card,
          agent: {
            provider: 'codex',
            sessionId: 'changing-transcript',
            transcriptPath: path,
          },
        },
      },
    }

    let answer = 0

    const appendAnswer = () => {
      answer++
      appendFileSync(
        path,
        JSON.stringify({
          type: 'response_item',
          timestamp: '2026-12-15T10:00:00.000Z',
          payload: {
            type: 'message',
            id: `changing-answer-${answer}`,
            role: 'assistant',
            content: [
              {
                type: 'output_text',
                text: 'The transcript is still changing.',
              },
            ],
          },
        }) + '\n',
      )
    }

    const state = () => {
      appendAnswer()

      return current
    }

    await expect(captureCurrentChat({
      titanId: titan.id,
      state,
    })).rejects.toMatchObject({
      code: 'THREAD_SUPERSEDED',
      cause: expect.stringContaining(path),
    })

    const open = fs.openSync
    const lastAnswer = answer + 12
    const opens = vi.spyOn(
      fs,
      'openSync',
    // eslint-disable-next-line othrys/object-params -- Node owns openSync's positional signature.
    ).mockImplementation((...args) => {
      const [
        file,
        flags,
      ] = args

      if (file === path && flags === 'r' && answer < lastAnswer) {
        appendAnswer()
      }

      return open(...args)
    })
    syncBuiltinESMExports()

    try {
      await expect(captureCurrentChat({
        titanId: titan.id,
        state: () => current,
      })).rejects.toMatchObject({ code: 'THREAD_SUPERSEDED' })
    } finally {
      opens.mockRestore()
      syncBuiltinESMExports()
    }
  },
)
