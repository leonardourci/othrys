// Runs for: apps/web/src/tasks, apps/web/src/chat
// Holds: opening a card by mouse, touch or composer chip leaves no keyboard focus ring while Enter and Tab keep it, in Chrome and WebKit; a clicked card floats at the right, clear of the chat, as a non-modal window with focus inside, grows when the window gets taller, and Escape closes it back to its row card with a `page.flow` for each; at 1900 px two cards float and one more closes the card open the longest but not the one typed in, and a laptop width keeps one; widening the chat closes the cards that no longer fit; a card closed because one more opened keeps its unsent text in its draft; Escape closes the last used card, not the last opened; a row's New task stays in reach while a card floats over the row; on a phone Back closes the open card and stays on the Titan's page, one Back closes a card that replaced another, and a card closed by its Close button gives its history entry back; an open card floats on while its row is folded and stays one card when the row opens; the hand stands over a closed card and over what can be pressed, never over the words of an open card or of a closed card's form, and dragging over a message selects it and leaves the card open; Focus on a card's pill opens it as a window in the middle that alone takes presses and keeps the typed text, Escape, its cross and a press beside it put it back where it floated, a phone has no Focus; at a laptop width the focused window's right edge and the line between its summary and chat drag, step by keyboard, keep their size after a reload, fit a smaller window and reset by double click, and a phone has neither.
import { mkdirSync, writeFileSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, test } from 'vitest'
import type { Locator, Page } from 'playwright-core'
import { othrysHome } from '#store/paths.ts'
import { logsDir } from '#diagnostics/diagnostics.ts'
import { startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'
import { UI_METRICS_INTERVAL_MS } from '#web-app/ui-metrics.ts'
import { focusFromPill, nextFrames, openTitan, pressableAround } from '../setup/browser/page.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

const LAPTOP = {
  width: 1440,
  height: 900,
}
const TWO_PLACES = {
  width: 1900,
  height: 900,
}
const ROWS_FILL_THE_WINDOW = 3000
const PHONE = {
  width: 390,
  height: 844,
}

async function titanWithCards({ titles }: { titles: string[] }) {
  const titan = await othrys.titan()
  await titan.owner({
    args: [
      'view',
      'set',
      '--json',
      JSON.stringify({ rowsWidth: ROWS_FILL_THE_WINDOW }),
    ],
  })
  const ids: string[] = []

  for (const [
    index,
    title,
  ] of titles.entries()) {
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        `floating-${index}`,
        '--title',
        title,
      ],
    })
    ids.push((await titan.task({ key: `floating-${index}` })).id as string)
  }

  return {
    titan,
    ids,
  }
}

const rowTitle = ({
  page,
  id,
}: {
  page: Page
  id: string
}) => page.locator(`[data-column] [data-card="${id}"]`)

const floating = ({
  page,
  id,
}: {
  page: Page
  id: string
}) => page.locator(`[data-floating-card="${id}"]`)

const openFromRow = async ({
  page,
  id,
}: {
  page: Page
  id: string
}) => {
  await rowTitle({
    page,
    id,
  }).focus()
  await page.keyboard.press('Enter')
  await floating({
    page,
    id,
  }).waitFor()
  await until({
    what: 'focus inside the opened card',
    check: () => floating({
      page,
      id,
    }).evaluate(card => card.contains(document.activeElement)),
  })
}

const cursorOver = ({ place }: { place: Locator }) =>
  place.evaluate(element => getComputedStyle(element).cursor)

const floatingIds = ({ page }: { page: Page }) => page.evaluate(() =>
  [...document.querySelectorAll<HTMLElement>('[data-floating-card]')].map(card => card.dataset.floatingCard))

const messageBox = ({
  page,
  id,
}: {
  page: Page
  id: string
}) => floating({
  page,
  id,
}).getByRole(
  'textbox',
  {
    name: 'Message worker',
    exact: true,
  },
)

