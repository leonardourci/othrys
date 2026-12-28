// Runs for: apps/server/chat, apps/server/connection, apps/server/messages, apps/server/titan, apps/web/src/chat, apps/web/src/titan
// Holds: chat pages and a card's Activity pages, and a shorter retained range that lets older messages go, refuses an older cursor from before it and reads back without a gap.
import { beforeAll, expect, test } from 'vitest'
import fs, { appendFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { withWriter } from '#store/writer.ts'
import { loadTitan } from '#store/store.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { createThreadReceiver } from '#chat/thread-receive.ts'
import { joinMessageParts } from '#chat/message-parts.ts'
import { joinLatest, mergeThreadPages } from '#chat/thread-history.ts'
import { createTitanThreadView } from '#chat/thread-view.ts'
import { readThread, recordEntries, threadPath, type ThreadPage } from '#chat/transcripts-read.ts'
import { liveReplies } from '#agents/streaming.ts'
import { readTranscript } from '#agents/transcript-read.ts'
import { compactionRuns, noticesInTimeline } from '../../apps/web/src/chat/chat.ts'
import { loadEarlierMessages } from '../../apps/web/src/chat/conversation-history.ts'
import { openPage, startOthrys, until, type Titan, type Othrys } from '../setup/othrys.ts'
import { appendRecords, appendToolCalls } from '../setup/transcripts.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

interface Entry {
  id: string
  at?: string
  role: string
  text: string
  receipt?: string
}

interface ThreadReceipt {
  thread: ThreadPage & {
    conversation: NonNullable<ThreadPage['conversation']>
  }
}

interface UpdatesReceipt {
  events: {
    seq: number
    type: string
    data: { after?: string }
  }[]
  older?: number
}

const EXCHANGES = 30
const QUEUED_MESSAGES = 80
const LONG_QUEUED_MESSAGE_SUFFIX = ' word'.repeat(1600)
const BURST = 130
const TURN_NOTES = 120
const NOTE_DETAIL = ' Detail of the step.'.repeat(400)
const noteName = ({ text }: { text: string }) => /^note (\d+|after reading back)/.exec(text)?.[0]
// A reply larger than one transport part, which the page must still read whole.
const LONG_REPLY = `${'A long paragraph of the release notes. '.repeat(1500)}End of notes.`

const replyTo = ({ exchange }: { exchange: number }) => exchange % 3 === 0 ? LONG_REPLY : `answer ${exchange}`

test(
  'Titan chat hides harness task notifications while keeping the owner message and the following reply',
  async () => {
    const titan = await othrys.titan()
    const session = await titan.chat({ text: 'Run the background check' })
    await until({
      what: 'the initial reply',
      check: () => session.answered === 1,
    })
    const state = loadTitan({ titanId: titan.id }).state
    const card = state.cards[TITAN_CARD]

    if (!card) {
      throw new Error('Titan card is missing')
    }

    const path = threadPath({ card })

    if (!path) {
      throw new Error('Titan transcript path is missing')
    }

    appendFileSync(
      path,
      fs.readFileSync(new URL(
        '../setup/fixtures/agents/claude-task-notification.jsonl',
        import.meta.url,
      )),
    )
    const page = await titan.page()

    try {
      const { thread } = await page.send({
        name: 'thread',
        args: [TITAN_CARD],
      }) as unknown as ThreadReceipt
      const entries = thread.conversation.entries
      expect(entries.filter(entry => entry.role === 'assistant').map(entry => entry.text)).toContain('The background check passed.')
      expect(entries.filter(entry => entry.role === 'user').map(entry => entry.text)).toEqual(['Run the background check'])
      expect(entries.some(entry => entry.text.includes('<task-notification>'))).toBe(false)
    } finally {
      page.close()
    }
  },
)

test(
  'chat opens on its newest 50 messages, reads every older message once in order with long replies whole, and restores an older message',
  async () => {
    const titan = await othrys.titan()
    let session

    for (let exchange = 1; exchange <= EXCHANGES; exchange++) {
      othrys.claude.plan({
        titan: titan.id,
        text: `question ${exchange}`,
        reply: replyTo({ exchange }),
      })
      session = await titan.chat({ text: `question ${exchange}` })
      const answered = session
      await until({
        what: `answer ${exchange}`,
        check: () => answered.answered === exchange,
      })
    }

    const page = await titan.page()
    const first = await page.send({
      name: 'thread',
      args: ['$titan'],
    }) as unknown as ThreadReceipt
    const firstTexts = first.thread.conversation.entries.map(entry => entry.text)
    expect(firstTexts[0]).toMatch(/^question \d+$/)
    expect(firstTexts).not.toContain('question 1')
    expect(firstTexts.at(-1)).toBe(LONG_REPLY)
    expect(first.thread.conversation.entries).toHaveLength(50)
    expect(first.thread.older).toBeTruthy()
    expect(first.thread.entries.every(entry => entry.text === '')).toBe(true)

    const savedReply = first.thread.conversation.entries.find(entry => entry.text === 'answer 29')

    if (!savedReply) {
      throw new Error('The newest page has no saved reply')
    }

    const state = loadTitan({ titanId: titan.id }).state
    const detachedCard = {
      ...state.cards[TITAN_CARD],
      agent: undefined,
      sessionIds: [],
    }
    const detachedHistory = readThread({
      titanId: titan.id,
      card: detachedCard,
      state: {
        ...state,
        cards: {
          ...state.cards,
          [TITAN_CARD]: detachedCard,
        },
      },
    })
    expect(detachedHistory.entries.find(entry => entry.id === savedReply.id)?.text).toBe('answer 29')

    const saved = readThread({
      titanId: titan.id,
      card: state.cards[TITAN_CARD]!,
      state,
    })
    const project = createTitanThreadView({
      state,
      page: saved,
      tools: false,
      thinking: false,
    })

    for (const text of [
      'ans',
      'answer',
    ]) {
      const projected = project({
        page: {
          ...saved,
          entries: [
            {
              ...detachedHistory.entries.find(entry => entry.id === savedReply.id)!,
              text,
              streaming: true,
            },
          ],
        },
      })
      expect(projected.conversation.entries.find(entry => entry.id === savedReply.id)?.text).toBe('answer 29')
    }

    // A message that arrives while the owner reads back must neither be lost nor shift what was already read.
    othrys.claude.plan({
      titan: titan.id,
      text: 'question 31',
      reply: LONG_REPLY,
    })
    const latest = await titan.chat({ text: 'question 31' })
    await until({
      what: 'answer 31',
      check: () => latest.answered === EXCHANGES + 1,
    })

    const newestTab = await titan.page()
    const newest = await newestTab.send({
      name: 'thread',
      args: [TITAN_CARD],
    }) as unknown as ThreadReceipt
    newestTab.close()
    expect(newest.thread.conversation.entries.at(-1)?.text).toBe(LONG_REPLY)

    let loaded = first.thread
    const reads: number[] = []

    while (loaded.older) {
      const older = await page.send({
        name: 'thread',
        args: [
          '$titan',
          loaded.older,
        ],
      }) as unknown as ThreadReceipt
      reads.push(older.thread.conversation.entries.length)
      loaded = older.thread
      expect(loaded.conversation.entries[0]?.text).toMatch(/^question \d+$/)
    }

    page.close()
    expect(reads.length).toBeGreaterThan(0)
    const ids = loaded.conversation.entries.map(entry => entry.id)
    expect(new Set(ids).size).toBe(ids.length)
    // Every message once and in order: each question, then its answer, from the first exchange to the last.
    expect(loaded.conversation.entries.map(entry => entry.text)).toEqual(Array.from(
      { length: EXCHANGES + 1 },
      (
        _,
        index,
      ) => [
        `question ${index + 1}`,
        index + 1 === EXCHANGES + 1 ? LONG_REPLY : replyTo({ exchange: index + 1 }),
      ],
    ).flat())

    const commented = loaded.conversation.entries.find(entry => entry.text === 'question 15')
    const freshTab = await titan.page()

    const readPage = async ({ args }: { args: string[] }) => {
      const receipt = await freshTab.send({
        name: 'thread',
        args: [
          '$titan',
          ...args,
        ],
      }) as unknown as { thread: ThreadPage }

      return receipt.thread
    }

    let revealed = await readPage({ args: [] })
    await loadEarlierMessages({
      page: revealed,
      until: commented?.at,
      message: commented?.id,
      load: async ({ before }) => {
        revealed = await readPage({ args: [before] })

        return revealed
      },
    })
    freshTab.close()
    const revealedTexts = revealed.conversation?.entries.map(entry => entry.text)
    expect(revealedTexts).toContain('question 15')
    expect(revealedTexts).not.toContain('question 1')
  },
)

test(
  'Titan chat reads the same saved rows again, scopes task actions to Titan, and numbers task blocks across appends and replacement',
  async () => {
    const titan = await othrys.titan()
    let session

    for (let exchange = 1; exchange <= 8; exchange++) {
      othrys.claude.plan({
        titan: titan.id,
        text: `question ${exchange}`,
        reply: `answer ${exchange}`,
      })
      session = await titan.chat({ text: `question ${exchange}` })
      const answered = session
      await until({
        what: `answer ${exchange}`,
        check: () => answered.answered === exchange,
      })
    }

    if (!session) {
      throw new Error('Titan did not start a chat session')
    }

    await titan.as({ session }).run({
      args: [
        'task',
        'create',
        '--title',
        'Filed by Titan',
        '--key',
        'by-titan',
      ],
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--title',
        'Filed by the owner',
        '--key',
        'by-owner',
      ],
    })
    const socket = await titan.page()
    await socket.send({
      name: 'thread',
      args: [TITAN_CARD],
    })
    socket.close()
    const state = loadTitan({ titanId: titan.id }).state
    const card = state.cards[TITAN_CARD]
    const path = card && threadPath({ card })

    if (!card || !path) {
      throw new Error('Titan has no recorded transcript')
    }

    const read = () => readThread({
      titanId: titan.id,
      state,
      card,
    })
    const first = read()
    expect(new Set(first.actions?.map(event => state.cards[event.cardId]?.title))).toEqual(new Set(['Filed by Titan']))

    expect(read()).toEqual(first)

    const task = Object.values(state.cards).find(candidate => candidate.title === 'Filed by Titan')

    if (!task || !card.agent) {
      throw new Error('The paging fixture has no task or Claude agent')
    }

    const transcript = path + '.replacement.jsonl'
    const replacement = transcript + '.new'
    const taskCard = {
      ...task,
      agent: {
        ...card.agent,
        transcriptPath: transcript,
      },
    }
    const line = ({
      uuid,
      messageId,
      text,
    }: {
      uuid: string
      messageId: string
      text: string
    }) => JSON.stringify({
      type: 'assistant',
      uuid,
      timestamp: '2026-01-01T00:00:00.000Z',
      message: {
        id: messageId,
        content: [
          {
            type: 'text',
            text,
          },
        ],
      },
    }) + '\n'
    const finalLine = line({
      uuid: 'final',
      messageId: 'split',
      text: 'Final block',
    })
    const readBlock = ({ text }: { text: string }) => readThread({
      titanId: titan.id,
      state,
      card: taskCard,
      selectedSession: true,
    }).entries.find(entry => entry.text === text)?.block

    writeFileSync(
      transcript,
      line({
        uuid: 'first',
        messageId: 'split',
        text: 'First block',
      }) + finalLine,
    )
    expect(readBlock({ text: 'Final block' })).toBe(1)
    writeFileSync(
      replacement,
      line({
        uuid: 'first',
        messageId: 'other',
        text: 'First block',
      }) + finalLine,
    )
    renameSync(
      replacement,
      transcript,
    )
    expect(readBlock({ text: 'Final block' })).toBe(0)
    appendFileSync(
      transcript,
      line({
        uuid: 'appended',
        messageId: 'split',
        text: 'Appended block',
      }),
    )
    expect(readBlock({ text: 'Appended block' })).toBe(1)
  },
)

