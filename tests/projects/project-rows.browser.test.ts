// Runs for: apps/server/preferences, apps/web/src/shared/ui, apps/web/src/tasks, apps/web/src/tasks/card.tsx
// Holds: a closed project row is one line with only its counts and opens and closes from its header by a click and by Enter with focus kept, and by Space on Ideas; a card alone in its line is as wide as the cards of a full line and opening a card moves none of them; the buttons of a hovered card cover neither its first line nor its row's buttons; an open row without cards takes only its header; an Ideas card dragged onto a closed project row moves into that project while a project card dragged there stays; dragging a row reorders the rows and survives a reload, Ideas stays first, and the keyboard reorders from the row's header with Space and the arrows, with focus kept and the row neither opened nor closed; on a touch phone a long press on a row's header drags it and saves the order, a quick swipe over a header scrolls the rows and moves nothing, and a tap opens and closes the row.
import { beforeAll, beforeEach, expect, test } from 'vitest'
import type { CDPSession, Locator, Page } from 'playwright-core'
import { startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'
import { columnOf } from '../setup/settings-file.ts'
import { nextFrames, openTitan } from '../setup/browser/page.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

beforeEach(() => othrys.restart())

async function titanWithRows() {
  const titan = await othrys.titan()
  const folders = {
    alpha: titan.folder({ name: 'alpha' }),
    beta: titan.folder({ name: 'beta' }),
  }

  for (const folder of Object.values(folders)) {
    await titan.owner({
      args: [
        'project',
        'add',
        folder,
      ],
    })
  }

  const tasks = [
    {
      key: 'idea',
      title: 'Loose idea',
    },
    {
      key: 'ask',
      title: 'Alpha question',
      project: folders.alpha,
    },
    {
      key: 'quiet',
      title: 'Alpha chore',
      project: folders.alpha,
    },
  ]

  for (const task of tasks) {
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        task.key,
        '--title',
        task.title,
        ...task.project ? [
          '--project',
          task.project,
        ] : [],
      ],
    })
  }

  await titan.owner({
    args: [
      'send',
      '--task',
      'ask',
      '--to-owner',
      '--text',
      'Which option?',
    ],
  })

  return {
    titan,
    alpha: columnOf({ path: folders.alpha })!,
    beta: columnOf({ path: folders.beta })!,
  }
}

const rowOrder = ({
  page,
  titan,
}: {
  page: Page
  titan: Titan
}) => page.evaluate(
  id => [...document.querySelectorAll<HTMLElement>(`[data-titan-workspace="${id}"] [data-column]`)]
    .map(row => row.dataset.column),
  titan.id,
)

const focusedIn = ({ target }: { target: Locator }) => target.evaluate(element =>
  element.contains(document.activeElement))

const SETTLING_FRAMES = 10

const dragOnto = async ({
  page,
  source,
  target,
  row,
  lights = false,
  settled,
}: {
  page: Page
  source: Locator
  target: Locator
  row?: Locator
  lights?: boolean
  settled?(): Promise<boolean>
}) => {
  const from = await source.boundingBox()
  const to = await target.boundingBox()

  if (!from || !to) {
    throw new Error('A drag end is hidden')
  }

  const start = {
    x: from.x + Math.min(
      40,
      from.width / 2,
    ),
    y: from.y + Math.min(
      20,
      from.height / 2,
    ),
  }
  await page.mouse.move(
    start.x,
    start.y,
  )
  await page.mouse.down()
  await page.mouse.move(
    start.x + 12,
    start.y + 4,
    { steps: 3 },
  )
  await page.locator('[data-drag-preview]').waitFor()
  await page.mouse.move(
    to.x + to.width / 2,
    to.y + to.height / 2,
    { steps: 12 },
  )

  if (row && lights) {
    await until({
      what: 'the row to light up as a drop target',
      check: async () => await row.getAttribute('data-ideas-armed') === 'true',
    })
  }

  if (row && !lights) {
    await nextFrames({
      page,
      count: SETTLING_FRAMES,
    })
    expect(await row.getAttribute('data-ideas-armed')).toBe('false')
  }

  if (settled) {
    await until({
      what: 'the drag to settle over its target',
      check: settled,
    })
  }

  await page.mouse.up()
  await page.locator('[data-drag-preview]').waitFor({ state: 'detached' })
}

