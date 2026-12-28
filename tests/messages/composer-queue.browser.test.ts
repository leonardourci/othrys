// Runs for: apps/server/chat, apps/server/messages, apps/server/titan, apps/web/src/chat, apps/web/src/tasks
import { beforeAll, expect, onTestFinished, test } from 'vitest'
import type { Locator, Page } from 'playwright-core'
import { loadTitan } from '#store/store.ts'
import { commentReply } from '#web-chat/chat.ts'
import { startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'
import { openTitan } from '../setup/browser/page.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

const PHONE = {
  width: 390,
  height: 844,
}
const NARROW_PHONE = {
  width: 360,
  height: 740,
}
const MANY_QUEUED = 16

const workspaceOf = ({ page }: { page: Page }) => page.locator('[data-titan-workspace][data-active=true]')

const titanChatOf = ({ page }: { page: Page }) => workspaceOf({ page }).locator('.titan-chat')

const fieldOf = ({
  scope,
  name,
}: {
  scope: Locator
  name: string
}) => scope.getByRole(
  'textbox',
  {
    name,
    exact: true,
  },
)

const queueOf = ({ scope }: { scope: Locator }) => scope.getByRole(
  'list',
  {
    name: 'Queued messages',
    exact: true,
  },
)

const rowOf = ({
  scope,
  text,
}: {
  scope: Locator
  text: string
}) => queueOf({ scope }).getByRole('listitem')
  .filter({ hasText: text })

const queuedTexts = async ({ scope }: { scope: Locator }) =>
  (await queueOf({ scope }).getByRole('listitem')
    .allInnerTexts()).map(text => text.trim())

const button = ({
  scope,
  name,
}: {
  scope: Locator
  name: string | RegExp
}) => scope.getByRole(
  'button',
  {
    name,
    exact: typeof name === 'string',
  },
)

const queueLineOf = ({ scope }: { scope: Locator }) => scope.getByRole(
  'button',
  { name: /^\d+ (queued|held) · / },
)

const openQueue = async ({ scope }: { scope: Locator }) => {
  await queueLineOf({ scope }).click()
  await queueOf({ scope }).waitFor()
}

const regionOf = ({ scope }: { scope: Locator }) => scope.getByRole(
  'region',
  { name: 'Message queue' },
)

const focused = ({ locator }: { locator: Locator }) =>
  locator.evaluate(element => element === document.activeElement)

const queueText = ({
  titan,
  text,
}: {
  titan: Titan
  text: string
}) => titan.owner({
  args: [
    'send',
    '--queue',
    '--text',
    text,
  ],
})

const titanInputs = ({ titan }: { titan: Titan }) => othrys.claude.sessions
  .filter(session => session.env.OTHRYS_TITAN === titan.id && session.env.OTHRYS_ACTOR === 'titan')
  .flatMap(session => session.received)

const inputsWith = ({
  titan,
  text,
}: {
  titan: Titan
  text: string
}) => titanInputs({ titan }).filter(input => input.includes(text))

const busyTitan = async () => {
  const titan = await othrys.titan()
  await titan.chat({ text: 'Begin' })
  await until({
    what: 'Titan to finish its first turn',
    check: () => othrys.home().scopes[titan.id]?.queue.chat?.working === false,
  })
  const busy = othrys.claude.plan({
    titan: titan.id,
    text: 'A long task',
    hold: true,
  })
  await titan.chat({ text: 'A long task' })

  return {
    titan,
    busy,
  }
}

const queuedCount = ({
  scope,
  count,
}: {
  scope: Locator
  count: number
}) => scope.getByRole(
  'button',
  { name: new RegExp(`^${count} queued · `) },
)

const queueByKey = async ({
  page,
  scope,
  field,
  text,
  count = 1,
}: {
  page: Page
  scope: Locator
  field: Locator
  text: string
  count?: number
}) => {
  await field.fill(text)
  await page.keyboard.press('ControlOrMeta+Enter')
  await (count === 1 ? rowOf({
    scope,
    text,
  }) : queuedCount({
    scope,
    count,
  })).waitFor()
}

const enterWhileWorking = ({
  titan,
  way,
}: {
  titan: Titan
  way: 'now' | 'queue'
}) => titan.owner({
  args: [
    'settings',
    'set',
    '--json',
    JSON.stringify({ enterWhileWorking: way }),
  ],
})

test(
  'while Titan works, queued messages wait above the composer, can be edited, reordered, sent now or removed, and the rest reach Titan together in their order once the turn ends',
  async () => {
    const {
      titan,
      busy,
    } = await busyTitan()
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      reducedMotion: true,
    })
    const chat = titanChatOf({ page })
    const conversation = workspaceOf({ page }).getByRole(
      'region',
      { name: 'Titan conversation' },
    )
    const field = fieldOf({
      scope: chat,
      name: 'Reply to Titan',
    })
    const hint = chat.getByText(/^⏎ send now · (⌘|Ctrl\+)⏎ queue$/)
    await hint.waitFor()
    const hintBox = (await hint.boundingBox())!
    const sendBox = (await button({
      scope: chat,
      name: 'Send reply',
    }).boundingBox())!
    const statusBox = (await chat.getByRole(
      'status',
      { name: 'Titan status' },
    ).boundingBox())!
    expect(hintBox.x + hintBox.width).toBeGreaterThan(sendBox.x)
    expect(statusBox.x + statusBox.width).toBeLessThan(hintBox.x)

    await queueByKey({
      page,
      scope: chat,
      field,
      text: 'Use the card component',
    })
    await field.fill('Add an empty state')
    await button({
      scope: chat,
      name: 'More ways to send',
    }).click()
    const chevron = button({
      scope: chat,
      name: 'More ways to send',
    }).locator('[data-open]')
    await chevron.waitFor()
    await button({
      scope: page.getByRole(
        'menu',
        { name: 'Ways to send' },
      ),
      name: /^Queue/,
    }).click()
    await queuedCount({
      scope: chat,
      count: 2,
    }).waitFor()
    await chevron.waitFor({ state: 'detached' })

    for (const [
      index,
      text,
    ] of [
        'Drop the old styles',
        'Keep the toggle on the right',
      ].entries()) {
      await queueByKey({
        page,
        scope: chat,
        field,
        text,
        count: index + 3,
      })
    }

    await queueLineOf({ scope: chat }).filter({ hasText: '4 queued · next: Use the card component' })
      .waitFor()
    expect(await conversation.getByText('Add an empty state').count()).toBe(0)
    expect(inputsWith({
      titan,
      text: 'Use the card component',
    })).toEqual([])

    await openQueue({ scope: chat })
    expect(await queuedTexts({ scope: chat })).toEqual([
      'Use the card component',
      'Add an empty state',
      'Drop the old styles',
      'Keep the toggle on the right',
    ])

    const first = rowOf({
      scope: chat,
      text: 'Use the card component',
    })
    await first.locator('[data-queue-message]').click()
    const editor = fieldOf({
      scope: first,
      name: 'Edit queued message',
    })
    await editor.fill('Use the card component, with a border')
    await queueLineOf({ scope: chat }).click()
    expect(await editor.innerText()).toBe('Use the card component, with a border')
    await editor.press('Enter')
    await editor.waitFor({ state: 'detached' })

    const grip = button({
      scope: rowOf({
        scope: chat,
        text: 'Keep the toggle on the right',
      }),
      name: 'Reorder queued message',
    })

    const firstRow = rowOf({
      scope: chat,
      text: 'Use the card component, with a border',
    })
    await firstRow.waitFor()
    const from = (await grip.boundingBox())!
    const to = (await firstRow.boundingBox())!
    const x = from.x + from.width / 2
    await page.mouse.move(
      x,
      from.y + from.height / 2,
    )
    await page.mouse.down()
    await page.mouse.move(
      x,
      to.y + 2,
      { steps: 12 },
    )
    await page.mouse.up()

    await expect.poll(() => queuedTexts({ scope: chat })).toEqual([
      'Keep the toggle on the right',
      'Use the card component, with a border',
      'Add an empty state',
      'Drop the old styles',
    ])

    await button({
      scope: rowOf({
        scope: chat,
        text: 'Drop the old styles',
      }),
      name: 'Remove queued message',
    }).click()
    await expect.poll(() => field.textContent()).toBe('Drop the old styles')
    await field.fill('Check the header first')
    await page.keyboard.press('Enter')
    await conversation.locator('.message-row')
      .filter({ hasText: 'Check the header first' })
      .waitFor()
    await button({
      scope: rowOf({
        scope: chat,
        text: 'Add an empty state',
      }),
      name: 'Send queued message now',
    }).click()
    await expect.poll(() => queuedTexts({ scope: chat })).toEqual([
      'Keep the toggle on the right',
      'Use the card component, with a border',
    ])

    const sentLast = async () => {
      const rows = await conversation.locator('.message-row').allInnerTexts()
      const typed = rows.findIndex(text => text.includes('Check the header first'))
      const sentNow = rows.findIndex(text => text.includes('Add an empty state'))

      return typed >= 0 && sentNow > typed
    }

    await expect.poll(sentLast).toBe(true)
    expect(inputsWith({
      titan,
      text: 'Keep the toggle on the right',
    })).toEqual([])

    busy.release()
    const [batch] = await until({
      what: 'the queued messages to reach Titan once its turn ended',
      check: () => {
        const heard = inputsWith({
          titan,
          text: 'Use the card component, with a border',
        })

        return heard.length ? heard : undefined
      },
    })
    expect(inputsWith({
      titan,
      text: 'Keep the toggle on the right',
    })).toEqual([batch])
    const [sentNow] = inputsWith({
      titan,
      text: 'Add an empty state',
    })
    expect(sentNow).toBeDefined()
    expect(sentNow).not.toContain('Keep the toggle on the right')
    const heard = titanInputs({ titan })
    expect(heard.indexOf(sentNow!)).toBeLessThan(heard.indexOf(batch!))
    expect(batch!.indexOf('Keep the toggle on the right'))
      .toBeLessThan(batch!.indexOf('Use the card component, with a border'))
    expect(inputsWith({
      titan,
      text: 'Drop the old styles',
    })).toEqual([])

    await chat.getByRole(
      'region',
      { name: 'Message queue' },
    ).waitFor({ state: 'hidden' })
    await conversation.locator('.message-row')
      .filter({ hasText: 'Use the card component, with a border' })
      .first()
      .waitFor()
    expect(await conversation.getByText('Drop the old styles').count()).toBe(0)
    expect(await conversation.locator('.message-row')
      .filter({ hasText: 'Keep the toggle on the right' })
      .count()).toBe(1)

    await page.reload()
    await conversation.locator('.message-row')
      .filter({ hasText: 'Use the card component, with a border' })
      .first()
      .waitFor()
    expect(await conversation.getByText('Drop the old styles').count()).toBe(0)
  },
)

