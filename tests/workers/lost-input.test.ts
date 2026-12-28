// Runs for: apps/server/agents, apps/server/chat, apps/server/messages, apps/server/workers
// Holds: a worker stopped before its program wrote a message down gets that message again after the restart, the brief as well as a later one, and never one its transcript holds.
import { appendFileSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, onTestFinished, test } from 'vitest'
import { flushLogs } from '#diagnostics/diagnostics.ts'
import { loadTitan } from '#store/store.ts'
import { commentReply } from '#web-chat/chat.ts'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'

const RESTARTED = 'Othrys restarted during your turn'
let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

type Harness = 'claude' | 'codex'
type Via = 'brief' | 'inbox' | 'card' | 'comment'

const LATER = {
  inbox: ({ key }: { key: string }) => [
    'send',
    '--task',
    key,
  ],
  card: ({
    key,
    harness,
  }: {
    key: string
    harness: Harness
  }) => [
    'task',
    'send',
    key,
    '--harness',
    harness,
  ],
  comment: ({
    key,
    harness,
  }: {
    key: string
    harness: Harness
  }) => [
    'task',
    'send',
    key,
    '--harness',
    harness,
  ],
}

async function cutTurn({
  harness,
  via,
  transcript,
}: {
  harness: Harness
  via: Via
  transcript({
    path,
    words,
  }: {
    path: string
    words: string
  }): void
}) {
  const titan = await othrys.titan()
  const provider = othrys[harness]
  const key = `cut-${via}`
  const words = via === 'brief' ? `Brief for ${key}` : 'Look at the second page too'
  // The page's envelope around the same words; the agent reads it without the ids.
  const sent = via === 'comment' ? commentReply({
    draft: '',
    comments: [
      {
        id: 'note-on-the-page',
        messageId: 'answer',
        at: '2026-12-21T10:00:00.000Z',
        block: 0,
        offset: 0,
        quote: 'The first page',
        text: words,
      },
    ],
  }) : words

  const hold = () => {
    const held = provider.plan({
      titan: titan.id,
      match: ({ text }) => text.includes(words),
      hold: true,
    })
    onTestFinished(() => held.release())
  }

  let folder: string

  if (via === 'brief') {
    hold()
    folder = titan.folder({ name: key })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        `Task ${key}`,
        '--key',
        key,
        '--folder',
        folder,
        '--brief',
        words,
      ],
    })
    await titan.owner({
      args: [
        'task',
        'start',
        key,
        '--harness',
        harness,
      ],
    })
  } else {
    ({ folder } = await titan.startTask({
      key,
      harness,
    }))
    hold()
    await titan.owner({
      args: [
        ...LATER[via]({
          key,
          harness,
        }),
        '--text',
        sent,
      ],
    })
  }

  const heard = ({ text }: { text: string }) => provider.sessions
    .filter(session => session.cwd === folder)
    .flatMap(session => session.received)
    .filter(received => received.includes(text)).length

  const card = () => {
    const { state } = loadTitan({ titanId: titan.id })

    return state.cards[state.keys[key]!]!
  }

  await until({
    what: 'the agent to take the message and Othrys to know it',
    check: () => heard({ text: words }) === 1 && card().agent?.transcriptPath !== undefined
      && (card().sessionActivity ?? card().activity) === 'working'
      && !card().replies?.some(reply => reply.state === 'queued' && harness === 'codex'),
  })
  await othrys.restart({
    restored: titan,
    whileStopped: () => transcript({
      path: card().agent!.transcriptPath!,
      words,
    }),
  })

  return {
    titan,
    words,
    heard,
    task: card().id,
  }
}

const CASES = ([
  'claude',
  'codex',
] as const).flatMap(harness => ([
  'brief',
  'inbox',
  'card',
  'comment',
] as const).map(via => ({
  harness,
  via,
})))

const CODEX_OWN_INSTRUCTIONS = {
  type: 'response_item',
  payload: {
    type: 'message',
    role: 'user',
    content: [
      {
        type: 'input_text',
        text: '# AGENTS.md instructions\n\n<INSTRUCTIONS>\nBe brief.\n</INSTRUCTIONS>',
      },
    ],
  },
}

const COUNTED_AS_DELIVERED = CASES.filter(({
  harness,
  via,
}) => harness === 'codex' || via !== 'card' && via !== 'comment')

test.each(COUNTED_AS_DELIVERED)(
  'a $harness worker cut before it wrote its message down ($via) gets it again once',
  async ({
    harness,
    via,
  }) => {
    const {
      titan,
      words,
      heard,
    } = await cutTurn({
      harness,
      via,
      transcript: ({
        path,
        words,
      }) => {
        const lines = readFileSync(
          path,
          'utf8',
        ).split('\n')
        const at = lines.findIndex(line => line.includes(words))
        expect(at).toBeGreaterThanOrEqual(0)
        const { timestamp } = JSON.parse(lines[at]!)
        lines.splice(
          at,
          1,
          ...(harness === 'codex' ? [
            JSON.stringify({
              ...CODEX_OWN_INSTRUCTIONS,
              timestamp,
            }),
          ] : []),
        )
        writeFileSync(
          path,
          lines.join('\n'),
        )
      },
    })
    await until({
      what: 'the resumed worker to get the message again',
      check: () => heard({ text: words }) === 2,
    })
    await othrys.restart({ restored: titan })
    expect(heard({ text: words })).toBe(2)
  },
)

test.each(CASES)(
  'a $harness worker whose transcript holds its message ($via) is only told to go on',
  async ({
    harness,
    via,
  }) => {
    const {
      words,
      heard,
    } = await cutTurn({
      harness,
      via,
      transcript: () => {},
    })
    await until({
      what: 'the resumed worker to be told of the restart',
      check: () => heard({ text: RESTARTED }) === 1,
    })
    expect(heard({ text: words })).toBe(1)
  },
)

test(
  'a worker\'s message is found behind a line longer than one read of its transcript',
  async () => {
    const {
      words,
      heard,
    } = await cutTurn({
      harness: 'codex',
      via: 'inbox',
      transcript: ({ path }) => appendFileSync(
        path,
        `${JSON.stringify({
          type: 'event_msg',
          payload: {
            type: 'hook_output',
            text: 'x'.repeat(200_000),
          },
        })}\n`,
      ),
    })
    await until({
      what: 'the resumed worker to be told of the restart',
      check: () => heard({ text: RESTARTED }) === 1,
    })
    expect(heard({ text: words })).toBe(1)
  },
)

test(
  'a worker whose transcript cannot be read is told to go on, and the log says so',
  async () => {
    const {
      words,
      heard,
      task,
    } = await cutTurn({
      harness: 'codex',
      via: 'card',
      transcript: ({ path }) => renameSync(
        path,
        `${path}.gone`,
      ),
    })
    await until({
      what: 'the resumed worker to be told of the restart',
      check: () => heard({ text: RESTARTED }) === 1,
    })
    expect(heard({ text: words })).toBe(1)
    await flushLogs()
    const folder = join(
      process.env.OTHRYS_HOME!,
      'logs',
    )
    const lines = readdirSync(folder).filter(name => name.endsWith('.jsonl'))
      .flatMap(name => readFileSync(
        join(
          folder,
          name,
        ),
        'utf8',
      ).split('\n'))
      .filter(line => line.includes('"operation":"turn.input-check"'))
      .map(line => JSON.parse(line))
    expect(lines).toContainEqual(expect.objectContaining({
      level: 'warn',
      taskId: task,
    }))
  },
)
