// Runs for: apps/server/chat, apps/server/messages, apps/server/preferences, apps/server/titan, apps/web/src/chat, apps/web/src/connection/connection-store.ts, apps/web/src/preferences, apps/web/src/shared/ui, apps/web/src/tasks, apps/web/src/tasks/card.tsx, apps/web/src/titan/titan-bar.tsx
// Holds: dragging the line that ends the project rows sets their width, which survives a reload and resets on a double click, and the next Titan starts where they end. Rows saved wider than the window keep that line in it, clear of the cards. With two Titans in view, using one opens it and the page stays still; a click in a Titan partly in the window still works and brings it in whole. A phone ignores the saved width. An open card's left edge drags to a width both open cards share, never one that closes a card or covers the chat, and the line under its summary drags up and down and leaves the message box whole; this device keeps both, a double click resets them, the keys move them and a phone has neither.
import { beforeAll, beforeEach, expect, test } from 'vitest'
import type { Locator, Page } from 'playwright-core'
import { DEFAULT_VIEW } from '#preferences/view.ts'
import { startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'
import { openTitan } from '../setup/browser/page.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

beforeEach(() => othrys.restart())

const HEIGHT = 900
const ROOM_FOR_TWO = {
  width: 2560,
  height: HEIGHT,
}
const LAPTOP = {
  width: 1440,
  height: HEIGHT,
}
const SMALL_WINDOW = {
  width: 1280,
  height: HEIGHT,
}
const ROWS_FOR_TWO_CARDS = 900
const CARD_WIDTH = 380
const NARROWEST_CARD = 340
const PAST_EVERY_LIMIT = 3000
const PHONE = {
  width: 390,
  height: 844,
}
const WIDER_THAN_THE_WINDOW = 3000

const setView = ({
  titan,
  patch,
}: {
  titan: Titan
  patch: Record<string, unknown>
}) => titan.owner({
  args: [
    'view',
    'set',
    '--json',
    JSON.stringify(patch),
  ],
})

const rowsLine = ({ workspace }: { workspace: Locator }) => workspace.getByRole(
  'separator',
  { name: 'Resize project rows' },
)

const workspaceOf = ({
  page,
  titan,
}: {
  page: Page
  titan: Titan
}) => page.locator(`[data-titan-workspace="${titan.id}"]`)

const edges = async ({ panel }: { panel: Locator }) => {
  const box = await panel.boundingBox()

  if (!box) {
    throw new Error('The panel is hidden')
  }

  return {
    left: Math.round(box.x),
    right: Math.round(box.x + box.width),
    width: Math.round(box.width),
  }
}

const dragBy = async ({
  page,
  line,
  distance,
  down = 0,
}: {
  page: Page
  line: Locator
  distance: number
  down?: number
}) => {
  const box = (await line.boundingBox())!
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await page.mouse.move(
    x,
    y,
  )
  await page.mouse.down()
  await page.mouse.move(
    x + distance,
    y + down,
    { steps: 5 },
  )
  await page.mouse.up()
}

const nameOf = ({ titan }: { titan: Titan }) => `Titan ${titan.id}`

async function neighbours() {
  const first = await othrys.titan()
  const second = await othrys.titan()
  await first.owner({
    args: [
      'titan',
      'set',
      '--name',
      nameOf({ titan: first }),
    ],
  })

  return {
    first,
    second,
  }
}

const openPath = ({ page }: { page: Page }) => new URL(page.url()).pathname

const wholeInWindow = async ({
  page,
  workspace,
}: {
  page: Page
  workspace: Locator
}) => {
  const {
    left,
    right,
  } = await edges({ panel: workspace })

  return left >= -1 && right <= page.viewportSize()!.width + 1
}

test(
  'the project rows keep the width they are dragged to, the next Titan starts where they end, and a double click puts the default back',
  async () => {
    const {
      first,
      second,
    } = await neighbours()
    const page = await openTitan({
      port: othrys.port(),
      titanId: first.id,
      viewport: ROOM_FOR_TWO,
      reducedMotion: true,
    })
    const workspace = workspaceOf({
      page,
      titan: first,
    })
    const rows = workspace.locator('.titan-main')
    const chat = workspace.locator('.workspace-chat')
    const next = workspaceOf({
      page,
      titan: second,
    })
    const line = rowsLine({ workspace })
    await next.locator('.composer-text').waitFor()
    await line.waitFor()

    const widths = async () => ({
      rows: (await edges({ panel: rows })).width,
      chat: (await edges({ panel: chat })).width,
    })
    const started = await widths()
    expect(started.rows).toBe(DEFAULT_VIEW.rowsWidth)
    expect(await wholeInWindow({
      page,
      workspace: next,
    })).toBe(true)

    const wider = {
      rows: started.rows + 100,
      chat: started.chat,
    }
    await dragBy({
      page,
      line,
      distance: 100,
    })
    await until({
      what: 'the dragged width to save',
      check: async () => (await first.owner({
        args: [
          'view',
          'show',
        ],
      })).view.rowsWidth === wider.rows,
    })
    expect(await widths()).toEqual(wider)
    expect((await edges({ panel: next })).left).toBe((await edges({ panel: workspace })).right)

    await page.reload()
    await line.waitFor()
    await until({
      what: 'the dragged width after a reload',
      check: async () => (await widths()).rows === wider.rows,
    })

    await line.dblclick()
    await until({
      what: 'the default width after a double click',
      check: async () => (await widths()).rows === DEFAULT_VIEW.rowsWidth,
    })
  },
)

test(
  'rows saved wider than the window keep the line that ends them in it, where it drags them narrower and leaves a card clickable to its edge',
  async () => {
    const titan = await othrys.titan()
    await setView({
      titan,
      patch: { rowsWidth: WIDER_THAN_THE_WINDOW },
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'At the edge',
      ],
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport: SMALL_WINDOW,
      reducedMotion: true,
    })
    const workspace = workspaceOf({
      page,
      titan,
    })
    const rows = workspace.locator('.titan-main')
    const line = rowsLine({ workspace })
    await until({
      what: 'the Titan to fill the window with its line inside',
      check: async () => (await edges({ panel: workspace })).width === SMALL_WINDOW.width
        && (await edges({ panel: line })).right <= SMALL_WINDOW.width,
    })
    const card = workspace.locator('[data-column] [data-card]')
    await card.click({
      position: {
        x: (await edges({ panel: card })).width - 2,
        y: 20,
      },
    })
    await page.locator('[data-floating-card]').waitFor()
    await page.keyboard.press('Escape')
    const { width } = await edges({ panel: rows })
    await dragBy({
      page,
      line,
      distance: -100,
    })
    await until({
      what: 'the rows to end where the line was let go',
      check: async () => (await edges({ panel: rows })).width === width - 100,
    })
  },
)