test(
  'a queued message dragged while an edit closes and the list shrinks lands where it is dropped',
  async () => {
    const { titan } = await busyTitan()
    let releaseSave: (() => void) | undefined
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      reducedMotion: true,
      beforeLoad: async ({ page }) => {
        await page.routeWebSocket(
          '**/*',
          socket => {
            const server = socket.connectToServer()
            socket.onMessage(message => {
              const request = JSON.parse(message.toString()) as { args?: string[] }

              if (request.args?.some(arg => arg.startsWith('--text=Sort the shelf'))) {
                releaseSave = () => server.send(message)

                return
              }

              server.send(message)
            })
          },
        )
      },
    })
    const chat = titanChatOf({ page })
    const texts = [
      'Draw the shelf',
      'Name the shelf',
      'Fill the shelf',
      'Light the shelf',
      'Close the shelf',
    ]

    for (const text of texts) {
      await queueText({
        titan,
        text,
      })
    }

    await queuedCount({
      scope: chat,
      count: texts.length,
    }).waitFor()
    await openQueue({ scope: chat })
    const edited = rowOf({
      scope: chat,
      text: 'Fill the shelf',
    })
    await edited.locator('[data-queue-message]').click()
    const editor = fieldOf({
      scope: queueOf({ scope: chat }),
      name: 'Edit queued message',
    })
    await editor.fill('Sort the shelf\nby author\nand by year')
    await editor.press('Enter')
    await until({
      what: 'the save to be held',
      check: () => releaseSave !== undefined,
    })

    const middleOf = async ({ locator }: { locator: Locator }) => {
      const box = await locator.boundingBox()

      if (!box) {
        throw new Error('Queue item is not visible')
      }

      return {
        x: box.x + box.width / 2,
        y: box.y + box.height / 2,
      }
    }

    const grip = await middleOf({
      locator: button({
        scope: rowOf({
          scope: chat,
          text: 'Close the shelf',
        }),
        name: 'Reorder queued message',
      }),
    })

    const listHeight = async () => {
      const box = await queueOf({ scope: chat }).boundingBox()

      if (!box) {
        throw new Error('Queue is not visible')
      }

      return box.height
    }

    const tall = await listHeight()
    await page.mouse.move(
      grip.x,
      grip.y,
    )
    await page.mouse.down()
    await page.mouse.move(
      grip.x,
      grip.y - 10,
      { steps: 3 },
    )

    if (!releaseSave) {
      throw new Error('Save was not held')
    }

    releaseSave()
    await editor.waitFor({ state: 'detached' })
    await expect.poll(listHeight).toBeLessThan(tall)

    const row = rowOf({
      scope: chat,
      text: 'Name the shelf',
    })
    const target = await middleOf({ locator: row })
    await page.mouse.move(
      grip.x,
      target.y,
      { steps: 12 },
    )
    const rowMiddle = async () => (await middleOf({ locator: row })).y
    await expect.poll(rowMiddle).toBeGreaterThan(target.y)
    await page.mouse.up()

    const firstWords = async () => (await queuedTexts({ scope: chat })).map(text => text.split(' ')[0])
    await expect.poll(firstWords).toEqual([
      'Draw',
      'Close',
      'Name',
      'Sort',
      'Light',
    ])
  },
)