const cardFlows = ({ titan }: { titan: Titan }) => readdirSync(logsDir())
  .filter(file => file.endsWith('.jsonl'))
  .flatMap(file => readFileSync(
    join(
      logsDir(),
      file,
    ),
    'utf8',
  ).split('\n'))
  .filter(line => line.includes('"operation":"page.flow"'))
  .map(line => JSON.parse(line))
  .filter(line => line.titanId === titan.id)
  .map(line => line.action as string)

test.each([
  {
    engine: 'chrome',
    touch: false,
  },
  {
    engine: 'webkit',
    touch: false,
  },
  {
    engine: 'chrome',
    touch: true,
  },
  {
    engine: 'webkit',
    touch: true,
  },
] as const)(
  'opening a card leaves the focus ring for keyboard navigation ($engine, touch=$touch)',
  async ({
    engine,
    touch,
  }) => {
    const {
      titan,
      ids: [id],
    } = await titanWithCards({ titles: ['Focus follows the opening gesture'] })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport: touch ? PHONE : LAPTOP,
      engine,
      touch,
      reducedMotion: true,
    })
    const title = rowTitle({
      page,
      id: id!,
    })
    const card = floating({
      page,
      id: id!,
    })
    const composer = page.locator(`[data-titan-workspace="${titan.id}"] .titan-chat .composer-text`)

    for (const focusBefore of [
      'page',
      'editor',
      'keyboard',
    ]) {
      if (focusBefore === 'editor') {
        await (touch ? composer.tap() : composer.click())
      }

      if (focusBefore === 'keyboard') {
        await page.keyboard.press('ArrowLeft')
      }

      const closedCard = title.locator('xpath=ancestor::article')
      const position = {
        x: 20,
        y: (await closedCard.boundingBox())!.height - 8,
      }

      await (touch ? closedCard.tap({ position }) : closedCard.click({ position }))
      await until({
        what: 'summary focused after pressing below the title',
        check: () => card.locator('.card-panel:not([hidden])').evaluate(panel => panel === document.activeElement),
      })
      expect(await card.evaluate(element => element.querySelector(':focus-visible') !== null)).toBe(false)
      await page.keyboard.press('Tab')
      expect(await card.evaluate(element => element.querySelector(':focus-visible') !== null)).toBe(true)
      await page.keyboard.press('Escape')
      await card.waitFor({ state: 'detached' })
    }

    await (touch ? title.tap() : title.click())
    await until({
      what: 'pointer focus inside the opened card',
      check: () => card.evaluate(element => element.contains(document.activeElement)),
    })
    expect(await card.evaluate(element => element.querySelector(':focus-visible') !== null)).toBe(false)
    await page.keyboard.press('Escape')
    await card.waitFor({ state: 'detached' })
    await title.focus()
    await page.keyboard.press('Enter')
    await until({
      what: 'keyboard focus inside the opened card',
      check: () => card.evaluate(element => element.contains(document.activeElement)),
    })
    expect(await card.evaluate(element => element.querySelector(':focus-visible') !== null)).toBe(true)
    await page.keyboard.press('Escape')
    await card.waitFor({ state: 'detached' })
    await composer.fill(`[@Focus follows the opening gesture](othrys-task:${id}) `)
    await page.keyboard.press('ArrowLeft')
    const chip = composer.locator('[data-kind=task]')
    await (touch ? chip.tap() : chip.click())
    await until({
      what: 'focus inside the card opened from a composer chip',
      check: () => card.evaluate(element => element.contains(document.activeElement)),
    })
    expect(await card.evaluate(element => element.querySelector(':focus-visible') !== null)).toBe(false)
  },
)