test(
  'a closed project row is one line with only its counts, its header opens and closes it by click and Enter without losing focus, and Space does it on Ideas',
  async () => {
    const {
      titan,
      alpha,
    } = await titanWithRows()
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      reducedMotion: true,
    })
    const row = page.locator(`[data-titan-workspace="${titan.id}"] [data-column="${alpha}"]`)
    const toggle = row.locator('[data-column-heading]')
    await row.getByText(
      'Alpha chore',
      { exact: true },
    ).waitFor()
    expect(await toggle.getAttribute('aria-expanded')).toBe('true')

    await toggle.focus()
    await page.keyboard.press('Enter')
    await until({
      what: 'Enter to close the row',
      check: async () => await toggle.getAttribute('aria-expanded') === 'false',
    })
    expect(await focusedIn({ target: toggle })).toBe(true)
    const closed = await row.evaluate(element => {
      const header = element.querySelector('.project-row-heading')!.getBoundingClientRect()

      return {
        oneLine: Math.abs(element.getBoundingClientRect().height - header.height) <= 1,
        cards: element.querySelectorAll('[data-task]').length,
        text: (element as HTMLElement).innerText,
      }
    })
    expect(closed.oneLine).toBe(true)
    expect(closed.cards).toBe(0)
    expect(closed.text).not.toContain('Alpha question')
    expect(closed.text).not.toContain('Which option?')
    expect(await row.locator('[aria-label="1 waiting for you"]').isVisible()).toBe(true)

    await page.keyboard.press('Enter')
    await until({
      what: 'Enter to open the row',
      check: async () => await toggle.getAttribute('aria-expanded') === 'true',
    })
    expect(await focusedIn({ target: toggle })).toBe(true)
    await toggle.click()
    await until({
      what: 'a click to close the row',
      check: async () => await toggle.getAttribute('aria-expanded') === 'false',
    })
    await toggle.click()
    await until({
      what: 'a click to open the row',
      check: async () => await toggle.getAttribute('aria-expanded') === 'true',
    })
    await row.getByText(
      'Alpha question',
      { exact: true },
    ).waitFor()

    const firstCard = row.locator('[data-task]').first()

    const stopsBeforeCards = [
      'search',
      'filter',
      'pause',
      'new task',
    ].length

    for (let press = 0; press <= stopsBeforeCards; press++) {
      expect(await focusedIn({ target: firstCard })).toBe(false)
      await page.keyboard.press('Tab')
    }

    expect(await focusedIn({ target: firstCard })).toBe(true)

    const ideas = page.locator(`[data-titan-workspace="${titan.id}"] [data-column="ideas"] [data-column-heading]`)
    await ideas.focus()
    await page.keyboard.press('Space')
    await until({
      what: 'Space to close Ideas, which never moves',
      check: async () => await ideas.getAttribute('aria-expanded') === 'false',
    })
  },
)