test(
  'a message queued on a task card waits in its queue until the worker\'s turn ends, then reaches the worker and shows in the chat as the owner last wrote it',
  async () => {
    const titan = await othrys.titan()
    const { worker } = await titan.startTask({ key: 'shelf' })
    const card = await titan.task({ key: 'shelf' })
    const busy = othrys.claude.plan({
      titan: titan.id,
      hold: true,
    })
    onTestFinished(() => busy.release())
    await titan.owner({
      args: [
        'task',
        'send',
        'shelf',
        '--harness',
        'claude',
        '--text',
        'Build the shelf view',
      ],
    })
    await until({
      what: 'the worker\'s turn to be held',
      check: () => worker.received.some(input => input.includes('Build the shelf view')),
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      reducedMotion: true,
    })
    await workspaceOf({ page }).locator('[data-task]')
      .getByText(
        'Task shelf',
        { exact: true },
      )
      .click()
    const task = workspaceOf({ page }).locator(`[data-task="${card.id}"]`)

    await queueByKey({
      page,
      scope: task,
      field: fieldOf({
        scope: task,
        name: 'Message worker',
      }),
      text: 'Group books by author',
    })
    await expect.poll(() => queuedTexts({ scope: task })).toEqual(['Group books by author'])
    expect(worker.received.filter(input => input.includes('Group books by author'))).toEqual([])
    const row = rowOf({
      scope: task,
      text: 'Group books by author',
    })
    await row.locator('[data-queue-message]').click()
    const editor = fieldOf({
      scope: task,
      name: 'Edit queued message',
    })
    await editor.fill('Group books by author, then year')
    await task.getByRole(
      'button',
      {
        name: 'Close',
        exact: true,
      },
    ).click()
    await editor.waitFor({ state: 'detached' })
    await workspaceOf({ page }).locator(`[data-column] [data-card="${card.id}"]`)
      .click()
    await editor.waitFor({ state: 'visible' })
    expect(await editor.innerText()).toBe('Group books by author, then year')
    await editor.press('Enter')
    await expect.poll(() => queuedTexts({ scope: task })).toEqual(['Group books by author, then year'])

    const dropped = (await titan.owner({
      args: [
        'task',
        'send',
        'shelf',
        '--harness',
        'claude',
        '--queue',
        '--text',
        'Check the shelf labels',
      ],
    })).reply as string
    await openQueue({ scope: task })
    await rowOf({
      scope: task,
      text: 'Check the shelf labels',
    }).locator('[data-queue-message]')
      .click()
    await editor.fill('Check every shelf label')
    await task.getByRole(
      'button',
      {
        name: 'Close',
        exact: true,
      },
    ).click()
    await editor.waitFor({ state: 'detached' })
    await titan.owner({
      args: [
        'task',
        'queued',
        card.id,
        dropped,
        '--remove',
      ],
    })
    await workspaceOf({ page }).locator(`[data-column] [data-card="${card.id}"]`)
      .click()
    const field = fieldOf({
      scope: task,
      name: 'Message worker',
    })
    await expect.poll(() => field.innerText()).toContain('Check every shelf label')
    expect(await editor.count()).toBe(0)

    busy.release()
    await until({
      what: 'the queued message to reach the worker',
      check: () => worker.received.some(input => input.includes('Group books by author')),
    })
    await task.getByRole(
      'region',
      { name: 'Message queue' },
    ).waitFor({ state: 'hidden' })
    await task.locator('.message-row')
      .filter({ hasText: 'Group books by author, then year' })
      .waitFor()
  },
)