test(
  'a clicked card floats beside the chat with focus inside, grows with the window, and Escape closes it back to its row card',
  async () => {
    const {
      titan,
      ids: [card],
    } = await titanWithCards({ titles: ['Float me'] })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport: LAPTOP,
      beforeLoad: ({ page }) => page.clock.install(),
    })
    await rowTitle({
      page,
      id: card!,
    }).click()
    const cardWindow = page.getByRole(
      'dialog',
      {
        name: 'Float me',
        exact: true,
      },
    )
    await cardWindow.waitFor()
    await until({
      what: 'focus inside the floating card',
      check: () => cardWindow.evaluate(card => card.contains(document.activeElement)),
    })
    const layout = await cardWindow.evaluate(element => {
      const chat = document.querySelector('.workspace-chat')!.getBoundingClientRect()
      const box = element.getBoundingClientRect()

      return {
        clearOfChat: box.left >= chat.right,
        atTheRight: innerWidth - box.right < 40,
        modal: element.matches(':modal'),
      }
    })
    expect(layout).toEqual({
      clearOfChat: true,
      atTheRight: true,
      modal: false,
    })
    expect(await rowTitle({
      page,
      id: card!,
    }).getAttribute('aria-expanded')).toBe('true')

    const height = async () => (await cardWindow.boundingBox())!.height
    const before = await height()
    await page.setViewportSize({
      ...LAPTOP,
      height: LAPTOP.height + 200,
    })
    await until({
      what: 'the card to follow the taller window',
      check: async () => await height() > before + 100,
    })

    await page.keyboard.press('Escape')
    await cardWindow.waitFor({ state: 'detached' })
    await until({
      what: 'focus back on the card in its row',
      check: () => rowTitle({
        page,
        id: card!,
      }).evaluate(element => element === document.activeElement),
    })
    await page.clock.fastForward(UI_METRICS_INTERVAL_MS)
    await until({
      what: 'the card opening and closing in the page log',
      check: () => {
        const flows = cardFlows({ titan })

        return flows.includes('card.open') && flows.includes('card.close')
      },
    })
  },
)

test(
  'the hand stands only over what can be pressed, and the words of an open card can be selected with the mouse',
  async () => {
    const titan = await othrys.titan()
    othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Brief for roof'),
      reply: 'The roof is dry again',
    })
    await titan.startTask({ key: 'roof' })
    const { id } = await titan.task({ key: 'roof' })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport: LAPTOP,
    })
    const closed = page.locator(`[data-column] .card[data-task="${id}"]`)
    await closed.hover()
    expect(await cursorOver({ place: closed })).toBe('pointer')
    await openFromRow({
      page,
      id,
    })
    const card = floating({
      page,
      id,
    })
    const words = card.getByText('The roof is dry again')
    await words.waitFor()

    for (const place of [
      card.locator('[data-card-header]'),
      card.getByRole('tabpanel'),
      words,
    ]) {
      expect(await cursorOver({ place })).toBe('auto')
    }

    expect(await cursorOver({
      place: card.getByRole(
        'button',
        {
          name: 'Close',
          exact: true,
        },
      ),
    })).toBe('pointer')

    const box = (await words.boundingBox())!
    const y = box.y + box.height / 2
    await page.mouse.move(
      box.x + 1,
      y,
    )
    await page.mouse.down()
    await page.mouse.move(
      box.x + box.width - 1,
      y,
      { steps: 5 },
    )
    await page.mouse.up()
    expect(await page.evaluate(() => getSelection()?.toString())).toContain('The roof is dry')
    expect(await floatingIds({ page })).toEqual([id])
  },
)

test(
  'two cards float from 1800 px, and one more closes the one open the longest but not the one typed in',
  async () => {
    const {
      titan,
      ids: [
        first,
        second,
        third,
      ],
    } = await titanWithCards({
      titles: [
        'First open',
        'Second open',
        'Third open',
      ],
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport: TWO_PLACES,
    })
    await openFromRow({
      page,
      id: first!,
    })
    await openFromRow({
      page,
      id: second!,
    })
    expect(await floatingIds({ page })).toEqual([
      first,
      second,
    ])

    await messageBox({
      page,
      id: first!,
    }).fill('Still writing this')
    await messageBox({
      page,
      id: second!,
    }).focus()
    await openFromRow({
      page,
      id: third!,
    })
    expect(await floatingIds({ page })).toEqual([
      first,
      third,
    ])

    await openFromRow({
      page,
      id: second!,
    })
    expect(await floatingIds({ page })).toEqual([
      first,
      second,
    ])
    const clearOfChat = await page.evaluate(() => {
      const chat = document.querySelector('.workspace-chat')!.getBoundingClientRect()

      return [...document.querySelectorAll('[data-floating-card]')]
        .every(card => card.getBoundingClientRect().left >= chat.right)
    })
    expect(clearOfChat).toBe(true)

    await page.setViewportSize(LAPTOP)
    await until({
      what: 'one place at a laptop width',
      check: async () => JSON.stringify(await floatingIds({ page })) === JSON.stringify([second]),
    })
  },
)