test(
  'a task\'s long turn opens cut at a message start and reads back through new replies and removals, and Focus mode controls collapsed tool calls whose text is read on open',
  async () => {
    const titan = await othrys.titan()
    const { worker } = await titan.startTask({ key: 'notes' })
    const card = await titan.task({ key: 'notes' })
    const refused = crypto.randomUUID()
    await withWriter({
      titanId: titan.id,
      fn: ({ writer }) => writer.append({
        event: {
          v: 1,
          id: crypto.randomUUID(),
          seq: writer.state.seq + 1,
          at: card.createdAt ?? '2026-01-05T10:00:00Z',
          actor: 'owner',
          cardId: card.id,
          type: 'card.replied',
          data: {
            reply: refused,
            state: 'failed',
            route: 'othrys',
            text: 'Earlier refused request',
            detail: 'This request was refused',
            worker: { agent: { harness: 'claude' } },
          },
        },
      }),
    })
    const focusMode = ({ on }: { on: boolean }) => titan.owner({
      args: [
        'settings',
        'set',
        '--json',
        JSON.stringify({ focusMode: on }),
      ],
    })

    try {
      await appendToolCalls({
        session: worker,
        tools: 1,
      })
      await appendRecords({
        session: worker,
        records: Array.from(
          { length: TURN_NOTES },
          (
            _,
            index,
          ) => ({
            type: 'assistant' as const,
            content: `note ${index + 1}${NOTE_DETAIL}`,
          }),
        ),
      })
      const threads = createThreadReceiver()
      const answerBytes: number[] = []
      const page = await openPage({
        port: othrys.port(),
        titanId: titan.id,
        receive: ({ message }) => {
          threads.receive({ message })

          if (message.type === 'receipt') {
            answerBytes.push(Buffer.byteLength(JSON.stringify(message)))
          }
        },
      })
      const first = await page.send({
        name: 'thread',
        args: ['notes'],
      }) as unknown as ThreadReceipt
      const firstNotes = first.thread.entries.flatMap(entry => noteName({ text: entry.text }) ?? [])
      expect(Buffer.byteLength(JSON.stringify(first.thread))).toBeLessThan(512 * 1024)
      expect(firstNotes.at(-1)).toBe(`note ${TURN_NOTES}`)
      expect(noteName(joinMessageParts({ entries: first.thread.entries }).at(-1)!)).toBe(`note ${TURN_NOTES}`)
      expect(firstNotes).not.toContain('note 1')
      expect(noteName({ text: first.thread.entries[0]!.text })).toBe(firstNotes[0])
      expect(first.thread.entries.some(entry => entry.replyId === refused)).toBe(false)
      let older = first.thread.older

      if (!older) {
        throw new Error('The task\'s first page has no older page')
      }

      while (older) {
        const read = await page.send({
          name: 'thread',
          args: [
            'notes',
            older,
          ],
        }) as unknown as ThreadReceipt
        older = read.thread.older
      }

      const held = threads.read({ card: first.thread.card })
      expect(Buffer.byteLength(JSON.stringify(held))).toBeGreaterThan(1024 * 1024)
      expect(Math.max(...answerBytes)).toBeLessThan(512 * 1024)
      const refusal = () => threads.read({ card: card.id })?.entries
        .find(entry => entry.replyId === refused)
      expect(refusal()).toMatchObject({
        receipt: 'failed',
        removed: false,
      })
      expect(await page.send({
        name: 'task',
        args: [
          'queued',
          card.id,
          refused,
          '--remove',
        ],
      })).not.toHaveProperty('error')
      await until({
        what: 'removal of the refused row retained on an older page',
        check: () => refusal()?.removed === true,
      })

      await appendRecords({
        session: worker,
        records: [
          {
            type: 'assistant',
            content: 'note after reading back',
          },
        ],
      })
      const loaded = () => threads.read({ card: first.thread.card })?.entries ?? []
      const notes = () => loaded().flatMap(entry => noteName({ text: entry.text }) ?? [])
      const toolRows = () => loaded().filter(entry => entry.kind === 'tool')
      await until({
        what: 'the note written after reading back',
        check: () => notes().includes('note after reading back'),
      })
      expect(toolRows()).toEqual([])

      await appendRecords({
        session: worker,
        records: Array.from(
          { length: BURST },
          (
            _,
            index,
          ) => ({
            type: 'assistant' as const,
            content: `burst ${index + 1}`,
          }),
        ),
      })
      const burst = () => loaded().map(entry => entry.text)
        .filter(text => text.startsWith('burst '))
      await until({
        what: 'the last line of the burst',
        check: () => burst().includes(`burst ${BURST}`),
      })
      expect(burst()).toHaveLength(BURST)
      expect(burst()[0]).toBe('burst 1')

      await focusMode({ on: false })
      await until({
        what: 'the tool call of the page read back to show once Focus mode is off',
        check: () => toolRows().length > 0,
      })
      const [call] = toolRows()
      expect(call).toMatchObject({
        text: '',
        collapsed: true,
        summary: { tool: 'Bash' },
      })
      expect(call!.results).toHaveLength(1)
      const opened = await page.send({
        name: 'thread',
        args: [
          'notes',
          '--entry',
          call!.id,
          ...call!.results!,
        ],
      }) as unknown as { texts: Record<string, string> }
      expect(JSON.parse(opened.texts[call!.id]!)).toEqual({ command: 'echo 0' })
      expect(opened.texts[call!.results![0]!]).toBe('ok')
      const missing = await page.send({
        name: 'thread',
        args: [
          'notes',
          '--entry',
          'missing-tool-row',
        ],
      })
      expect(missing).toMatchObject({
        type: 'error',
        code: 'THREAD_UNAVAILABLE',
      })
      await focusMode({ on: true })
      await until({
        what: 'Focus mode to hide it again',
        check: () => toolRows().length === 0,
      })
      page.close()
      const everyNote = [
        ...Array.from(
          { length: TURN_NOTES },
          (
            _,
            index,
          ) => `note ${index + 1}`,
        ),
        'note after reading back',
      ]
      expect(notes()).toEqual(everyNote)

      const reconnected = await titan.page()
      const restored = await reconnected.send({
        name: 'thread',
        args: [
          'notes',
          '--retain',
          JSON.stringify({
            session: first.thread.session,
            oldest: loaded()[0]?.id,
          }),
        ],
      }) as unknown as { thread: { entries: Entry[] } }
      const unknownOption = await reconnected.send({
        name: 'thread',
        args: [
          'notes',
          '--future-option',
        ],
      }) as unknown as { thread?: { entries: Entry[] } }
      reconnected.close()
      expect(
        restored.thread.entries.flatMap(entry => noteName({ text: entry.text }) ?? []),
        JSON.stringify(restored.thread),
      ).toEqual(everyNote)
      expect(unknownOption.thread?.entries.map(entry => entry.text)).toContain('note after reading back')

      const reference = loaded().find(entry => entry.text === 'note after reading back')?.reference
      expect(reference).toBeDefined()
      await titan.owner({
        args: [
          'task',
          'detach',
          'notes',
        ],
      })
      const lookedUp = await titan.owner({
        args: [
          'task',
          'messages',
          'notes',
          '--id',
          reference!,
        ],
      })
      expect(lookedUp.messages).toContainEqual(expect.objectContaining({
        id: reference,
        text: 'note after reading back',
      }))
    } finally {
      await focusMode({ on: true })
    }
  },
)

