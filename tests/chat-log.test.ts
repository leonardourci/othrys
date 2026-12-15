import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, test } from 'vitest'
import { appendChat } from '#chat/log.ts'
import { othrysHome } from '#store/paths.ts'
import { othrys as runCli, startOthrys, until, type Othrys, type Titan } from './setup/othrys.ts'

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
  'the chat log holds the owner\'s messages and Titan\'s replies in order, pages back from its end, filters by kind, and expands a long reply',
  async () => {
    const titan = await othrys.titan()
    const page = await titan.page()
    await page.send({
      name: 'thread',
      args: ['$titan'],
    })
    const preview = `Here is the plan. ${'a'.repeat(281)}🌍`
    const long = `${preview}${'It has many steps. '.repeat(40)}Done.`
    await converse({
      titan,
      waitForLoggedTurn: true,
      turns: [
        {
          text: 'first question',
          reply: 'first answer',
        },
        {
          text: 'second question',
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
    const pointer = /\[full: (\S+)\]/.exec(replies.lines[1])?.[1]
    expect.assert(pointer)
    expect(words({ output: replies })[1]).toBe(`${preview} [full: ${pointer}]`)
    expect(replies.lines[1].length).toBeLessThan(long.length)
    expect((await chat({
      titan,
      args: [
        '--expand',
        pointer,
      ],
    })).text).toBe(long)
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

test.each([
  { priorRecovery: false },
  { priorRecovery: true },
])(
  'a restart recovers an unseen turn once after a later page was logged (prior recovery: $priorRecovery)',
  async ({ priorRecovery }) => {
    const titan = await othrys.titan()
    const page = await titan.page()
    await page.send({
      name: 'thread',
      args: ['$titan'],
    })
    const liveSession = await converse({
      titan,
      turns: [
        {
          text: 'while watching',
          reply: 'seen live',
        },
      ],
    })
    await until({
      what: 'the live entries to reach the chat log',
      check: async () => ((await chat({ titan })).lines ?? []).length === 2,
    })
    page.close()

    if (priorRecovery) {
      await othrys.restart({ restored: titan })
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
    const threeHoursLater = new Date(Date.now() + 3 * 3_600_000)
    await appendChat({
      titanId: titan.id,
      entries: [
        {
          id: 'later-page',
          at: threeHoursLater.toISOString(),
          kind: 'milestone',
          text: 'A later page',
        },
      ],
    })
    expect(words({ output: await chat({ titan }) })).toHaveLength(3)

    await othrys.restart({ restored: titan })
    await until({
      what: 'the catch-up to add the unseen turn',
      check: async () => ((await chat({ titan })).lines ?? []).length >= 5,
    })

    expect(words({ output: await chat({ titan }) })).toEqual([
      expect.stringContaining('while watching'),
      expect.stringContaining('seen live'),
      expect.stringContaining('A later page'),
      expect.stringContaining('while nobody looked'),
      expect.stringContaining('unseen reply'),
    ])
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
      titanId: titan.id,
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
      `${note} [full: ${pointer}]`,
    ])
    expect((await chat({
      titan,
      args: [
        '--expand',
        pointer,
      ],
    })).text).toBe(result)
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
    expect(words({ output: lastTool })).toEqual([`${note} [full: ${pointer}]`])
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
      titanId: titan.id,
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