test(
  'Focus on the pill opens a card as a window in the middle, which alone takes presses until it goes back to its place',
  async () => {
    const {
      titan,
      ids: [
        first,
        second,
        closed,
      ],
    } = await titanWithCards({
      titles: [
        'Focus first',
        'Focus second',
        'Focus closed',
      ],
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport: TWO_PLACES,
      reducedMotion: true,
    })

    for (const id of [
      first!,
      second!,
    ]) {
      await openFromRow({
        page,
        id,
      })
    }

    const card = floating({
      page,
      id: first!,
    })
    const box = messageBox({
      page,
      id: first!,
    })
    const pressable = ({ id }: { id: string }) => pressableAround({
      page,
      id,
    })
    const place = await card.boundingBox()
    await box.fill('Half a thought')
    await focusFromPill({
      page,
      card,
    })
    await expect.poll(() => pressable({ id: first! })).toEqual([])
    const window = (await card.boundingBox())!
    expect(window.x + window.width / 2).toBeCloseTo(
      TWO_PLACES.width / 2,
      0,
    )
    expect(window.width).toBeLessThan(TWO_PLACES.width)
    expect(await box.innerText()).toBe('Half a thought')

    await card.getByRole(
      'tab',
      { name: 'Activity' },
    ).focus()
    await page.keyboard.press('ControlOrMeta+l')
    await expect.poll(() => box.evaluate(element => element === document.activeElement)).toBe(true)

    const leaves = [
      () => page.keyboard.press('Escape'),
      () => card.getByRole(
        'button',
        {
          name: 'Close',
          exact: true,
        },
      ).click(),
      () => page.mouse.click(
        5,
        TWO_PLACES.height / 2,
      ),
    ]

    for (const [
      index,
      leave,
    ] of leaves.entries()) {
      if (index > 0) {
        await focusFromPill({
          page,
          card,
        })
        await expect.poll(() => pressable({ id: first! })).toEqual([])
      }

      await leave()
      await expect.poll(() => card.boundingBox()).toEqual(place)
      expect(await floatingIds({ page })).toEqual([
        first,
        second,
      ])
    }

    expect(await box.innerText()).toBe('Half a thought')

    await focusFromPill({
      page,
      card: page.locator('[data-column] .card').filter({ hasText: 'Focus closed' }),
    })
    await expect.poll(() => floatingIds({ page })).toContain(closed)
    await expect.poll(() => pressable({ id: closed! })).toEqual([])
  },
)

test(
  'a phone has no Focus on the pill of a card',
  async () => {
    const {
      titan,
      ids: [id],
    } = await titanWithCards({ titles: ['Phone pill'] })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport: PHONE,
      touch: true,
    })
    await openFromRow({
      page,
      id: id!,
    })
    const pill = page.locator('.card-menu:popover-open')

    if (await pill.count() === 0) {
      await floating({
        page,
        id: id!,
      }).getByRole(
        'button',
        { name: 'Card actions' },
      )
        .click()
    }

    await pill.getByRole(
      'button',
      { name: 'Hide' },
    ).waitFor()
    expect(await pill.getByRole(
      'button',
      { name: 'Focus' },
    ).count()).toBe(0)
  },
)