test(
  'a tab that asks for a shorter range lets the older messages go, reads them back in order without a gap, and its cursor from before is refused',
  async () => {
    const titan = await othrys.titan()
    const { worker } = await titan.startTask({ key: 'shorter' })
    await appendRecords({
      session: worker,
      records: Array.from(
        { length: TURN_NOTES },
        (
          _,
          index,
        ) => ({
          type: 'assistant' as const,
          content: `note ${index + 1}${NOTE_DETAIL}`,
        }),
      ),
    })
    let answerBytes = 0
    const page = await openPage({
      port: othrys.port(),
      titanId: titan.id,
      receive: ({ message }) => {
        if (message.type === 'receipt') {
          answerBytes = Buffer.byteLength(JSON.stringify(message))
        }
      },
    })

    const read = async ({ args = [] }: { args?: string[] } = {}) => {
      const receipt = await page.send({
        name: 'thread',
        args: [
          'shorter',
          ...args,
        ],
      }) as unknown as ThreadReceipt

      return receipt.thread
    }

    const notes = ({ thread }: { thread: ThreadPage }) =>
      thread.entries.flatMap(entry => noteName({ text: entry.text }) ?? [])

    const newest = await read()
    expect.assert(newest.older)
    const middle = await read({ args: [newest.older] })
    expect.assert(middle.older)
    expect(notes({ thread: middle }).length).toBeGreaterThan(notes({ thread: newest }).length)

    const shorter = await read({
      args: [
        '--retain',
        JSON.stringify({
          session: middle.session,
          oldest: middle.entries.at(-1)?.id,
        }),
      ],
    })
    expect(notes({ thread: shorter })).toEqual(notes({ thread: newest }))
    expect(shorter.older).toBe(newest.older)
    expect(answerBytes).toBeLessThan(64 * 1024)

    const refused = await page.send({
      name: 'thread',
      args: [
        'shorter',
        middle.older,
      ],
    })
    expect(refused).toMatchObject({
      type: 'error',
      code: 'THREAD_SUPERSEDED',
    })

    let loaded: ThreadPage = shorter

    while (loaded.older) {
      loaded = await read({ args: [loaded.older] })
    }

    page.close()
    expect(notes({ thread: loaded })).toEqual(Array.from(
      { length: TURN_NOTES },
      (
        _,
        index,
      ) => `note ${index + 1}`,
    ))
  },
)