test(
  'with two Titans in view, using one opens it and neither using nor picking one moves the page',
  async () => {
    const {
      first,
      second,
    } = await neighbours()
    const page = await openTitan({
      port: othrys.port(),
      titanId: first.id,
      viewport: ROOM_FOR_TWO,
      reducedMotion: true,
    })
    const next = workspaceOf({
      page,
      titan: second,
    })
    const box = next.locator('.titan-chat .composer-text')
    await box.waitFor()
    await until({
      what: 'both Titans in the window',
      check: async () => await wholeInWindow({
        page,
        workspace: next,
      }) && await wholeInWindow({
        page,
        workspace: workspaceOf({
          page,
          titan: first,
        }),
      }),
    })
    const place = await edges({ panel: next })

    await box.click()
    await page.keyboard.type('For the second Titan')
    await until({
      what: 'the used Titan to be the open one',
      check: async () => openPath({ page }) === `/titan/${second.id}/`
        && await next.getAttribute('data-active') === 'true',
    })
    expect(await box.innerText()).toContain('For the second Titan')
    expect(await edges({ panel: next })).toEqual(place)

    await page.locator('.topbar').getByRole(
      'button',
      { name: nameOf({ titan: first }) },
    )
      .first()
      .click()
    await until({
      what: 'the picked Titan to be the open one',
      check: () => openPath({ page }) === `/titan/${first.id}/`,
    })
    expect(await edges({ panel: next })).toEqual(place)
  },
)