test(
  'a wider chat leaves room for fewer floating cards, and none is cut off',
  async () => {
    const {
      titan,
      ids: [
        first,
        second,
      ],
    } = await titanWithCards({
      titles: [
        'Read the report',
        'Answer the letter',
      ],
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport: TWO_PLACES,
    })

    for (const id of [
      first!,
      second!,
    ]) {
      await openFromRow({
        page,
        id,
      })
    }

    expect(await floatingIds({ page })).toEqual([
      first,
      second,
    ])
    const border = page.locator(`[data-titan-workspace="${titan.id}"]`).getByRole(
      'separator',
      { name: 'Resize Titan panel' },
    )
    await border.focus()
    await page.keyboard.press('End')
    await until({
      what: 'only the last opened card to stay, whole and clear of the chat',
      check: () => page.evaluate(
        ({
          titanId,
          open,
        }) => {
          const cards = [...document.querySelectorAll<HTMLElement>('[data-floating-card]')]
          const chat = document.querySelector(`[data-titan-workspace="${titanId}"] .titan-chat`)!

          return cards.length === 1 && cards[0]!.dataset.floatingCard === open
            && cards[0]!.getBoundingClientRect().left > chat.getBoundingClientRect().right
        },
        {
          titanId: titan.id,
          open: second!,
        },
      ),
    })
  },
)

test(
  'a card closed because one more opened keeps its unsent text',
  async () => {
    const {
      titan,
      ids: [
        first,
        second,
      ],
    } = await titanWithCards({
      titles: [
        'Has a draft',
        'Opened after',
      ],
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport: LAPTOP,
    })
    await openFromRow({
      page,
      id: first!,
    })
    await messageBox({
      page,
      id: first!,
    }).fill('Words I have not sent')
    await openFromRow({
      page,
      id: second!,
    })
    await floating({
      page,
      id: first!,
    }).waitFor({ state: 'detached' })
    expect(await floatingIds({ page })).toEqual([second])

    await openFromRow({
      page,
      id: first!,
    })
    expect(await messageBox({
      page,
      id: first!,
    }).innerText()).toBe('Words I have not sent')
    await until({
      what: 'the unsent text in the saved draft',
      check: () => othrys.home().scopes[titan.id]?.drafts[first!]?.text === 'Words I have not sent',
    })
  },
)

test(
  'Escape closes the last used card, not the last opened',
  async () => {
    const {
      titan,
      ids: [
        first,
        second,
      ],
    } = await titanWithCards({
      titles: [
        'Used last',
        'Opened last',
      ],
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport: TWO_PLACES,
    })
    await openFromRow({
      page,
      id: first!,
    })
    await openFromRow({
      page,
      id: second!,
    })
    await floating({
      page,
      id: first!,
    }).getByRole(
      'tab',
      {
        name: 'Activity',
        exact: true,
      },
    )
      .click()
    await page.keyboard.press('Escape')
    await floating({
      page,
      id: first!,
    }).waitFor({ state: 'detached' })
    expect(await floatingIds({ page })).toEqual([second])
    await until({
      what: 'focus back on the closed card in its row',
      check: () => rowTitle({
        page,
        id: first!,
      }).evaluate(element => element === document.activeElement),
    })
  },
)

test(
  'a row\'s New task stays in reach while a card floats over the row',
  async () => {
    const {
      titan,
      ids: [card],
    } = await titanWithCards({ titles: ['Floating over Ideas'] })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport: LAPTOP,
    })
    await openFromRow({
      page,
      id: card!,
    })
    const workspace = page.locator('[data-titan-workspace][data-active=true]')
    await workspace.getByRole(
      'button',
      {
        name: 'New task in Ideas',
        exact: true,
      },
    ).click()
    await workspace.getByRole(
      'textbox',
      {
        name: 'Task title',
        exact: true,
      },
    ).waitFor()
  },
)

