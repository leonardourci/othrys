import { appendFileSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, test } from 'vitest'
import { baselineNewChatLog } from '#chat/feed.ts'
import { appendChat } from '#chat/log.ts'
import { loadTitan } from '#core/store.ts'
import { othrysHome } from '#store/paths.ts'
import { transcriptPath } from '#workers/claude.ts'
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
}: {
  titan: Titan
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
  }

  return session
}

test(
  'the chat log holds the owner\'s messages and Titan\'s replies in order, pages back from its end, filters by kind, and expands a long reply',
  async () => {
    const titan = await othrys.titan()
    const preview = `Here is the plan. ${'a'.repeat(281)}🌍`
    const long = `${preview}${'It has many steps. '.repeat(40)}Done.`
    await converse({
      titan,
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
  },
)

test(
  'first capture skips existing history and preserves transcript order for a tool and reply with the same timestamp',
  async () => {
    const titan = await othrys.titan()
    const session = await converse({
      titan,
      turns: [
        {
          text: 'Old question',
          reply: 'Old answer',
        },
      ],
    })
    const path = transcriptPath({
      cwd: session.cwd,
      session: session.id,
      folder: session.env.CLAUDE_CONFIG_DIR,
    })
    await othrys.restart({
      restored: titan,
      whileStopped: () => rmSync(
        join(
          othrysHome(),
          'titans',
          titan.id,
          'chat',
        ),
        { recursive: true },
      ),
    })
    const timestamp = new Date().toISOString()
    const records = [
      {
        type: 'user',
        timestamp,
        message: {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'lookup',
              content: 'Found one match',
            },
          ],
        },
      },
      {
        type: 'assistant',
        timestamp,
        message: {
          role: 'assistant',
          content: [
            {
              type: 'text',
              text: 'Here is the match',
            },
          ],
        },
      },
    ]
    appendFileSync(
      path,
      records.map(record => `${JSON.stringify(record)}\n`).join(''),
    )
    await until({
      what: 'the new reply to appear in chat',
      check: async () => words({ output: await chat({ titan }) }).includes('Here is the match'),
    })
    expect(words({ output: await chat({ titan }) })).toEqual([
      'tool: Found one match',
      'Here is the match',
    ])
  },
)

test(
  'a larger transcript replacing the original before the first poll is read from its start',
  async () => {
    const titan = await othrys.titan()
    const session = await converse({
      titan,
      turns: [
        {
          text: 'Original question',
          reply: 'Original reply',
        },
      ],
    })
    const path = transcriptPath({
      cwd: session.cwd,
      session: session.id,
      folder: session.env.CLAUDE_CONFIG_DIR,
    })
    const titanId = titan.id
    const { state } = loadTitan({ titanId })
    await othrys.restart({
      restored: titan,
      whileStopped: () => {
        rmSync(
          join(
            othrysHome(),
            'titans',
            titanId,
            'chat',
          ),
          { recursive: true },
        )
        baselineNewChatLog({
          titanId,
          state,
        })
        const size = statSync(path).size
        renameSync(
          path,
          `${path}.old`,
        )
        const reply = {
          type: 'assistant',
          timestamp: new Date().toISOString(),
          message: {
            role: 'assistant',
            content: [
              {
                type: 'text',
                text: 'Replacement reply',
              },
            ],
          },
        }
        writeFileSync(
          path,
          `${JSON.stringify(reply)}\n${' '.repeat(size)}\n`,
        )
      },
    })
    await until({
      what: 'the first reply in the replacement transcript',
      check: async () => words({ output: await chat({ titan }) }).includes('Replacement reply'),
    })
  },
)

test(
  'a long transcript tool result appears once and expands through its last line',
  async () => {
    const titan = await othrys.titan()
    const session = await converse({
      titan,
      turns: [
        {
          text: 'Read the report',
          reply: 'Reading the report.',
        },
      ],
    })
    const result = `Report\n${'One row of output.\n'.repeat(120)}End of report.`
    appendFileSync(
      transcriptPath({
        cwd: session.cwd,
        session: session.id,
        folder: session.env.CLAUDE_CONFIG_DIR,
      }),
      `${JSON.stringify({
        type: 'user',
        timestamp: new Date().toISOString(),
        message: {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'read-report',
              content: result,
            },
          ],
        },
      })}\n`,
    )
    const page = await until({
      what: 'the report tool result to appear in chat',
      check: async () => {
        const output = await chat({
          titan,
          args: [
            '--kinds',
            'tool',
          ],
        })

        return output.lines.length ? output : undefined
      },
    })
    expect(page.lines).toHaveLength(1)
    const pointer = /\[full: (\S+)\]/.exec(page.lines[0])?.[1]
    expect.assert(pointer)
    expect((await chat({
      titan,
      args: [
        '--expand',
        pointer,
      ],
    })).text).toBe(`tool: ${result}`)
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
          text: 'Review finished',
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
  'a lost cursor replays the transcript and adds no entry twice',
  async () => {
    const titan = await othrys.titan()
    await converse({
      titan,
      turns: [
        {
          text: 'before the crash',
          reply: 'answer before',
        },
      ],
    })
    await until({
      what: 'the chat log to hold both entries',
      check: async () => ((await chat({ titan })).lines ?? []).length === 2,
    })
    rmSync(join(
      othrysHome(),
      'titans',
      titan.id,
      'chat',
      'cursor.json',
    ))
    othrys.claude.plan({
      titan: titan.id,
      text: 'after the crash',
      reply: 'answer after',
    })
    await titan.owner({
      args: [
        'titan',
        'send',
        '--text',
        'after the crash',
      ],
    })
    await until({
      what: 'the chat log to hold the new turn',
      check: async () => ((await chat({ titan })).lines ?? []).length >= 4,
    })

    expect(words({ output: await chat({ titan }) })).toEqual([
      expect.stringContaining('before the crash'),
      expect.stringContaining('answer before'),
      expect.stringContaining('after the crash'),
      expect.stringContaining('answer after'),
    ])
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
        '--expand',
        'nonsense',
      ],
    })).error).toContain('pointer')
  },
)