test(
  'a task message whose receipt a restart cut counts as delivered and stays in the chat, and one the owner removed shows nowhere',
  async () => {
    const titan = await othrys.titan()
    const { worker } = await titan.startTask({ key: 'atlas' })
    const card = await titan.task({ key: 'atlas' })
    const send = async ({
      text,
      queue = false,
    }: {
      text: string
      queue?: boolean
    }) => (await titan.owner({
      args: [
        'task',
        'send',
        'atlas',
        '--harness',
        'claude',
        '--text',
        text,
        ...queue ? ['--queue'] : [],
      ],
    })).reply as string
    const busy = othrys.claude.plan({
      titan: titan.id,
      hold: true,
    })
    await send({ text: 'Draw the atlas index' })
    await until({
      what: 'the worker\'s turn to be held',
      check: () => worker.received.some(input => input.includes('Draw the atlas index')),
    })
    const taking = othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Label the rivers'),
      hold: true,
    })
    onTestFinished(() => taking.release())
    const kept = await send({
      text: 'Label the rivers',
      queue: true,
    })
    await send({
      text: 'Add a compass rose',
      queue: true,
    })

    const opened = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      reducedMotion: true,
    })
    await workspaceOf({ page: opened }).locator('[data-task]')
      .getByText(
        'Task atlas',
        { exact: true },
      )
      .click()
    const openedTask = workspaceOf({ page: opened }).locator(`[data-task="${card.id}"]`)
    await openQueue({ scope: openedTask })
    await button({
      scope: rowOf({
        scope: openedTask,
        text: 'Add a compass rose',
      }),
      name: 'Remove queued message',
    }).click()
    await expect.poll(() => queuedTexts({ scope: openedTask })).toEqual(['Label the rivers'])
    await expect.poll(() => fieldOf({
      scope: openedTask,
      name: 'Message worker',
    }).textContent()).toBe('Add a compass rose')
    await opened.close()

    const reply = () => loadTitan({ titanId: titan.id }).state.cards[card.id]?.replies
      ?.find(saved => saved.id === kept)
    busy.release()
    await until({
      what: 'the worker to take the queued message',
      check: () => worker.received.some(input => input.includes('Label the rivers')),
    })
    expect(reply()?.received).toBeUndefined()
    await othrys.restart()
    await until({
      what: 'the message the worker wrote down to count as delivered',
      check: () => reply()?.state === 'delivered',
    })

    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      reducedMotion: true,
    })
    await workspaceOf({ page }).locator('[data-task]')
      .getByText(
        'Task atlas',
        { exact: true },
      )
      .click()
    const task = workspaceOf({ page }).locator(`[data-task="${card.id}"]`)
    await task.locator('.message-row')
      .filter({ hasText: 'Label the rivers' })
      .first()
      .waitFor()
    expect(await task.locator('.message-row').filter({ hasText: 'Add a compass rose' })
      .count()).toBe(0)
    expect(await task.getByRole(
      'region',
      { name: 'Message queue' },
    ).count()).toBe(0)
  },
)

async function expectMenuAboveSendInside({
  menu,
  chat,
}: {
  menu: Locator
  chat: Locator
}) {
  const [
    opened,
    send,
    region,
  ] = await Promise.all([
    menu,
    chat.locator('.composer-send'),
    chat,
  ].map(async locator => {
    const box = await locator.boundingBox()

    if (!box) {
      throw new Error('The send menu, send button or chat is not on screen')
    }

    return box
  }))
  expect(opened.y + opened.height).toBeLessThanOrEqual(send.y)
  expect(opened.x).toBeGreaterThanOrEqual(region.x)
  expect(opened.y).toBeGreaterThanOrEqual(region.y)
  expect(opened.x + opened.width).toBeLessThanOrEqual(region.x + region.width)
}

test(
  'on a phone, Enter starts a new line, the send menu opens above the button inside the chat and queues without showing keys, and a tap on the queued line shows its actions within the screen',
  async () => {
    const {
      titan,
      busy,
    } = await busyTitan()
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport: PHONE,
      touch: true,
    })
    const chat = titanChatOf({ page })
    const field = fieldOf({
      scope: chat,
      name: 'Reply to Titan',
    })
    await field.tap()
    await page.keyboard.type('Line one')
    await page.keyboard.press('Enter')
    await page.keyboard.type('line two')
    await button({
      scope: chat,
      name: 'More ways to send',
    }).tap()
    const menu = page.getByRole(
      'menu',
      { name: 'Ways to send' },
    )
    await menu.waitFor()
    await expectMenuAboveSendInside({
      menu,
      chat,
    })
    expect(await menu.innerText()).not.toContain('⏎')
    await button({
      scope: menu,
      name: /^Queue/,
    }).tap()

    const row = rowOf({
      scope: chat,
      text: 'Line one',
    })
    await row.waitFor()
    expect(await row.innerText()).toContain('line two')
    expect(inputsWith({
      titan,
      text: 'Line one',
    })).toEqual([])
    const remove = button({
      scope: row,
      name: 'Remove queued message',
    })
    expect(await remove.count()).toBe(0)
    await row.getByRole(
      'button',
      { name: /^Line one/ },
    ).tap()
    await remove.waitFor()
    const region = regionOf({ scope: chat })
    expect(await region.evaluate(section => section.scrollWidth <= section.clientWidth)).toBe(true)
    busy.release()
  },
)