test(
  'on a phone Back closes the open card and leaves the Titan where it was, and a card closed another way leaves no entry behind',
  async () => {
    const {
      titan,
      ids: [
        first,
        second,
      ],
    } = await titanWithCards({
      titles: [
        'Full screen',
        'Opened after',
      ],
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport: PHONE,
    })
    const titanAddress = page.url()
    const beforeCard = () => page.evaluate(() =>
      history.state?.beforeCard === true && !history.state?.floatingCard)
    await page.evaluate(() => history.pushState(
      { beforeCard: true },
      '',
    ))

    await openFromRow({
      page,
      id: first!,
    })
    await until({
      what: 'the open card to own the history entry',
      check: () => page.evaluate(
        id => history.state?.floatingCard === id,
        first,
      ),
    })
    await page.evaluate(() => history.back())
    await floating({
      page,
      id: first!,
    }).waitFor({ state: 'detached' })
    await until({
      what: 'Back to land on the entry from before the card',
      check: beforeCard,
    })
    expect(page.url()).toBe(titanAddress)
    await rowTitle({
      page,
      id: first!,
    }).waitFor()

    await openFromRow({
      page,
      id: first!,
    })
    await until({
      what: 'the reopened card to own the history entry',
      check: () => page.evaluate(
        id => history.state?.floatingCard === id,
        first,
      ),
    })
    await floating({
      page,
      id: first!,
    }).getByRole(
      'button',
      {
        name: 'Close',
        exact: true,
      },
    )
      .click()
    await floating({
      page,
      id: first!,
    }).waitFor({ state: 'detached' })
    await until({
      what: 'the closed card to give its history entry back',
      check: beforeCard,
    })

    await openFromRow({
      page,
      id: first!,
    })
    await openFromRow({
      page,
      id: second!,
    })
    expect(await floatingIds({ page })).toEqual([second])
    await until({
      what: 'the replacement card to own the history entry',
      check: () => page.evaluate(
        id => history.state?.floatingCard === id,
        second,
      ),
    })
    await page.evaluate(() => history.back())
    await floating({
      page,
      id: second!,
    }).waitFor({ state: 'detached' })
    await until({
      what: 'one Back to close the card that replaced the first',
      check: beforeCard,
    })

    await page.evaluate(() => history.back())
    await until({
      what: 'Back to do what it did before any card opened',
      check: async () => !await beforeCard(),
    })
    expect(page.url()).toBe(titanAddress)
  },
)

test(
  'a card open on a phone stays open when the browser is late to go back for a turned screen or for the card before it',
  async () => {
    const {
      titan,
      ids: [
        first,
        second,
      ],
    } = await titanWithCards({
      titles: [
        'Turned twice',
        'Opened right after',
      ],
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport: PHONE,
    })

    const ownsEntry = ({ id }: { id: string }) => page.evaluate(
      id => history.state?.floatingCard === id,
      id,
    )

    const holdBack = () => page.evaluate(() => {
      const back = history.back.bind(history)

      history.back = () => {
        history.back = back
        document.documentElement.dataset.backHeld = 'true'
      }
    })
    const backHeld = page.locator('html[data-back-held]')

    const letBackLand = () => page.evaluate(() => {
      delete document.documentElement.dataset.backHeld

      return new Promise<void>(resolve => {
        addEventListener(
          'popstate',
          () => resolve(),
          { once: true },
        )
        history.back()
      })
    })

    await openFromRow({
      page,
      id: first!,
    })
    await until({
      what: 'the open card to own the history entry',
      check: () => ownsEntry({ id: first! }),
    })
    await holdBack()
    await page.setViewportSize(LAPTOP)
    await backHeld.waitFor()
    await page.setViewportSize(PHONE)
    await page.getByRole(
      'button',
      { name: 'open navigation' },
    ).waitFor()
    await letBackLand()
    await until({
      what: 'the card to own a history entry again after the turn',
      check: () => ownsEntry({ id: first! }),
    })
    expect(await floatingIds({ page })).toEqual([first])

    await holdBack()
    await floating({
      page,
      id: first!,
    }).getByRole(
      'button',
      {
        name: 'Close',
        exact: true,
      },
    )
      .click()
    await backHeld.waitFor()
    await openFromRow({
      page,
      id: second!,
    })
    await letBackLand()
    await until({
      what: 'the second card to own the history entry',
      check: () => ownsEntry({ id: second! }),
    })
    expect(await floatingIds({ page })).toEqual([second])

    await page.evaluate(() => history.back())
    await floating({
      page,
      id: second!,
    }).waitFor({ state: 'detached' })
  },
)