test(
  'a card alone in its line is as wide as the cards of a full line, and opening a card moves none of them',
  async () => {
    const {
      titan,
      alpha,
    } = await titanWithRows()
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'third',
        '--title',
        'Third alpha task',
        '--project',
        alpha,
      ],
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport: {
        width: 1160,
        height: 900,
      },
      reducedMotion: true,
    })
    const workspace = page.locator(`[data-titan-workspace="${titan.id}"]`)
    const cardsOf = ({ column }: { column: string }) =>
      workspace.locator(`[data-column="${column}"] [data-family]`)
    await cardsOf({ column: alpha }).nth(2)
      .waitFor()
    const [
      alone,
      first,
      second,
      last,
    ] = await Promise.all([
      cardsOf({ column: 'ideas' }).first()
        .boundingBox(),
      cardsOf({ column: alpha }).first()
        .boundingBox(),
      cardsOf({ column: alpha }).nth(1)
        .boundingBox(),
      cardsOf({ column: alpha }).nth(2)
        .boundingBox(),
    ])

    if (!alone || !first || !second || !last) {
      throw new Error('A project card is hidden')
    }

    expect(second.y).toBe(first.y)
    expect(last.y).toBeGreaterThan(first.y)
    expect(alone.width).toBeCloseTo(first.width)
    expect(last.width).toBeCloseTo(first.width)

    await cardsOf({ column: alpha }).first()
      .locator('[data-card]')
      .focus()
    await page.keyboard.press('Enter')
    await page.locator('[data-floating-card]').waitFor()
    expect(await cardsOf({ column: alpha }).first()
      .boundingBox()).toEqual(first)
    expect(await cardsOf({ column: alpha }).nth(1)
      .boundingBox()).toEqual(second)
    expect(await cardsOf({ column: alpha }).nth(2)
      .boundingBox()).toEqual(last)
  },
)

test(
  'the buttons of a hovered card cover neither its first line nor the buttons of its row, and an open row without cards takes only its header',
  async () => {
    const {
      titan,
      alpha,
      beta,
    } = await titanWithRows()
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      reducedMotion: true,
    })
    const workspace = page.locator(`[data-titan-workspace="${titan.id}"]`)
    const row = workspace.locator(`[data-column="${alpha}"]`)
    const card = row.locator('[data-task]').first()
    await card.hover({
      position: {
        x: 40,
        y: 60,
      },
    })
    await until({
      what: 'the buttons between the row header and the first line of the card',
      check: async () => {
        const buttons = await page.locator('.card-menu:popover-open').boundingBox()
        const firstLine = await card.locator('.card-state').boundingBox()
        const newTask = await row.getByRole(
          'button',
          { name: /^New task in / },
        ).boundingBox()

        return !!buttons && buttons.y + buttons.height <= firstLine!.y
          && buttons.y >= newTask!.y + newTask!.height
      },
    })

    const empty = workspace.locator(`[data-column="${beta}"]`)
    expect(await empty.getAttribute('data-open')).toBe('true')
    const header = await empty.locator('.project-row-heading').boundingBox()
    expect((await empty.boundingBox())!.height).toBe(header!.height)
  },
)

test(
  'an Ideas card dragged onto a closed project row moves into that project, and a project card dragged there stays in its own row',
  async () => {
    const {
      titan,
      alpha,
      beta,
    } = await titanWithRows()
    await titan.owner({
      args: [
        'view',
        'set',
        '--json',
        JSON.stringify({ workspace: { foldedProjects: { [beta]: true } } }),
      ],
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      reducedMotion: true,
    })
    const workspace = page.locator(`[data-titan-workspace="${titan.id}"]`)
    const betaRow = workspace.locator(`[data-column="${beta}"]`)
    const betaHeader = betaRow.locator('.project-row-heading')
    const idea = workspace.locator('[data-column="ideas"] .card').filter({ hasText: 'Loose idea' })
    await idea.waitFor()
    expect(await betaRow.getAttribute('data-open')).toBe('false')

    const chore = workspace.locator(`[data-column="${alpha}"] .card`).filter({ hasText: 'Alpha chore' })
    await chore.waitFor()
    await dragOnto({
      page,
      source: chore,
      target: betaHeader,
      row: betaRow,
    })
    expect((await titan.task({ key: 'quiet' })).project).toBe(alpha)
    await expect(workspace.locator(`[data-column="${alpha}"]`).getByText(
      'Alpha chore',
      { exact: true },
    )
      .isVisible()).resolves.toBe(true)

    await dragOnto({
      page,
      source: idea,
      target: betaHeader,
      row: betaRow,
      lights: true,
    })
    await until({
      what: 'the idea to leave the Ideas row at once',
      check: async () => await workspace.locator('[data-column="ideas"]').getByText(
        'Loose idea',
        { exact: true },
      )
        .count() === 0,
    })
    await until({
      what: 'the idea to belong to the project',
      check: async () => (await titan.task({ key: 'idea' })).project === beta,
    })
    await betaRow.locator('[data-column-heading]').click()
    await betaRow.getByText(
      'Loose idea',
      { exact: true },
    ).waitFor()
  },
)