test(
  'with Enter set to queue, Enter and the send button queue while Titan works, Cmd or Ctrl+Enter sends now, and the hint and the menu above the button show those keys',
  async () => {
    const {
      titan,
      busy,
    } = await busyTitan()
    await enterWhileWorking({
      titan,
      way: 'queue',
    })
    onTestFinished(async () => {
      await enterWhileWorking({
        titan,
        way: 'now',
      })
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      reducedMotion: true,
    })
    const chat = titanChatOf({ page })
    const conversation = workspaceOf({ page }).getByRole(
      'region',
      { name: 'Titan conversation' },
    )
    const field = fieldOf({
      scope: chat,
      name: 'Reply to Titan',
    })
    await chat.getByText(/^⏎ queue · (⌘|Ctrl\+)⏎ send now$/).waitFor()

    await field.fill('Wait for the review')
    await page.keyboard.press('Enter')
    await rowOf({
      scope: chat,
      text: 'Wait for the review',
    }).waitFor()

    await field.fill('Check the logs')
    await button({
      scope: chat,
      name: 'More ways to send',
    }).click()
    const menu = page.getByRole(
      'menu',
      { name: 'Ways to send' },
    )
    await menu.waitFor()
    await expectMenuAboveSendInside({
      menu,
      chat,
    })
    expect(await button({
      scope: menu,
      name: /^Queue/,
    }).innerText()).toMatch(/\n⏎$/)
    expect(await button({
      scope: menu,
      name: /^Send now/,
    }).innerText()).toMatch(/(⌘|Ctrl\+)⏎$/)
    expect(await menu.getByRole('button').first()
      .innerText()).toMatch(/^Queue/)
    await page.keyboard.press('Escape')
    await menu.waitFor({ state: 'hidden' })
    await button({
      scope: chat,
      name: 'Send reply',
    }).click()
    await queuedCount({
      scope: chat,
      count: 2,
    }).waitFor()

    await field.fill('Ship it now')
    await page.keyboard.press('ControlOrMeta+Enter')
    await conversation.locator('.message-row')
      .filter({ hasText: 'Ship it now' })
      .first()
      .waitFor()
    await openQueue({ scope: chat })
    expect(await queuedTexts({ scope: chat })).toEqual([
      'Wait for the review',
      'Check the logs',
    ])

    busy.release()
    const [batch] = await until({
      what: 'the queued messages to reach Titan once its turn ended',
      check: () => {
        const heard = inputsWith({
          titan,
          text: 'Wait for the review',
        })

        return heard.length ? heard : undefined
      },
    })
    expect(batch).toContain('Check the logs')
    const [sentNow] = inputsWith({
      titan,
      text: 'Ship it now',
    })
    expect(sentNow).toBeDefined()
    expect(sentNow).not.toContain('Wait for the review')
    const heard = titanInputs({ titan })
    expect(heard.indexOf(sentNow!)).toBeLessThan(heard.indexOf(batch!))
  },
)

test(
  'on a 360 px phone, the open queue scrolls inside its list, and a tap on a row shows its actions',
  async () => {
    const {
      titan,
      busy,
    } = await busyTitan()

    for (const step of Array.from(
      { length: MANY_QUEUED },
      (
        _,
        index,
      ) => index + 1,
    )) {
      await queueText({
        titan,
        text: `Export step ${step}: check the report columns and the file name`,
      })
    }

    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport: NARROW_PHONE,
      touch: true,
    })
    const chat = titanChatOf({ page })
    await queueLineOf({ scope: chat }).tap()
    const list = queueOf({ scope: chat })
    await list.waitFor()
    expect(await list.evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true)
    const row = list.getByRole('listitem').first()
    const text = row.getByRole(
      'button',
      { name: /^Export step 1:/ },
    )
    const remove = button({
      scope: row,
      name: 'Remove queued message',
    })
    expect(await remove.count()).toBe(0)
    await text.tap()
    await remove.waitFor()
    await text.tap()
    await fieldOf({
      scope: chat,
      name: 'Edit queued message',
    }).waitFor()
    busy.release()
  },
)