test(
  'Activity reads a card\'s updates newest first a page at a time, an update made while reading shifts nothing, and a bad page is refused',
  async () => {
    const titan = await othrys.titan()
    const { card } = await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Long history',
        '--key',
        'long',
      ],
    })

    for (let edit = 1; edit <= 12; edit++) {
      await titan.owner({
        args: [
          'task',
          'brief',
          'long',
          '--brief',
          `brief ${edit}`,
        ],
      })
    }

    const page = await titan.page()

    const read = async ({ before }: { before?: number }) => {
      const args = [
        'updates',
        card.id,
        '--limit',
        '5',
      ]

      if (before !== undefined) {
        args.push(
          '--before',
          String(before),
        )
      }

      return await page.send({
        name: 'task',
        args,
      }) as unknown as UpdatesReceipt
    }

    const first = await read({})
    expect(first.events.map(event => event.data.after)).toEqual([
      'brief 12',
      'brief 11',
      'brief 10',
      'brief 9',
      'brief 8',
    ])

    await titan.owner({
      args: [
        'task',
        'brief',
        'long',
        '--brief',
        'brief 13',
      ],
    })

    const second = await read({ before: first.older })
    const third = await read({ before: second.older })
    expect(second.events.map(event => event.data.after)).toEqual([
      'brief 7',
      'brief 6',
      'brief 5',
      'brief 4',
      'brief 3',
    ])
    expect(third.events.map(event => event.data.after ?? event.type)).toEqual([
      'brief 2',
      'brief 1',
      'task.created',
    ])
    expect(third.older).toBeUndefined()

    const fresh = await read({})
    expect(fresh.events[0]?.data.after).toBe('brief 13')

    const cli = await titan.owner({
      args: [
        'task',
        'updates',
        'long',
        '--limit',
        '5',
      ],
    })
    const seqs = cli.events.map((event: { seq: number }) => event.seq)
    expect(seqs).toEqual(fresh.events.map(event => event.seq))

    for (const args of [
      [
        '--limit',
        '0',
      ],
      [
        '--limit',
        '100000',
      ],
      [
        '--before',
        'yesterday',
      ],
    ]) {
      const refused = await titan.ownerRefused({
        args: [
          'task',
          'updates',
          'long',
          ...args,
        ],
      })
      expect(refused.code).toBe('VALIDATION_ERROR')
    }

    const unknown = await page.send({
      name: 'task',
      args: [
        'updates',
        'task-missing',
      ],
    })
    expect(unknown.type).toBe('error')
    page.close()
  },
)