test(
  'dragging a project row by its header reorders the rows and the order survives a reload; Ideas stays first and the keyboard reorders from the header without losing focus or toggling the row',
  async () => {
    const {
      titan,
      alpha,
      beta,
    } = await titanWithRows()
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      reducedMotion: true,
    })
    const workspace = page.locator(`[data-titan-workspace="${titan.id}"]`)
    await until({
      what: 'the rows in their first order',
      check: async () => JSON.stringify(await rowOrder({
        page,
        titan,
      })) === JSON.stringify([
        'ideas',
        alpha,
        beta,
      ]),
    })
    const moved = JSON.stringify([
      'ideas',
      beta,
      alpha,
    ])
    const shownOrder = async () => JSON.stringify(await rowOrder({
      page,
      titan,
    }))
    await dragOnto({
      page,
      source: workspace.locator(`[data-column="${beta}"] [data-column-heading]`),
      target: workspace.locator(`[data-column="${alpha}"] [data-column-heading]`),
      settled: async () => await shownOrder() === moved,
    })
    expect(await shownOrder()).toBe(moved)
    await until({
      what: 'the row order to be saved',
      check: async () => {
        const { view } = await titan.owner({
          args: [
            'view',
            'show',
          ],
        })
        const order: string[] = view.workspace.projectOrder

        return order.indexOf(beta) >= 0 && order.indexOf(beta) < order.indexOf(alpha)
      },
    })
    await page.reload()
    await until({
      what: 'the saved row order after a reload',
      check: async () => await shownOrder() === moved,
    })

    const header = workspace.locator(`[data-column="${beta}"] [data-column-heading]`)
    const back = JSON.stringify([
      'ideas',
      alpha,
      beta,
    ])
    const openBefore = await header.getAttribute('aria-expanded')
    await header.focus()
    await page.keyboard.press('Space')
    await page.locator('[data-drag-preview]').waitFor()
    // dnd-kit starts listening for arrow keys just after it shows the preview.
    await nextFrames({
      page,
      count: SETTLING_FRAMES,
    })
    await page.keyboard.press('ArrowDown')
    await until({
      what: 'the arrow key to move the lifted row down',
      check: async () => await shownOrder() === back,
    })
    await page.keyboard.press('Space')
    await page.locator('[data-drag-preview]').waitFor({ state: 'detached' })
    expect(await shownOrder()).toBe(back)
    await until({
      what: 'focus to stay on the moved row’s header',
      check: () => focusedIn({ target: header }),
    })
    expect(await header.getAttribute('aria-expanded')).toBe(openBefore)
  },
)

const PHONE = {
  width: 390,
  height: 844,
}
const SWIPE_MOVES = 6
const SWIPE_STEP_PX = -50

const touch = ({
  cdp,
  type,
  at,
}: {
  cdp: CDPSession
  type: 'touchStart' | 'touchMove' | 'touchEnd'
  at?: {
    x: number
    y: number
  }
}) => cdp.send(
  'Input.dispatchTouchEvent',
  {
    type,
    touchPoints: at ? [at] : [],
  },
)

const centerOf = async ({ target }: { target: Locator }) => {
  const box = await target.boundingBox()

  if (!box) {
    throw new Error('The row header is hidden')
  }

  return {
    x: box.x + Math.min(
      40,
      box.width / 2,
    ),
    y: box.y + box.height / 2,
  }
}