test(
  'one queued message is one line with its text and its actions and no header, and a click on its text opens it in full to edit, where Escape drops the edit and a click outside or a new message keeps it',
  async () => {
    const {
      titan,
      busy,
    } = await busyTitan()
    await queueText({
      titan,
      text: 'Short note',
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      reducedMotion: true,
    })
    const chat = titanChatOf({ page })
    const short = rowOf({
      scope: chat,
      text: 'Short note',
    })
    await short.waitFor()

    for (const name of [
      'Send queued message now',
      'Remove queued message',
    ]) {
      await button({
        scope: short,
        name,
      }).waitFor()
    }

    expect(await queueLineOf({ scope: chat }).count()).toBe(0)
    expect(await chat.getByText(/after this turn/).count()).toBe(0)

    await button({
      scope: short,
      name: 'Remove queued message',
    }).click()
    await regionOf({ scope: chat }).waitFor({ state: 'detached' })
    await queueText({
      titan,
      text: 'A long note that runs well past the width of the composer, so it would wrap on to several lines if the queue let it wrap at all.\n\nIt even has a second paragraph.',
    })
    const row = rowOf({
      scope: chat,
      text: 'A long note',
    })
    await row.waitFor()

    const text = row.getByRole(
      'button',
      { name: /^A long note/ },
    )
    await text.click()
    const editor = fieldOf({
      scope: chat,
      name: 'Edit queued message',
    })
    await editor.waitFor()
    expect(await editor.innerText()).toContain('It even has a second paragraph.')
    await editor.fill('Changed my mind')
    await page.keyboard.press('Escape')
    await editor.waitFor({ state: 'detached' })
    expect(await row.innerText()).toContain('A long note')
    expect(await row.innerText()).not.toContain('Changed my mind')

    await text.click()
    await editor.fill('A shorter note')
    await workspaceOf({ page }).getByRole(
      'region',
      { name: 'Titan conversation' },
    )
      .click({
        position: {
          x: 8,
          y: 8,
        },
      })
    expect(await editor.innerText()).toBe('A shorter note')
    await queueText({
      titan,
      text: 'Another note',
    })
    await queuedCount({
      scope: chat,
      count: 2,
    }).waitFor()
    expect(await editor.innerText()).toBe('A shorter note')
    await button({
      scope: chat,
      name: 'Save',
    }).click()
    await openQueue({ scope: chat })
    await rowOf({
      scope: chat,
      text: 'A shorter note',
    }).waitFor()
    busy.release()
  },
)

test(
  'a queued comment reply shows how many comments it carries and the first words of the first one, and once sent the chat shows its comments without that line, their headings or references',
  async () => {
    const {
      titan,
      busy,
    } = await busyTitan()
    const comment = ({
      id,
      text,
    }: {
      id: string
      text: string
    }) => ({
      id,
      messageId: '12',
      reference: 'claude-code:session:12',
      block: 0,
      offset: 0,
      quote: 'the header',
      text,
      at: '2026-12-23T18:51:01.930Z',
    })
    await queueText({
      titan,
      text: commentReply({
        draft: '',
        titanId: titan.id,
        comments: [
          comment({
            id: 'first',
            text: 'I was thinking on a more modern look for the header and the cards',
          }),
          comment({
            id: 'second',
            text: 'Keep the old colors',
          }),
        ],
      }),
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      reducedMotion: true,
    })
    const chat = titanChatOf({ page })
    const row = rowOf({
      scope: chat,
      text: '2 comments: ',
    })
    await row.waitFor()
    expect((await row.innerText()).trim()).toMatch(/^2 comments: "I was thinking on a more modern .*…"$/)
    expect(await chat.getByText(/Comments on your reply|Message reference/).count()).toBe(0)

    busy.release()
    const conversation = workspaceOf({ page }).getByRole(
      'region',
      { name: 'Titan conversation' },
    )
    const sent = conversation.locator('.message-row')
      .filter({ hasText: 'I was thinking on a more modern look for the header and the cards' })
      .first()
    await sent.waitFor()
    expect(await sent.innerText()).toContain('Keep the old colors')
    expect(await sent.innerText()).not.toMatch(/2 comments:|Comment \d/)
    expect(await sent.getByRole('heading').count()).toBe(0)
    expect(await conversation.getByText(/Comments on your reply|Message reference/).count()).toBe(0)
  },
)

test(
  'several queued messages fold into one line that opens their list above the composer without growing it, moves between rows with the arrow keys, closes with Escape or a click outside, and says when a stop holds it',
  async () => {
    const { titan } = await busyTitan()
    const texts = [
      'Rename the export button',
      'Move the date filter',
      'Show an empty state',
    ]

    for (const text of texts) {
      await queueText({
        titan,
        text,
      })
    }

    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      reducedMotion: true,
    })
    const chat = titanChatOf({ page })
    const line = queueLineOf({ scope: chat })
    await line.filter({ hasText: '3 queued · next: Rename the export button' }).waitFor()
    const list = queueOf({ scope: chat })
    expect(await list.count()).toBe(0)
    const box = fieldOf({
      scope: chat,
      name: 'Reply to Titan',
    })
    const before = await box.boundingBox()

    await line.focus()
    await page.keyboard.press('Enter')
    await list.waitFor()
    expect(await line.getAttribute('aria-expanded')).toBe('true')
    expect(await queuedTexts({ scope: chat })).toEqual(texts)
    expect(await box.boundingBox()).toEqual(before)
    const opened = (await list.boundingBox())!
    expect(opened.y + opened.height).toBeLessThanOrEqual((await line.boundingBox())!.y)

    const textOf = ({ text }: { text: string }) => rowOf({
      scope: chat,
      text,
    }).getByRole(
      'button',
      {
        name: text,
        exact: true,
      },
    )

    await expect.poll(() => focused({ locator: textOf({ text: 'Rename the export button' }) })).toBe(true)

    for (const [
      key,
      text,
    ] of [
        [
          'ArrowDown',
          'Move the date filter',
        ],
        [
          'ArrowDown',
          'Show an empty state',
        ],
        [
          'ArrowUp',
          'Move the date filter',
        ],
      ]) {
      await page.keyboard.press(key)
      await expect.poll(() => focused({ locator: textOf({ text }) })).toBe(true)
    }

    await page.keyboard.press('Escape')
    await list.waitFor({ state: 'detached' })
    expect(await focused({ locator: line })).toBe(true)
    expect(await line.getAttribute('aria-expanded')).toBe('false')

    await line.click()
    await list.waitFor()
    await workspaceOf({ page }).getByRole(
      'region',
      { name: 'Titan conversation' },
    )
      .click({
        position: {
          x: 8,
          y: 8,
        },
      })
    await list.waitFor({ state: 'detached' })

    await titan.owner({
      args: [
        'titan',
        'stop',
      ],
    })
    await line.filter({ hasText: /^3 held/ }).waitFor()
    await openQueue({ scope: chat })

    for (const text of texts.slice(1)) {
      await button({
        scope: rowOf({
          scope: chat,
          text,
        }),
        name: 'Remove queued message',
      }).click()
    }

    await expect.poll(() => regionOf({ scope: chat }).innerText()).toMatch(/Held ·\s*Rename the export button/)
  },
)

