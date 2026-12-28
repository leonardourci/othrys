// Runs for: apps/server/chat, apps/server/messages, apps/web/src/chat
// Holds: an agent reads a comment as the quote and the owner's words, with no ids, command or link, while the saved message keeps them for the page.
import { beforeAll, expect, test } from 'vitest'
import { commentReply } from '#web-chat/chat.ts'
import type { ThreadPage } from '#chat/transcripts-read.ts'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

const comment = ({
  number,
  quote,
  words,
}: {
  number: number
  quote: string
  words: string
}) => ({
  id: `ad8e18f6-4210-4f78-b472-ff62a401a00${number}`,
  messageId: `answer-${number}`,
  reference: `session:answer-${number}`,
  at: `2026-12-2${number}T10:00:00.000Z`,
  block: 0,
  offset: 0,
  quote,
  text: words,
})

const PRICE = comment({
  number: 1,
  quote: 'The monthly price stays hidden',
  words: 'Show it beside the plan name.',
})
const TOTAL = comment({
  number: 2,
  quote: 'The yearly total comes first',
  words: 'Put it below.',
})

const ONE = `## Comments on your reply from 2026-12-21T10:00:00.000Z

### Comment 1
> The monthly price stays hidden

Show it beside the plan name.`

const TWO_GROUPS = `${ONE}

## Comments on your reply from 2026-12-22T10:00:00.000Z

### Comment 1
> The yearly total comes first

Put it below.`

const DRAWING = `## Comments on your drawing "Limits of an account", version 1

Places in the page:
- 1: "#monthly"

### Comment 1
> $12

Put it beside its plan.`

test.for([
  {
    name: 'one comment',
    comments: [PRICE],
    read: ONE,
  },
  {
    name: 'two groups',
    comments: [
      PRICE,
      TOTAL,
    ],
    read: TWO_GROUPS,
  },
  {
    name: 'a drawing',
    comments: [
      {
        ...comment({
          number: 3,
          quote: '$12',
          words: 'Put it beside its plan.',
        }),
        drawing: {
          name: 'prices',
          title: 'Limits of an account',
          version: 1,
          selector: '#monthly',
        },
      },
    ],
    read: DRAWING,
  },
])(
  'Titan and a worker read $name without ids, while the page keeps them',
  async ({
    comments,
    read,
  }) => {
    const titan = await othrys.titan()
    const { worker } = await titan.startTask({ key: 'prices' })
    const { id } = await titan.task({ key: 'prices' })
    const session = await titan.chat({ text: 'Prepare the prices' })
    const text = commentReply({
      draft: '',
      comments,
    })

    await titan.owner({
      args: [
        'send',
        '--text',
        text,
      ],
    })
    await titan.owner({
      args: [
        'task',
        'send',
        id,
        '--harness',
        'claude',
        '--text',
        text,
      ],
    })

    for (const agent of [
      session,
      worker,
    ]) {
      await until({
        what: 'the agent to hear the comments',
        check: () => agent.received.some(input => input.includes(comments.at(-1)!.text)),
      })
      const heard = agent.received.join('\n')

      expect(heard).toContain(read)
      expect(heard).not.toMatch(/Note reference|Message reference|othrys-note|Read surrounding|below its note link|ad8e18f6/)
    }

    const page = await titan.page()

    for (const card of [
      '$titan',
      id,
    ]) {
      const shown = await page.send({
        name: 'thread',
        args: [card],
      }) as unknown as { thread: ThreadPage }

      expect({
        card,
        texts: [
          ...shown.thread.entries,
          ...shown.thread.conversation?.entries ?? [],
        ].map(entry => entry.text),
      }).toMatchObject({ texts: expect.arrayContaining([text]) })
    }

    await page.close()
  },
)
