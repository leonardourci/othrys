// Runs for: apps/server/chat, apps/server/messages, apps/web/src/accounts, apps/web/src/chat, apps/web/src/tasks
// Holds: the chat of an open card does what Titan's chat does: it names whose progress a fold holds, shows how full the worker's context is, and takes a message while the connection is lost, which shows at once and reaches the worker once.
import { beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { openTitan } from '../setup/browser/page.ts'
import { startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'
import { appendRecords } from '../setup/transcripts.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

const openCard = async ({
  page,
  titan,
  key,
}: {
  page: Page
  titan: Titan
  key: string
}) => {
  const { id } = await titan.task({ key })
  await page.locator(`[data-column] [data-card="${id}"]`).click()
  const card = page.locator(`[data-floating-card="${id}"]`)
  await card.waitFor()

  return card
}

test(
  'the chat of a card names its worker\'s progress and shows how full the worker\'s context is',
  async () => {
    const titan = await othrys.titan()
    const { worker } = await titan.startTask({ key: 'fence' })
    await appendRecords({
      session: worker,
      records: [
        'Looking for the green paint',
        'The fence is painted',
      ].map(text => ({
        type: 'assistant' as const,
        content: [
          {
            type: 'text',
            text,
          },
        ],
      })),
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    const card = await openCard({
      page,
      titan,
      key: 'fence',
    })
    await card.getByText('The fence is painted').waitFor()
    await card.locator('summary').filter({ hasText: 'Worker’s progress' })
      .waitFor()
    await card.getByRole(
      'img',
      { name: /^Context window \d+% used$/ },
    ).waitFor()
  },
)

test(
  'a message written in a card while the connection is lost shows at once and reaches the worker once',
  async () => {
    const titan = await othrys.titan()
    const { worker } = await titan.startTask({ key: 'hedge' })
    let online = true
    let dropConnection = () => {}
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      beforeLoad: async ({ page }) => {
        await page.routeWebSocket(
          /\/ws(\?|$)/,
          async socket => {
            if (!online) {
              await socket.close()

              return
            }

            socket.connectToServer()

            dropConnection = () => {
              online = false
              void socket.close()
            }
          },
        )
      },
    })
    const card = await openCard({
      page,
      titan,
      key: 'hedge',
    })
    const field = card.getByRole(
      'textbox',
      {
        name: 'Message worker',
        exact: true,
      },
    )
    await field.waitFor()
    dropConnection()
    await page.getByText('Connection lost. Reconnecting automatically.').waitFor()

    await field.fill('Leave the nest alone')
    await page.keyboard.press('Enter')
    const sent = card.locator('.message-row').filter({ hasText: 'Leave the nest alone' })
    await sent.waitFor()
    expect(await field.innerText()).toBe('')

    online = true
    await until({
      what: 'the worker to answer the message',
      check: () => worker.received.some(text => text.includes('Leave the nest alone'))
        && worker.answered === worker.received.length,
    })
    expect(worker.received.filter(text => text.includes('Leave the nest alone'))).toHaveLength(1)
    await expect.poll(() => sent.count()).toBe(1)
  },
)
