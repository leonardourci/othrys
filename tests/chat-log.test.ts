import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, test } from 'vitest'
import { othrysHome } from '#store/paths.ts'
import { startOthrys, until, type Othrys, type Titan } from './setup/othrys.ts'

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
}

test(
  'the chat log holds the owner\'s messages and Titan\'s replies in order, pages back from its end, filters by kind, and expands a long reply',
  async () => {
    const titan = await othrys.titan()
    const long = `Here is the plan. ${'It has many steps. '.repeat(40)}Done.`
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