test(
  'on a touch screen a long press on a project row header drags the row and saves the order, while a quick swipe over a header scrolls the rows and a tap opens and closes the row',
  async () => {
    const {
      titan,
      alpha,
      beta,
    } = await titanWithRows()

    for (let index = 0; index < 6; index++) {
      await titan.owner({
        args: [
          'task',
          'create',
          '--no-start',
          '--key',
          `beta-${index}`,
          '--title',
          `Beta chore ${index}`,
          '--project',
          beta,
        ],
      })
    }

    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport: PHONE,
      touch: true,
      reducedMotion: true,
    })
    const workspace = page.locator(`[data-titan-workspace="${titan.id}"]`)
    const rows = workspace.locator('.project-rows')
    const alphaHeading = workspace.locator(`[data-column="${alpha}"] [data-column-heading]`)
    const betaHeading = workspace.locator(`[data-column="${beta}"] [data-column-heading]`)
    const shownOrder = async () => JSON.stringify(await rowOrder({
      page,
      titan,
    }))
    const first = JSON.stringify([
      'ideas',
      alpha,
      beta,
    ])
    await until({
      what: 'the rows with every beta card',
      check: async () => await shownOrder() === first
        && await workspace.locator(`[data-column="${beta}"] .card`).count() === 6,
    })
    await alphaHeading.scrollIntoViewIfNeeded()

    const cdp = await page.context().newCDPSession(page)
    const scrolledFrom = await rows.evaluate(element => element.scrollTop)
    const swipeStart = await centerOf({ target: alphaHeading })
    await touch({
      cdp,
      type: 'touchStart',
      at: swipeStart,
    })

    for (let move = 1; move <= SWIPE_MOVES; move++) {
      await nextFrames({
        page,
        count: 1,
      })
      await touch({
        cdp,
        type: 'touchMove',
        at: {
          x: swipeStart.x,
          y: swipeStart.y + move * SWIPE_STEP_PX,
        },
      })
    }

    await touch({
      cdp,
      type: 'touchEnd',
    })
    await until({
      what: 'the swipe to scroll the rows',
      check: async () => await rows.evaluate(element => element.scrollTop) > scrolledFrom,
    })
    expect(await page.locator('[data-drag-preview]').count()).toBe(0)
    expect(await shownOrder()).toBe(first)

    await alphaHeading.scrollIntoViewIfNeeded()
    const openBefore = await alphaHeading.getAttribute('aria-expanded')
    await page.touchscreen.tap(
      swipeStart.x,
      (await centerOf({ target: alphaHeading })).y,
    )
    await until({
      what: 'a tap to open or close the row',
      check: async () => await alphaHeading.getAttribute('aria-expanded') !== openBefore,
    })
    await page.touchscreen.tap(
      swipeStart.x,
      (await centerOf({ target: alphaHeading })).y,
    )
    await until({
      what: 'a second tap to put the row back',
      check: async () => await alphaHeading.getAttribute('aria-expanded') === openBefore,
    })

    await betaHeading.scrollIntoViewIfNeeded()
    const moved = JSON.stringify([
      'ideas',
      beta,
      alpha,
    ])
    const pressAt = await centerOf({ target: betaHeading })
    await touch({
      cdp,
      type: 'touchStart',
      at: pressAt,
    })
    await page.locator('[data-drag-preview]').waitFor()
    const target = await centerOf({ target: alphaHeading })

    for (let move = 1; move <= SETTLING_FRAMES; move++) {
      await nextFrames({
        page,
        count: 1,
      })
      await touch({
        cdp,
        type: 'touchMove',
        at: {
          x: pressAt.x,
          y: pressAt.y + (target.y - pressAt.y) * move / SETTLING_FRAMES,
        },
      })
    }

    await until({
      what: 'the long-pressed row to move above alpha',
      check: async () => await shownOrder() === moved,
    })
    await touch({
      cdp,
      type: 'touchEnd',
    })
    await page.locator('[data-drag-preview]').waitFor({ state: 'detached' })
    await until({
      what: 'the touch-dragged row order to be saved',
      check: async () => {
        const { view } = await titan.owner({
          args: [
            'view',
            'show',
          ],
        })
        const order: string[] = view.workspace.projectOrder

        return order.indexOf(beta) >= 0 && order.indexOf(beta) < order.indexOf(alpha)
      },
    })
  },
)
