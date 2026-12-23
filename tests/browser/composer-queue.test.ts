/* eslint-disable */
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

// A Titan in the middle of a turn that lasts until the test releases it.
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

// Waits for the row, since the composer takes no new send while one is on its way.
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
    await chat.getByText(/^⏎ send now · (⌘|Ctrl\+)⏎ queue$/).waitFor()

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
    // Handed to the running turn, it stays locked in the list until Titan takes it.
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
    // The fake agent reads input between turns, so the message sent now shows as its own input ahead of the batch.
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
      .first()
      .waitFor()
    console.log('DIAG rows', JSON.stringify(await conversation.locator('.message-row').evaluateAll(rows => rows.map(row => ({
      id: row.querySelector('[data-entry-id]')?.getAttribute('data-entry-id'),
      text: (row as HTMLElement).innerText.slice(0, 300),
    })))))
    console.log('DIAG removed-step', JSON.stringify(loadTitan({ titanId: titan.id }).state.titanMessages?.find(message => message.text.includes('Drop the old styles'))))
    console.log('DIAG messages', JSON.stringify(loadTitan({ titanId: titan.id }).state.titanMessages?.slice(-8)
      .map(message => ({
        id: message.id,
        queued: message.queued,
        received: message.received,
        stopped: message.stopped,
        removed: message.removed,
        entered: message.enteredText,
        text: message.text.slice(0, 80),
      }))))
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
    // The worker takes the queued message and never confirms it before Othrys restarts.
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