// What the chat holds for a Titan: its saved compactions, oldest first.
const compactions = ({ titan }: { titan: Titan }) => (loadTitan({
  titanId: titan.id,
}).state.cards[TITAN_CARD]).compaction?.operations ?? []

test(
  'a chat page shows only the compactions that happened within its messages, and compactions with no message between them fold into one run',
  async () => {
    const titan = await othrys.titan()
    let answered = 0
    let compacted = 0

    const exchange = async () => {
      answered += 1
      const number = answered
      othrys.claude.plan({
        titan: titan.id,
        text: `question ${number}`,
        reply: `answer ${number} ${LONG_REPLY}`,
      })
      const session = await titan.chat({ text: `question ${number}` })
      await until({
        what: `answer ${number}`,
        check: () => session.answered >= number + compacted,
      })
    }

    const compact = async () => {
      const before = compactions({ titan }).length
      othrys.claude.plan({
        titan: titan.id,
        text: '/compact',
        compacting: true,
      })
      await titan.owner({
        args: [
          'titan',
          'send',
          '--text',
          '/compact',
        ],
      })
      await until({
        what: 'the compaction to finish and Titan to resume accepting messages',
        check: () => compactions({ titan }).filter(operation => operation.state === 'done').length > before
          && !loadTitan({ titanId: titan.id }).state.titanOperation,
      })
      compacted += 1
    }

    for (let count = 0; count < 4; count++) {
      await exchange()
    }

    // Two compactions early in the chat, then enough messages to push them onto an older page, then one in the newest.
    await compact()
    await compact()

    for (let count = 0; count < 30; count++) {
      await exchange()
    }

    await compact()
    await exchange()

    const page = await titan.page()
    const newest = (await page.send({
      name: 'thread',
      args: ['$titan'],
    }) as unknown as ThreadReceipt).thread
    expect(newest.older).toBeTruthy()
    const operations = compactions({ titan })
    expect(operations).toHaveLength(3)

    const shown = ({ thread }: { thread: ThreadReceipt['thread'] }) => noticesInTimeline({
      notices: operations,
      at: ({ notice }) => notice.startedAt,
      rows: thread.conversation.entries,
      older: thread.older !== undefined,
    })
    expect(shown({ thread: newest }).map(operation => operation.id)).toEqual([operations[2]!.id])

    let thread = newest

    while (thread.older) {
      thread = (await page.send({
        name: 'thread',
        args: [
          '$titan',
          thread.older,
        ],
      }) as unknown as ThreadReceipt).thread
    }

    page.close()
    const loaded = thread.conversation.entries
    // With the whole chat loaded, every compaction shows, each between its own messages.
    const everything = noticesInTimeline({
      notices: operations,
      at: ({ notice }) => notice.startedAt,
      rows: loaded,
      older: false,
    })
    expect(everything).toEqual(operations)
    expect(compactionRuns({
      operations: everything,
      rows: loaded,
    }).map(run => run.length)).toEqual([
      1,
      1,
      1,
    ])
    // A message at the same millisecond separates the preceding compaction from this one.
    expect(compactionRuns({
      operations: [
        {
          ...operations[0]!,
          startedAt: '2026-01-01T00:00:00.000Z',
        },
        {
          ...operations[1]!,
          startedAt: '2026-01-01T00:00:00.001Z',
        },
      ],
      rows: [{ at: '2026-01-01T00:00:00.001Z' }],
    }).map(run => run.length)).toEqual([
      1,
      1,
    ])
    // Compactions with no message between them, such as repeated automatic ones, fold into one run.
    expect(compactionRuns({
      operations: everything,
      rows: loaded.slice(-2),
    }).map(run => run.length)).toEqual([3])
  },
)