test(
  'a message queued for Titan while the connection is lost shows in the chat, then only in the queue once it is back, and once in the chat after it was sent',
  async () => {
    const {
      titan,
      busy,
    } = await busyTitan()
    let online = true
    let dropConnection = () => {}
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      reducedMotion: true,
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
    const chat = titanChatOf({ page })
    const field = fieldOf({
      scope: chat,
      name: 'Reply to Titan',
    })
    const inChat = workspaceOf({ page }).getByRole(
      'region',
      { name: 'Titan conversation' },
    )
      .locator('.message-row')
      .filter({ hasText: 'Water the plants' })
    await field.waitFor()
    dropConnection()
    await page.getByText('Connection lost. Reconnecting automatically.').waitFor()

    await field.fill('Water the plants')
    await page.keyboard.press('ControlOrMeta+Enter')
    await inChat.waitFor()
    expect(await regionOf({ scope: chat }).count()).toBe(0)

    online = true
    await rowOf({
      scope: chat,
      text: 'Water the plants',
    }).waitFor()
    await expect.poll(() => inChat.count()).toBe(0)

    busy.release()
    await regionOf({ scope: chat }).waitFor({ state: 'detached' })
    await expect.poll(() => inputsWith({
      titan,
      text: 'Water the plants',
    }).length).toBe(1)
    await expect.poll(() => inChat.count()).toBe(1)
  },
)

test(
  'removing a message in another tab while it is being edited leaves the remaining message editable',
  async () => {
    const {
      titan,
      busy,
    } = await busyTitan()
    await queueText({
      titan,
      text: 'First note',
    })
    await queueText({
      titan,
      text: 'Second note',
    })
    const firstPage = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    const secondPage = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    const firstChat = titanChatOf({ page: firstPage })
    const secondChat = titanChatOf({ page: secondPage })
    await openQueue({ scope: firstChat })
    await rowOf({
      scope: firstChat,
      text: 'First note',
    }).locator('[data-queue-message]')
      .click()
    await openQueue({ scope: secondChat })
    await button({
      scope: rowOf({
        scope: secondChat,
        text: 'First note',
      }),
      name: 'Remove queued message',
    }).click()
    const remaining = rowOf({
      scope: firstChat,
      text: 'Second note',
    })
    await remaining.waitFor()
    await remaining.locator('[data-queue-message]').click()
    await fieldOf({
      scope: firstChat,
      name: 'Edit queued message',
    }).waitFor()
    busy.release()
  },
)

test(
  'an edit to a queued message that is sent meanwhile goes after the text in the message box with a notice, and an unchanged or removed message leaves the box alone',
  async () => {
    const {
      titan,
      busy,
    } = await busyTitan()
    await queueText({
      titan,
      text: 'Paint the shelf',
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      reducedMotion: true,
    })
    const chat = titanChatOf({ page })
    const field = fieldOf({
      scope: chat,
      name: 'Reply to Titan',
    })
    const editor = fieldOf({
      scope: chat,
      name: 'Edit queued message',
    })

    const edit = async ({ text }: { text: string }) => {
      await rowOf({
        scope: chat,
        text,
      }).locator('[data-queue-message]')
        .click()
      await editor.waitFor()
    }

    await field.fill('Also dust the lamp')
    await edit({ text: 'Paint the shelf' })
    await editor.fill('Paint the shelf green')
    await button({
      scope: chat,
      name: 'Remove queued message',
    }).click()
    await editor.waitFor({ state: 'detached' })

    const unchanged = await queueText({
      titan,
      text: 'Check the fonts',
    })
    await edit({ text: 'Check the fonts' })
    await titan.owner({
      args: [
        'titan',
        'queue',
        unchanged.message as string,
        '--now',
      ],
    })
    await editor.waitFor({ state: 'detached' })

    await queueText({
      titan,
      text: 'Order the books',
    })
    await edit({ text: 'Order the books' })
    await editor.fill('Order the books by year')
    busy.release()

    await expect.poll(() => field.textContent()).toBe('Also dust the lamp\n\nOrder the books by year')
    await page.getByRole('status').filter({ hasText: 'already sent' })
      .waitFor()
    await editor.waitFor({ state: 'detached' })
    await expect.poll(() => inputsWith({
      titan,
      text: 'Order the books',
    }).length).toBe(1)
    expect(inputsWith({
      titan,
      text: 'by year',
    })).toEqual([])
  },
)