test(
  'a swipe on a phone and then a turn of the phone keep the Titan and its open card, also with other Titans beside it',
  async () => {
    await othrys.titan()
    const {
      titan,
      ids: [card],
    } = await titanWithCards({ titles: ['Swiped and turned'] })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport: PHONE,
    })
    const titanAddress = page.url()
    await openFromRow({
      page,
      id: card!,
    })
    const middle = PHONE.height / 2
    await page.mouse.move(
      300,
      middle,
    )
    await page.mouse.down()
    await page.mouse.move(
      60,
      middle,
      { steps: 4 },
    )
    await page.mouse.up()

    await page.setViewportSize(LAPTOP)
    await nextFrames({
      page,
      count: 10,
    })
    expect(page.url()).toBe(titanAddress)
    await page.setViewportSize(PHONE)
    await floating({
      page,
      id: card!,
    }).getByRole(
      'button',
      {
        name: 'Close',
        exact: true,
      },
    )
      .click()
    await floating({
      page,
      id: card!,
    }).waitFor({ state: 'detached' })
  },
)

test(
  'an open card floats on while its row is folded and stays one card when the row opens again',
  async () => {
    const {
      titan,
      ids: [card],
    } = await titanWithCards({ titles: ['Outlives the fold'] })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport: LAPTOP,
    })
    await openFromRow({
      page,
      id: card!,
    })
    const heading = page.locator('[data-titan-workspace][data-active=true] [data-column-heading="ideas"]')
    await heading.click()
    await expect.poll(() => heading.getAttribute('aria-expanded')).toBe('false')
    await messageBox({
      page,
      id: card!,
    }).fill('Still here')
    expect(await floatingIds({ page })).toEqual([card])

    await heading.click()
    await expect.poll(() => heading.getAttribute('aria-expanded')).toBe('true')
    expect(await floatingIds({ page })).toEqual([card])
    expect(await rowTitle({
      page,
      id: card!,
    }).count()).toBe(1)
    expect(await messageBox({
      page,
      id: card!,
    }).innerText()).toBe('Still here')

    await heading.click()
    await expect.poll(() => heading.getAttribute('aria-expanded')).toBe('false')
    await floating({
      page,
      id: card!,
    }).getByRole(
      'button',
      {
        name: 'Close',
        exact: true,
      },
    )
      .click()
    await until({
      what: 'focus on the folded row heading after closing the card',
      check: () => heading.evaluate(element => element === document.activeElement),
    })
  },
)