test.each([
  { provider: 'claude' },
  { provider: 'codex' },
] as const)(
  '$provider native text blocks keep their identity through filtering and streamed settlement',
  ({ provider }) => {
    const record = provider === 'claude' ? {
      type: 'assistant',
      uuid: 'record-uuid',
      message: {
        id: 'native-message',
        content: [
          {
            type: 'thinking',
            thinking: 'Consider the request',
          },
          {
            type: 'text',
            text: 'Same words',
          },
          {
            type: 'tool_use',
            id: 'native-call',
            name: 'Read',
            input: {},
          },
          {
            type: 'text',
            text: 'Same words',
          },
        ],
      },
    } : {
      type: 'response_item',
      payload: {
        type: 'message',
        id: 'native-message',
        role: 'assistant',
        content: [
          { type: 'input_image' },
          {
            type: 'output_text',
            text: 'Same words',
          },
          { type: 'input_image' },
          {
            type: 'output_text',
            text: 'Same words',
          },
        ],
      },
    }
    const entries = recordEntries({
      record,
      offset: 200,
      tools: false,
      thinking: false,
    })
    expect(entries.map(entry => entry.id)).toEqual([
      'native-message:1',
      'native-message:3',
    ])

    if (record.payload) {
      const splitSecret = recordEntries({
        record: {
          ...record,
          payload: {
            ...record.payload,
            content: [
              {
                type: 'output_text',
                text: 'Before sk-01234567',
              },
              {
                type: 'output_text',
                text: '89abcdef after',
              },
            ],
          },
        },
        offset: 200,
      })
      expect(splitSecret.map(entry => entry.text).join('')).toBe('Before [redacted] after')
    }

    expect(recordEntries({
      record,
      offset: 900,
      tools: false,
      thinking: false,
    }).map(entry => entry.id))
      .toEqual(entries.map(entry => entry.id))
    expect(recordEntries({
      record,
      offset: 200,
      session: 'session-one',
      tools: false,
      thinking: false,
    })
      .map(entry => entry.id)).toEqual([
      'session-one:native-message:1',
      'session-one:native-message:3',
    ])
    expect(recordEntries({
      record,
      offset: 900,
      session: 'session-two',
      tools: false,
      thinking: false,
    })
      .map(entry => entry.id)).toEqual([
      'session-two:native-message:1',
      'session-two:native-message:3',
    ])
    const replies = liveReplies()
    replies.start({})
    replies.update({
      id: provider === 'codex' ? 'native-message' : 'native-message:1',
      text: 'Same',
    })
    replies.update({
      id: 'other-message:0',
      text: 'Same words',
    })
    const page: ThreadPage = {
      card: 'task',
      entries,
      route: false,
      watching: 'unknown',
    }
    const combined = replies.page({ page })
    expect(combined.entries.map(entry => entry.text)).toEqual([
      'Same words',
      'Same words',
      'Same words',
    ])
    expect(combined.entries.map(entry => entry.id)).toEqual([
      'native-message:1',
      'native-message:3',
      'other-message:0',
    ])

    const live = liveReplies()
    live.start({})
    live.update({
      id: provider === 'codex' ? 'native-message' : 'native-message:1',
      text: LONG_REPLY,
    })
    const overlay = live.page({
      page: {
        ...page,
        entries: [],
      },
    })
    const restored = mergeThreadPages({
      before: overlay,
      latest: page,
      olderPage: true,
    })
    expect(restored.entries.map(entry => entry.text)).toEqual([
      'Same words',
      'Same words',
    ])
    const retained = mergeThreadPages({
      before: page,
      latest: overlay,
      olderPage: true,
    })
    expect(retained.entries).toEqual(restored.entries)
    const refreshed = mergeThreadPages({
      before: page,
      latest: {
        ...page,
        entries: page.entries.map(entry => ({
          ...entry,
          text: 'Fresh saved words',
        })),
      },
      olderPage: true,
    })
    expect(refreshed.entries.map(entry => entry.text)).toEqual([
      'Fresh saved words',
      'Fresh saved words',
    ])
  },
)