test(
  'newer typing equal to the old text survives removal after a held queue save is acknowledged',
  async () => {
    const {
      titan,
      busy,
    } = await busyTitan()
    onTestFinished(() => busy.release())
    const queued = await queueText({
      titan,
      text: 'Paint the shelf',
    })
    let releaseSave: (() => void) | undefined
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      beforeLoad: async ({ page }) => {
        await page.routeWebSocket(
          '**/*',
          socket => {
            const server = socket.connectToServer()
            socket.onMessage(message => {
              const request = JSON.parse(message.toString()) as { args?: string[] }

              if (request.args?.includes('--text=Paint the shelf blue')) {
                releaseSave = () => server.send(message)

                return
              }

              server.send(message)
            })
          },
        )
      },
    })
    const chat = titanChatOf({ page })
    await rowOf({
      scope: chat,
      text: 'Paint the shelf',
    }).locator('[data-queue-message]')
      .click()
    const editor = fieldOf({
      scope: chat,
      name: 'Edit queued message',
    })
    await editor.fill('Paint the shelf blue')
    await editor.press('Enter')
    await until({
      what: 'queue save held at its outbound boundary',
      check: () => releaseSave !== undefined,
    })
    await expect.poll(() => regionOf({ scope: chat }).getAttribute('aria-busy')).toBe('true')
    await editor.fill('Paint the shelf')
    releaseSave!()
    await expect.poll(() => regionOf({ scope: chat }).getAttribute('aria-busy')).toBeNull()
    expect(await editor.innerText()).toBe('Paint the shelf')
    await titan.owner({
      args: [
        'titan',
        'cancel',
        queued.message as string,
      ],
    })
    await editor.waitFor({ state: 'detached' })
    await expect.poll(() => fieldOf({
      scope: chat,
      name: 'Reply to Titan',
    }).innerText()).toBe('Paint the shelf')
  },
)

test(
  'out-of-order save receipts preserve newer queue typing and an old receipt cannot close a reopened editor',
  async () => {
    for (const scenario of [
      'overlap',
      'reopened',
      'removed',
    ]) {
      const {
        titan,
        busy,
      } = await busyTitan()
      onTestFinished(() => busy.release())
      const queued = await queueText({
        titan,
        text: 'Paint the shelf',
      })
      const held = new Map<string, () => void>()
      const page = await openTitan({
        port: othrys.port(),
        titanId: titan.id,
        beforeLoad: async ({ page }) => {
          await page.routeWebSocket(
            '**/*',
            socket => {
              const server = socket.connectToServer()
              const edits = new Map<string, string>()
              socket.onMessage(message => {
                const request = JSON.parse(message.toString()) as {
                  id?: string
                  args?: string[]
                }
                const text = request.args?.find(arg => arg.startsWith('--text='))?.slice('--text='.length)

                if (request.id && text && [
                  'Paint the shelf blue',
                  'Paint the shelf green',
                ].includes(text)) {
                  edits.set(
                    request.id,
                    text,
                  )
                }

                server.send(message)
              })
              server.onMessage(message => {
                const response = JSON.parse(message.toString()) as {
                  type: string
                  id?: string
                }
                const text = response.id && edits.get(response.id)

                if (response.type === 'receipt' && text) {
                  held.set(
                    text,
                    () => socket.send(message),
                  )

                  return
                }

                socket.send(message)
              })
            },
          )
        },
      })
      const chat = titanChatOf({ page })
      await rowOf({
        scope: chat,
        text: 'Paint the shelf',
      }).locator('[data-queue-message]')
        .click()
      const editor = fieldOf({
        scope: chat,
        name: 'Edit queued message',
      })
      await editor.fill('Paint the shelf blue')
      await editor.press('Enter')
      await until({
        what: 'first save receipt held',
        check: () => held.has('Paint the shelf blue'),
      })

      if (scenario === 'overlap') {
        await editor.fill('Paint the shelf green')
        await editor.press('Enter')
        await until({
          what: 'newer save receipt held',
          check: () => held.has('Paint the shelf green'),
        })
        await editor.fill('Paint the shelf blue')
        held.get('Paint the shelf green')!()
        held.get('Paint the shelf blue')!()
        await expect.poll(() => regionOf({ scope: chat }).getAttribute('aria-busy')).toBeNull()
        expect(await editor.innerText()).toBe('Paint the shelf blue')
        await titan.owner({
          args: [
            'titan',
            'cancel',
            queued.message as string,
          ],
        })
        await editor.waitFor({ state: 'detached' })
        await expect.poll(() => fieldOf({
          scope: chat,
          name: 'Reply to Titan',
        }).innerText()).toBe('Paint the shelf blue')
      } else if (scenario === 'removed') {
        await editor.fill('Paint the shelf')
        await titan.owner({
          args: [
            'titan',
            'cancel',
            queued.message as string,
          ],
        })
        await editor.waitFor({ state: 'detached' })
        const field = fieldOf({
          scope: chat,
          name: 'Reply to Titan',
        })
        await expect.poll(() => field.innerText()).toBe('Paint the shelf')
        held.get('Paint the shelf blue')!()
        await page.getByRole(
          'button',
          {
            name: 'Settings',
            exact: true,
          },
        ).click()
        await page.getByRole(
          'button',
          {
            name: 'Close Settings',
            exact: true,
          },
        ).click()
        await field.waitFor({ state: 'visible' })
        expect(await field.innerText()).toBe('Paint the shelf')
      } else {
        await editor.press('Escape')
        await editor.waitFor({ state: 'detached' })
        await rowOf({
          scope: chat,
          text: 'Paint the shelf blue',
        }).locator('[data-queue-message]')
          .click()
        await editor.fill('A newly reopened edit')
        held.get('Paint the shelf blue')!()
        await editor.press('Enter')
        await editor.waitFor({ state: 'detached' })
        await expect.poll(() => queuedTexts({ scope: chat })).toEqual(['A newly reopened edit'])
        expect(await fieldOf({
          scope: chat,
          name: 'Reply to Titan',
        }).innerText()).toBe('')
      }
    }
  },
)