test(
  'a click in a Titan that is only partly in the window does its work and brings the whole Titan in, which stays in when it grows',
  async () => {
    const {
      first,
      second,
    } = await neighbours()
    const page = await openTitan({
      port: othrys.port(),
      titanId: first.id,
      viewport: LAPTOP,
      reducedMotion: true,
    })
    const next = workspaceOf({
      page,
      titan: second,
    })
    const add = next.getByRole(
      'button',
      { name: 'Add to message' },
    ).first()
    await add.waitFor()
    expect(await wholeInWindow({
      page,
      workspace: next,
    })).toBe(false)

    const whole = () => wholeInWindow({
      page,
      workspace: next,
    })
    await add.click()
    await until({
      what: 'the clicked menu to open',
      check: async () => await add.getAttribute('aria-expanded') === 'true',
    })
    await until({
      what: 'the whole Titan in the window',
      check: whole,
    })

    await page.keyboard.press('Escape')

    for (const name of [
      'Fold chat',
      'Unfold chat',
    ]) {
      await next.getByRole(
        'button',
        {
          name,
          exact: true,
        },
      ).click()
    }

    await next.locator('.titan-chat').waitFor()
    await until({
      what: 'the whole Titan in the window after its chat unfolds',
      check: whole,
    })
  },
)

test(
  'an open Titan stays whole when its rows grow near the right edge',
  async () => {
    const {
      first,
      second,
    } = await neighbours()
    const page = await openTitan({
      port: othrys.port(),
      titanId: first.id,
      viewport: ROOM_FOR_TWO,
      reducedMotion: true,
    })
    const next = workspaceOf({
      page,
      titan: second,
    })
    const line = rowsLine({ workspace: next })
    await line.waitFor()
    const rows = next.locator('.titan-main')
    const startingWidth = (await edges({ panel: rows })).width
    await line.focus()
    await page.keyboard.press('End')
    await until({
      what: 'the grown Titan to remain whole',
      check: async () => openPath({ page }) === `/titan/${second.id}/`
        && (await edges({ panel: rows })).width > startingWidth
        && await wholeInWindow({
          page,
          workspace: next,
        }),
    })
  },
)

test(
  'a line dragged until its Titan passes the window stays under the pointer, and letting go brings the Titan in whole',
  async () => {
    const { second } = await neighbours()
    const page = await openTitan({
      port: othrys.port(),
      titanId: second.id,
      viewport: LAPTOP,
      reducedMotion: true,
    })
    const workspace = workspaceOf({
      page,
      titan: second,
    })
    const chat = workspace.locator('.workspace-chat')
    const whole = () => wholeInWindow({
      page,
      workspace,
    })
    await workspace.locator('.composer-text').waitFor()
    await until({
      what: 'the last Titan whole at the right of the window',
      check: async () => await whole()
        && (await edges({ panel: workspace })).right === LAPTOP.width,
    })
    const { right } = await edges({ panel: chat })
    await page.mouse.move(
      right,
      HEIGHT / 2,
    )
    await page.mouse.down()
    await page.mouse.move(
      right + 100,
      HEIGHT / 2,
      { steps: 5 },
    )
    await until({
      what: 'the chat to end under the pointer',
      check: async () => (await edges({ panel: chat })).right === right + 100,
    })
    expect(await whole()).toBe(false)
    await page.mouse.up()
    await until({
      what: 'the whole Titan in the window',
      check: whole,
    })
  },
)

test(
  'a phone gives the chat and the rows a screen each, whatever width the rows have on the computer',
  async () => {
    const titan = await othrys.titan()
    await setView({
      titan,
      patch: { rowsWidth: WIDER_THAN_THE_WINDOW },
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport: PHONE,
      touch: true,
    })
    const workspace = workspaceOf({
      page,
      titan,
    })
    await workspace.locator('.composer-text').waitFor()
    expect((await edges({ panel: workspace.locator('.workspace-chat') })).width).toBe(PHONE.width)
    expect((await edges({ panel: workspace.locator('.titan-main') })).width).toBe(PHONE.width)
    expect(await rowsLine({ workspace }).isVisible()).toBe(false)
  },
)

async function titanWithOpenCards({ titles }: { titles: string[] }) {
  const titan = await othrys.titan()
  await setView({
    titan,
    patch: { rowsWidth: ROWS_FOR_TWO_CARDS },
  })

  for (const title of titles) {
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        title,
      ],
    })
  }

  const page = await openTitan({
    port: othrys.port(),
    titanId: titan.id,
    viewport: ROOM_FOR_TWO,
    reducedMotion: true,
  })
  const cards = titles.map(name => page.getByRole(
    'dialog',
    {
      name,
      exact: true,
    },
  ))

  for (const [
    index,
    title,
  ] of titles.entries()) {
    await workspaceOf({
      page,
      titan,
    }).locator('[data-column] [data-card]')
      .filter({ hasText: title })
      .press('Enter')
    await cards[index]!.waitFor()
  }

  return {
    titan,
    page,
    cards,
  }
}

