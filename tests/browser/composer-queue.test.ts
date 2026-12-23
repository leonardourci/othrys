import { beforeAll, expect, onTestFinished, test } from 'vitest'
import type { Locator, Page } from 'playwright-core'
import { loadTitan } from '#core/store.ts'
import { startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'
import { openTitan } from './page.ts'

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

const queueByKey = async ({
  page,
  scope,
  field,
  text,
}: {
  page: Page
  scope: Locator
  field: Locator
  text: string
}) => {
  await field.fill(text)
  await page.keyboard.press('ControlOrMeta+Enter')
  await rowOf({
    scope,
    text,
  }).waitFor()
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
  'while Titan works, queued messages wait above the composer, can be edited, reordered, sent now or removed, and the rest reach Titan together in their order once the turn ends, tagged queued',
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
    // The hint sits at the line's right end, over the send button, and the status stays at the left.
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
    await rowOf({
      scope: chat,
      text: 'Add an empty state',
    }).waitFor()
    await chevron.waitFor({ state: 'detached' })

    for (const text of [
      'Drop the old styles',
      'Keep the toggle on the right',
    ]) {
      await queueByKey({
        page,
        scope: chat,
        field,
        text,
      })
    }

    await expect.poll(() => queuedTexts({ scope: chat })).toEqual([
      'Use the card component',
      'Add an empty state',
      'Drop the old styles',
      'Keep the toggle on the right',
    ])
    await chat.getByText('4 queued · after this turn').waitFor()
    expect(await conversation.getByText('Add an empty state').count()).toBe(0)
    expect(inputsWith({
      titan,
      text: 'Use the card component',
    })).toEqual([])

    const first = rowOf({
      scope: chat,
      text: 'Use the card component',
    })
    await button({
      scope: first,
      name: 'Edit queued message',
    }).click()
    const editor = fieldOf({
      scope: first,
      name: 'Edit queued message',
    })
    await editor.fill('Use the card component, with a border')
    await editor.press('Enter')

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
    await button({
      scope: rowOf({
        scope: chat,
        text: 'Add an empty state',
      }),
      name: 'Send queued message now',
    }).click()
    await expect.poll(() => button({
      scope: rowOf({
        scope: chat,
        text: 'Add an empty state',
      }),
      name: 'Edit queued message',
    }).isDisabled()).toBe(true)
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

    await page.getByRole(
      'region',
      { name: 'Message queue' },
    ).waitFor({ state: 'hidden' })
    await conversation.locator('.message-row')
      .filter({ hasText: 'Use the card component, with a border' })
      .filter({
        has: page.getByText(
          'queued',
          { exact: true },
        ),
      })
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
  'a message queued on a task card waits in its queue until the worker\'s turn ends, then reaches the worker and shows tagged queued',
  async () => {
    const titan = await othrys.titan()
    const { worker } = await titan.startTask({ key: 'shelf' })
    const card = await titan.task({ key: 'shelf' })
    const busy = othrys.claude.plan({
      titan: titan.id,
      hold: true,
    })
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
      .filter({ hasText: 'Group books by author' })
      .getByText(
        'queued',
        { exact: true },
      )
      .waitFor()
  },
)

test(
  'a task message that left the queue without reaching the worker stays in the chat, and one the owner removed shows nowhere',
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
    await button({
      scope: rowOf({
        scope: openedTask,
        text: 'Add a compass rose',
      }),
      name: 'Remove queued message',
    }).click()
    await expect.poll(() => queuedTexts({ scope: openedTask })).toEqual(['Label the rivers'])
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
      what: 'the unconfirmed message to leave the queue',
      check: () => reply()?.state === 'delivery_unknown',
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

test(
  'on a phone, Enter starts a new line and the send menu queues without showing keys, and the queue fits the screen',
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
    await button({
      scope: row,
      name: 'Remove queued message',
    }).waitFor()
    expect(await chat.getByRole(
      'region',
      { name: 'Message queue' },
    ).evaluate(section => section.scrollWidth <= section.clientWidth)).toBe(true)
    busy.release()
  },
)

test(
  'with Enter set to queue, Enter and the send button queue while Titan works, Cmd or Ctrl+Enter sends now, and the hint and the menu show those keys',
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
    await rowOf({
      scope: chat,
      text: 'Check the logs',
    }).waitFor()

    await field.fill('Ship it now')
    await page.keyboard.press('ControlOrMeta+Enter')
    await conversation.locator('.message-row')
      .filter({ hasText: 'Ship it now' })
      .first()
      .waitFor()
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

const sendMenuPlace = async ({ page }: { page: Page }) => {
  const chat = titanChatOf({ page })
  await fieldOf({
    scope: chat,
    name: 'Reply to Titan',
  }).fill('Where does the menu open?')
  await button({
    scope: chat,
    name: 'More ways to send',
  }).click()
  const menu = page.getByRole(
    'menu',
    { name: 'Ways to send' },
  )
  await menu.waitFor()
  const [
    opened,
    send,
    region,
  ] = await Promise.all([
    menu,
    chat.locator('.composer-send'),
    chat,
  ].map(locator => locator.boundingBox()))

  return {
    opened: opened!,
    send: send!,
    region: region!,
  }
}

test(
  'the send menu opens above the send button, lined up with its right edge and inside the chat, on a computer and on a phone',
  async () => {
    const titan = await othrys.titan()

    for (const device of [
      {},
      {
        viewport: PHONE,
        touch: true,
      },
    ]) {
      const page = await openTitan({
        port: othrys.port(),
        titanId: titan.id,
        reducedMotion: true,
        ...device,
      })
      const {
        opened,
        send,
        region,
      } = await sendMenuPlace({ page })

      expect(opened.y + opened.height).toBeLessThanOrEqual(send.y)
      expect(Math.abs(opened.x + opened.width - (send.x + send.width))).toBeLessThanOrEqual(2)
      expect(opened.x).toBeGreaterThanOrEqual(region.x)
      expect(opened.y).toBeGreaterThanOrEqual(region.y)
      expect(opened.x + opened.width).toBeLessThanOrEqual(region.x + region.width)
      await page.close()
    }
  },
)

test(
  'on a 360 px phone, a queue taller than its space fades at the bottom until it is scrolled to the end or a row is edited',
  async () => {
    const {
      titan,
      busy,
    } = await busyTitan()

    for (const text of [
      'Rename the export button so it matches the other report actions on the page',
      'Move the date filter above the table and keep the last choice between visits',
      'Show an empty state with a short hint when a report has no rows to export',
      'Check the export on a slow connection and show progress while it builds',
    ]) {
      await titan.owner({
        args: [
          'send',
          '--queue',
          '--text',
          text,
        ],
      })
    }

    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport: NARROW_PHONE,
      touch: true,
    })
    const list = queueOf({ scope: titanChatOf({ page }) })
    const fades = () => list.getAttribute('data-more')
    await expect.poll(fades).toBe('true')
    expect(await list.evaluate(element => getComputedStyle(element).maskImage)).not.toBe('none')

    await list.evaluate(element => element.scrollTo({ top: element.scrollHeight }))
    await expect.poll(fades).toBeNull()
    await list.evaluate(element => element.scrollTo({ top: 0 }))
    await expect.poll(fades).toBe('true')

    await button({
      scope: list.getByRole('listitem').first(),
      name: 'Edit queued message',
    }).tap()
    await expect.poll(fades).toBeNull()
    busy.release()
  },
)