test.each([
  { theme: 'light' },
  { theme: 'dark' },
])(
  'focused cards remember draggable widths, fit smaller windows, and reset ($theme)',
  async ({ theme }) => {
    const { titan } = await titanWithCards({ titles: [] })
    await titan.owner({
      args: [
        'view',
        'set',
        '--json',
        JSON.stringify({ theme }),
      ],
    })
    const pictures = join(
      othrysHome(),
      'screenshots',
    )
    mkdirSync(
      pictures,
      { recursive: true },
    )
    const picture = join(
      othrysHome(),
      'documents',
      'resize-picture.png',
    )
    mkdirSync(
      join(
        othrysHome(),
        'documents',
      ),
      { recursive: true },
    )
    writeFileSync(
      picture,
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
        'base64',
      ),
    )
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'resizing',
        '--title',
        'Arrange the garden',
        '--brief',
        `Plan the flower beds. ![Garden plan](${picture})`,
      ],
    })
    const { id } = await titan.task({ key: 'resizing' })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport: LAPTOP,
      reducedMotion: true,
      recordVideo: { dir: pictures },
    })
    await openFromRow({
      page,
      id,
    })
    const card = floating({
      page,
      id,
    })
    await focusFromPill({
      page,
      card,
    })
    const details = card.locator('.card-details')
    const width = card.getByRole(
      'separator',
      {
        name: 'Resize focused task card',
        exact: true,
      },
    )
    const middle = card.getByRole(
      'separator',
      {
        name: 'Resize summary width',
        exact: true,
      },
    )
    await width.waitFor()
    const initial = (await card.boundingBox())!
    const initialSummary = (await details.boundingBox())!.width
    expect(initial.width).toBe(1040)
    await page.screenshot({
      path: join(
        pictures,
        `focus-before-1440-${theme}.png`,
      ),
    })

    const drag = async ({
      edge,
      by,
    }: {
      edge: Locator
      by: number
    }) => {
      const bounds = (await edge.boundingBox())!
      await page.mouse.move(
        bounds.x + bounds.width / 2,
        bounds.y + bounds.height / 2,
      )
      await page.mouse.down()
      await page.mouse.move(
        bounds.x + bounds.width / 2 + by,
        bounds.y + bounds.height / 2,
      )
      await page.mouse.up()
    }

    await drag({
      edge: width,
      by: 80,
    })
    await expect.poll(async () => (await card.boundingBox())!.width).toBe(1200)
    await expect.poll(async () => (await details.boundingBox())!.width)
      .toBeGreaterThanOrEqual(initialSummary)
    const summaryAt1200 = (await details.boundingBox())!.width
    await page.setViewportSize(TWO_PLACES)
    await drag({
      edge: width,
      by: 200,
    })
    await expect.poll(async () => (await card.boundingBox())!.width).toBe(1600)
    await expect.poll(async () => (await details.boundingBox())!.width)
      .toBeGreaterThanOrEqual(summaryAt1200)
    await page.screenshot({
      path: join(
        pictures,
        `focus-wide-${theme}.png`,
      ),
    })
    await expect.poll(async () => (await card.locator('[data-card-header]').boundingBox())!.x)
      .toBe((await details.boundingBox())!.x)
    await drag({
      edge: width,
      by: -200,
    })
    await expect.poll(async () => (await card.boundingBox())!.width).toBe(1200)
    await page.setViewportSize(LAPTOP)
    const beforeMiddle = (await details.boundingBox())!.width
    await drag({
      edge: middle,
      by: -100,
    })
    await expect.poll(async () => (await details.boundingBox())!.width).toBeCloseTo(
      beforeMiddle - 100,
      0,
    )
    const resizedSummary = (await details.boundingBox())!.width
    await page.screenshot({
      path: join(
        pictures,
        `focus-after-1440-${theme}.png`,
      ),
    })
    await width.focus()
    await page.keyboard.press('Shift+ArrowLeft')
    await expect.poll(async () => (await card.boundingBox())!.width).toBe(1168)
    await middle.focus()
    await page.keyboard.press('ArrowRight')
    await expect.poll(async () => (await details.boundingBox())!.width).toBeCloseTo(
      resizedSummary + 8,
      0,
    )
    expect((await card.boundingBox())!.height).toBe(initial.height)
    await page.keyboard.press('Escape')
    await focusFromPill({
      page,
      card,
    })
    expect((await card.boundingBox())!.width).toBe(1168)
    await page.reload()
    await card.waitFor()
    await focusFromPill({
      page,
      card,
    })
    await expect.poll(async () => (await card.boundingBox())!.width).toBe(1168)
    await expect.poll(async () => (await details.boundingBox())!.width).toBeCloseTo(
      resizedSummary + 8,
      0,
    )
    await middle.focus()
    await page.keyboard.press('End')
    await page.setViewportSize({
      width: 1000,
      height: 760,
    })
    await expect.poll(async () => (await card.boundingBox())!.width).toBeLessThanOrEqual(968)
    expect((await card.boundingBox())!.x).toBeGreaterThanOrEqual(16)
    expect((await card.locator('.task-chat').boundingBox())!.width).toBeGreaterThanOrEqual(240)
    await page.screenshot({
      path: join(
        pictures,
        `focus-after-1000-${theme}.png`,
      ),
    })
    await width.dblclick()
    await middle.dblclick()
    await page.setViewportSize(LAPTOP)
    await expect.poll(async () => (await card.boundingBox())!.width).toBe(1040)
    await expect.poll(async () => (await details.boundingBox())!.width).toBeCloseTo(
      initialSummary,
      0,
    )
    await page.setViewportSize(PHONE)
    await expect.poll(() => width.count()).toBe(0)
    await expect.poll(() => middle.count()).toBe(0)
    await page.screenshot({
      path: join(
        pictures,
        `focus-phone-${theme}.png`,
      ),
    })
  },
)
