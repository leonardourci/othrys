// Runs for: apps/server/chat, apps/server/messages, apps/web/src/accounts, apps/web/src/chat, apps/web/src/tasks
// Holds: the chat of an open card does what Titan's chat does: it shows how full the worker's context is, and takes a message while the connection is lost, which shows at once and reaches the worker once. The steps of a worker's turn fold behind one line that opens them all, its last message stands in full, a running turn shows its newest step, and the time of an ended one says how long it took.
import { beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { openTitan } from '../setup/browser/page.ts'
import { startOthrys, until, type AgentSession, type Othrys, type Titan } from '../setup/othrys.ts'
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
  'the message box of a card shows how full the worker\'s context is',
  async () => {
    const titan = await othrys.titan()
    await titan.startTask({ key: 'fence' })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    const card = await openCard({
      page,
      titan,
      key: 'fence',
    })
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

const writes = ({
  worker,
  texts,
}: {
  worker: AgentSession
  texts: string[]
}) => appendRecords({
  session: worker,
  records: texts.map(text => ({
    type: 'assistant' as const,
    content: [
      {
        type: 'text',
        text,
      },
    ],
  })),
})

test(
  'a card folds the steps of its worker\'s turn behind one line and shows the newest one, running or ended',
  async () => {
    const titan = await othrys.titan()
    const { worker } = await titan.startTask({ key: 'shed' })
    const turn = othrys.claude.plan({
      titan: titan.id,
      text: 'Paint the shed',
      reply: 'The shed is painted',
      hold: true,
    })
    await titan.owner({
      args: [
        'task',
        'send',
        'shed',
        '--text',
        'Paint the shed',
        '--harness',
        'claude',
      ],
    })
    await until({
      what: 'the worker to take the message',
      check: () => worker.received.some(text => text.includes('Paint the shed')),
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    const card = await openCard({
      page,
      titan,
      key: 'shed',
    })
    const message = ({ text }: { text: string }) => card.locator('.message').getByText(
      text,
      { exact: true },
    )

    await writes({
      worker,
      texts: ['Looking for the brushes'],
    })
    await message({ text: 'Looking for the brushes' }).waitFor()
    await writes({
      worker,
      texts: [
        'Mixing the green paint',
        'Painting the door',
      ],
    })
    await message({ text: 'Painting the door' }).waitFor()
    await card.getByText('Worker’s progress · 2 updates').waitFor()
    expect(await message({ text: 'Looking for the brushes' }).count()).toBe(0)

    turn.release()
    await message({ text: 'The shed is painted' }).waitFor()
    await card.getByText('Worker’s progress · 3 updates').click()

    for (const text of [
      'Looking for the brushes',
      'Mixing the green paint',
      'Painting the door',
    ]) {
      await card.locator('.turn-progress').getByText(
        text,
        { exact: true },
      )
        .waitFor()
    }

    await message({ text: 'The shed is painted' }).waitFor()
    await message({ text: 'Paint the shed' }).waitFor()
    await card.locator('.message-row').filter({ has: message({ text: 'The shed is painted' }) })
      .locator('.turn-foot time')
      .hover()
    await page.getByRole('tooltip').filter({ hasText: 'Worked for' })
      .waitFor()
  },
)