test(
  'a conversation open while its source changes between transcript and chat log shows each answer once',
  () => {
    const session = 'pi:open-session'
    const row = {
      offset: 966,
      kind: 'message' as const,
      role: 'assistant',
      session,
      at: '2026-12-01T10:00:00.000Z',
    }
    const answer = `${session}:pi-message:answer`
    const pageOf = ({
      entries,
      logged,
    }: {
      entries: ThreadPage['entries']
      logged: boolean
    }): ThreadPage => ({
      card: TITAN_CARD,
      session,
      entries,
      logged: logged || undefined,
      older: 'n0;r',
      route: false,
      watching: 'unknown',
    })
    const transcript = pageOf({
      logged: false,
      entries: [
        {
          ...row,
          id: `${session}:entry.0`,
          messageId: answer,
          part: 0,
          text: 'The first part. ',
        },
        {
          ...row,
          id: `${session}:entry.1000`,
          messageId: answer,
          part: 1000,
          text: 'The second part.',
        },
      ],
    })
    const log = pageOf({
      logged: true,
      entries: [
        {
          ...row,
          id: answer,
          text: 'The first part. The second part.',
        },
      ],
    })

    const read = () => {
      throw new Error('Both pages hold the same answer, so no older page is needed')
    }

    const shown = ({
      history,
      latest,
    }: {
      history: ThreadPage
      latest: ThreadPage
    }) => joinLatest({
      history,
      latest,
      read,
    }).entries.map(entry => entry.text).join('')

    expect(shown({
      history: transcript,
      latest: log,
    })).toBe('The first part. The second part.')
    expect(shown({
      history: log,
      latest: transcript,
    })).toBe('The first part. The second part.')
    expect(shown({
      history: transcript,
      latest: transcript,
    })).toBe('The first part. The second part.')

    const secondPart = {
      ...transcript,
      entries: transcript.entries.slice(1),
    }
    const beforeSecondPart = mergeThreadPages({
      before: secondPart,
      latest: log,
      olderPage: true,
    })
    expect(beforeSecondPart.entries.map(entry => entry.text)).toEqual(['The first part. The second part.'])

    const earlier = pageOf({
      logged: false,
      entries: [
        {
          ...row,
          id: 'earlier',
          text: 'Earlier answer.',
        },
      ],
    })
    const olderTranscript = {
      ...transcript,
      older: undefined,
      entries: transcript.entries.map(entry => ({
        ...entry,
        text: 'Stale part.',
      })),
    }
    const joined = joinLatest({
      history: earlier,
      latest: log,
      read: () => olderTranscript,
    })

    expect(joined.entries.map(entry => entry.text)).toContain('The first part. The second part.')
    expect(joined.entries.map(entry => entry.text)).not.toContain('Stale part.')
  },
)

test(
  'refresh fills a transcript gap despite an overlapping owner receipt when no native row was kept',
  () => {
    const saved = ({
      id,
      offset,
    }: {
      id: string
      offset: number
    }) => ({
      id,
      offset,
      kind: 'message' as const,
      role: 'assistant',
      text: id,
      at: new Date(offset).toISOString(),
    })
    const first = saved({
      id: 'first',
      offset: 1,
    })
    const missed = saved({
      id: 'missed',
      offset: 2,
    })
    const newest = saved({
      id: 'newest',
      offset: 3,
    })
    const receipt = {
      id: 'reply:owner',
      kind: 'message' as const,
      role: 'You',
      text: 'Owner request',
      at: new Date(4).toISOString(),
    }
    const history: ThreadPage = {
      card: 'task',
      entries: [receipt],
      route: false,
      watching: 'unknown',
    }
    const refreshed = joinLatest({
      history,
      latest: {
        ...history,
        entries: [
          newest,
          receipt,
        ],
        older: 'n3:0;r',
      },
      read: () => ({
        ...history,
        entries: [
          first,
          missed,
        ],
      }),
    })

    expect(refreshed.entries.map(entry => entry.id)).toEqual([
      first.id,
      missed.id,
      newest.id,
      receipt.id,
    ])
  },
)

test(
  'split Claude records preserve global native block positions when read from an older-page boundary',
  () => {
    const path = join(
      process.env.TMPDIR!,
      'split-native-blocks.jsonl',
    )
    const content = [
      {
        type: 'text',
        text: 'Same words',
      },
      {
        type: 'thinking',
        thinking: 'Hidden thought',
      },
      {
        type: 'tool_use',
        id: 'split-call',
        name: 'Read',
        input: {},
      },
      {
        type: 'text',
        text: 'Same words',
      },
    ]
    const records = content.map((
      block,
      index,
    ) => ({
      type: 'assistant',
      uuid: `split-record-${index}`,
      message: {
        id: 'split-message',
        content: [block],
      },
    }))
    const lines = records.map(record => JSON.stringify(record) + '\n')
    writeFileSync(
      path,
      lines.join(''),
    )
    const entries = records.flatMap((
      record,
      index,
    ) => recordEntries({
      path,
      record,
      offset: Buffer.byteLength(lines.slice(
        0,
        index,
      ).join('')),
      tools: false,
      thinking: false,
      session: 'split-session',
    }))
    expect(entries.map(entry => entry.id)).toEqual([
      'split-session:split-message:0',
      'split-session:split-message:3',
    ])
    expect(entries.map(entry => entry.text)).toEqual([
      'Same words',
      'Same words',
    ])
  },
)