const cardLine = ({ card }: { card: Locator }) => card.getByRole(
  'separator',
  { name: 'Resize task card' },
)

test(
  'an open card is as wide as its left edge is dragged, which this device keeps, and a double click puts the usual width back',
  async () => {
    const {
      page,
      titan,
      cards: [
        first,
        second,
      ],
    } = await titanWithOpenCards({
      titles: [
        'Read the letter',
        'Answer the letter',
      ],
    })
    const widths = async () => [
      (await edges({ panel: first! })).width,
      (await edges({ panel: second! })).width,
    ]
    expect(await widths()).toEqual([
      CARD_WIDTH,
      CARD_WIDTH,
    ])
    const started = await edges({ panel: first! })

    await dragBy({
      page,
      line: cardLine({ card: first! }),
      distance: -40,
    })
    expect((await edges({ panel: first! })).left).toBe(started.left - 40)
    expect(await widths()).toEqual([
      CARD_WIDTH + 20,
      CARD_WIDTH + 20,
    ])

    await page.reload()
    await first!.waitFor()
    await until({
      what: 'both cards at the dragged width after a reload',
      check: async () => (await widths()).every(width => width === CARD_WIDTH + 20),
    })

    await dragBy({
      page,
      line: cardLine({ card: second! }),
      distance: -PAST_EVERY_LIMIT,
    })
    const chat = workspaceOf({
      page,
      titan,
    }).locator('.workspace-chat')
    const chatEnd = (await edges({ panel: chat })).right
    expect((await edges({ panel: first! })).left).toBeGreaterThan(chatEnd)
    const [widest] = await widths()
    expect(widest).toBeGreaterThan(CARD_WIDTH + 20)

    await cardLine({ card: second! }).dblclick()
    expect(await widths()).toEqual([
      CARD_WIDTH,
      CARD_WIDTH,
    ])

    await cardLine({ card: second! }).press('ArrowLeft')
    expect((await widths())[1]).toBeGreaterThan(CARD_WIDTH)
    await cardLine({ card: second! }).press('Home')
    expect((await widths())[1]).toBe(NARROWEST_CARD)

    await page.setViewportSize(PHONE)
    await until({
      what: 'the open card to fill the phone',
      check: async () => (await edges({ panel: page.locator('[data-floating-card]') })).width === PHONE.width,
    })
    expect(await page.getByRole('separator').count()).toBe(0)
  },
)

test(
  'the line between a card\'s summary and its chat drags up and down, stays there after a reload, and leaves the message box whole',
  async () => {
    const {
      page,
      cards: [card],
    } = await titanWithOpenCards({ titles: ['Read the long letter'] })
    const line = card!.getByRole(
      'separator',
      { name: 'Resize summary' },
    )
    const boxOf = async ({ panel }: { panel: Locator }) => (await panel.boundingBox())!
    const lineAt = async () => Math.round((await boxOf({ panel: line })).y)
    const usual = await lineAt()
    const halfPixelOfRounding = 1

    const lineMoved = async ({ by }: { by: number }) => {
      const off = Math.abs(await lineAt() - usual - by)

      return off <= halfPixelOfRounding
    }

    await dragBy({
      page,
      line,
      distance: 0,
      down: 80,
    })
    expect(await lineMoved({ by: 80 })).toBe(true)
    await page.reload()
    await line.waitFor()
    await until({
      what: 'the line where it was dragged after a reload',
      check: () => lineMoved({ by: 80 }),
    })

    await dragBy({
      page,
      line,
      distance: 0,
      down: PAST_EVERY_LIMIT,
    })
    const composer = await boxOf({ panel: card!.locator('.composer') })
    const whole = await boxOf({ panel: card! })
    expect(composer.y).toBeGreaterThan(await lineAt())
    expect(composer.y + composer.height).toBeLessThan(whole.y + whole.height)

    await line.dblclick()
    expect(await lineMoved({ by: 0 })).toBe(true)
    await line.press('ArrowUp')
    expect(await lineAt()).toBeLessThan(usual)
  },
)
