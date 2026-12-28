// Runs for: apps/web/src/chat, apps/server/chat
// Holds: a reply to one comment alone shows that comment above it without any mark from the agent, and a reply to several shows as plain text.
import { beforeAll, expect, test } from 'vitest'
import { commentReply } from '#web-chat/chat.ts'
import { startOthrys, type Othrys } from '../setup/othrys.ts'
import { openTitan } from '../setup/browser/page.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

const comment = ({ number }: { number: number }) => ({
  id: `ad8e18f6-4210-4f78-b472-ff62a401a00${number}`,
  messageId: `answer-${number}`,
  at: `2026-12-2${number}T10:00:00.000Z`,
  block: 0,
  offset: 0,
  quote: `The price of plan ${number}`,
  text: `Show price ${number} beside the name.`,
})

test(
  'only a reply to a single comment shows it above the reply',
  async () => {
    const titan = await othrys.titan()
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      reducedMotion: true,
    })

    const ask = async ({
      numbers,
      reply,
    }: {
      numbers: number[]
      reply: string
    }) => {
      const text = commentReply({
        draft: '',
        comments: numbers.map(number => comment({ number })),
      })
      othrys.claude.plan({
        titan: titan.id,
        text: 'Show price',
        reply,
      })
      await titan.owner({
        args: [
          'send',
          '--text',
          text,
        ],
      })

      return page.locator('.message-row').filter({ hasText: reply })
    }

    const one = await ask({
      numbers: [1],
      reply: 'The first price now shows.',
    })
    await one.waitFor()
    await expect.poll(() => page.locator('.messages').innerText()).toContain('↳ Your note on')
    await one.locator('[data-note-context]').getByText(
      'Show price 1 beside the name.',
      { exact: true },
    )
      .waitFor()
    expect(await one.locator('[data-note-context]').innerText()).toContain('The price of plan 1')

    const several = await ask({
      numbers: [
        2,
        3,
      ],
      reply: 'Both prices now show.',
    })
    await several.waitFor()
    expect(await several.locator('[data-note-context]').count()).toBe(0)
  },
)