test(
  'Claude blocks keep their number across a side chain and an attachment and start again after a tool result, read in one go or after a jump',
  () => {
    const said = ({
      id,
      texts,
      isSidechain,
    }: {
      id: string
      texts: string[]
      isSidechain?: boolean
    }) => ({
      type: 'assistant',
      isSidechain,
      message: {
        id,
        content: texts.map(text => ({
          type: 'text',
          text,
        })),
      },
    })
    const records = [
      said({
        id: 'first',
        texts: [
          'first 0',
          'first 1',
        ],
      }),
      {
        type: 'attachment',
        attachment: {},
      },
      said({
        id: 'side',
        texts: ['side'],
        isSidechain: true,
      }),
      said({
        id: 'first',
        texts: ['first 2'],
      }),
      said({
        id: 'second',
        texts: ['second 0'],
      }),
      said({
        id: 'second',
        texts: ['second 1'],
      }),
      {
        type: 'user',
        message: { content: [] },
      },
      said({
        id: 'second',
        texts: ['second again 0'],
      }),
    ]

    const numbered = ({
      name,
      skip,
    }: {
      name: string
      skip?: number[]
    }) => {
      const path = join(
        process.env.TMPDIR!,
        name,
      )
      writeFileSync(
        path,
        records.map(record => JSON.stringify(record) + '\n').join(''),
      )
      const read = readTranscript({
        cursor: {
          source: path,
          identity: '',
          pos: 0,
        },
      })!

      return read.lines.filter((
        _,
        index,
      ) => !skip?.includes(index)).flatMap(line => recordEntries({
        path,
        record: line.record,
        offset: line.pos,
        end: line.end,
      }))
        .map(entry => `${entry.text} = ${entry.block}`)
    }

    expect(numbered({ name: 'blocks-in-one-go.jsonl' })).toEqual([
      'first 0 = 0',
      'first 1 = 1',
      'side = 0',
      'first 2 = 2',
      'second 0 = 0',
      'second 1 = 1',
      'second again 0 = 0',
    ])
    expect(numbered({
      name: 'blocks-after-a-jump.jsonl',
      skip: [
        1,
        2,
        3,
        4,
      ],
    })).toEqual([
      'first 0 = 0',
      'first 1 = 1',
      'second 1 = 1',
      'second again 0 = 0',
    ])
  },
)

test(
  'a Titan chat with more saved messages than a page is first built from still pages through every one of them, once and in order',
  async () => {
    const titan = await othrys.titan()
    const turn = othrys.claude.plan({
      titan: titan.id,
      text: 'queued message 1',
      reply: 'Reading.',
      hold: true,
    })
    await titan.chat({ text: 'queued message 1' })
    const firstLongMessage = QUEUED_MESSAGES / 2
    const texts = Array.from(
      { length: QUEUED_MESSAGES },
      (
        _,
        index,
      ) => `queued message ${index + 1}${index >= firstLongMessage ? LONG_QUEUED_MESSAGE_SUFFIX : ''}`,
    )

    for (const text of texts.slice(1)) {
      await titan.owner({
        args: [
          'titan',
          'send',
          '--text',
          text,
        ],
      })
    }

    const page = await titan.page()
    const read = async ({ older }: { older: string[] }) => (await page.send({
      name: 'thread',
      args: [
        TITAN_CARD,
        ...older,
      ],
    }) as unknown as ThreadReceipt).thread

    try {
      const newest = await read({ older: [] })
      const newestTexts = newest.conversation.entries.map(entry => entry.text)
      expect(newestTexts.at(-1)).toBe(texts.at(-1))
      expect(newestTexts).toEqual(texts.slice(-newestTexts.length))
      expect(newestTexts.length).toBeLessThan(QUEUED_MESSAGES)
      let loaded = newest

      for (let pages = 0; loaded.older && pages < QUEUED_MESSAGES; pages += 1) {
        loaded = await read({ older: [loaded.older] })
      }

      expect(loaded.older).toBeUndefined()
      expect(loaded.conversation.entries.map(entry => entry.text)).toEqual(texts)
      const waitingMessages = loaded.conversation.entries.slice(1)
      expect(new Set(waitingMessages.map(entry => entry.receipt))).toEqual(new Set(['queued']))
    } finally {
      page.close()
      turn.release()
    }
  },
)

test(
  'messages stored at one moment without their place in the queue keep the order they were written in, also when they stand on two pages',
  () => {
    const pageWith = ({ id }: { id: string }): ThreadPage => ({
      card: TITAN_CARD,
      entries: [],
      route: true,
      watching: 'unknown',
      messages: [
        {
          id,
          action: 'send',
          text: id,
          at: '2026-12-26T10:00:00.000Z',
          actor: 'web',
          titan: 'default',
        },
      ],
    })
    const older = pageWith({ id: 'written-first' })
    const newer = pageWith({ id: 'a-written-second' })
    const order = ({ page }: { page: ThreadPage }) => page.messages?.map(message => message.id)

    expect(order({
      page: mergeThreadPages({
        before: newer,
        latest: older,
        olderPage: true,
      }),
    })).toEqual([
      'written-first',
      'a-written-second',
    ])
    expect(order({
      page: mergeThreadPages({
        before: older,
        latest: newer,
      }),
    })).toEqual([
      'written-first',
      'a-written-second',
    ])
  },
)
