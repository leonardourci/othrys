// Runs for: apps/web/src/tasks, apps/web/src/shared/ui, apps/server/tasks
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { othrysHome } from '#store/paths.ts'
import { beforeAll, expect, onTestFinished, test } from 'vitest'
import type { Page } from 'playwright-core'
import { loadTitan } from '#store/store.ts'
import { hideDone } from '#tasks/retention.ts'
import { startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'
import { openTitan } from '../setup/browser/page.ts'
import { workerLine } from '../setup/worker-log.ts'
import { editSettings, savedSettings } from '../setup/settings-file.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

const COMPUTER = {
  width: 1440,
  height: 900,
}
const PHONE = {
  width: 390,
  height: 844,
}
const LONG_TITLE = 'Keep a finished task ready for a follow-up, even after its project copy has been released, its previous agent session has ended, and the next agent needs the details from the record to go on without asking the owner again'

const create = ({
  titan,
  key,
  title = key,
  extra = [],
}: {
  titan: Titan
  key: string
  title?: string
  extra?: string[]
}) => titan.owner({
  args: [
    'task',
    'create',
    '--no-start',
    '--key',
    key,
    '--title',
    title,
    ...extra,
  ],
})

const finish = ({
  titan,
  key,
}: {
  titan: Titan
  key: string
}) => titan.owner({
  args: [
    'outcome',
    key,
    'done',
  ],
})

const projectList = ({
  page,
  titan,
  project = 'ideas',
}: {
  page: Page
  titan: Titan
  project?: string
}) => {
  const row = page.locator(`[data-titan-workspace="${titan.id}"] [data-column="${project}"]`)

  return {
    row,
    titles: async () => (await row.locator('.card-open').allTextContents()).join(', '),
    search: row.getByRole(
      'textbox',
      { name: /^Search/ },
    ),
    filter: row.getByRole(
      'button',
      { name: /^Filter/ },
    ),
    choose: ({ state }: { state: string }) => page.getByRole(
      'option',
      {
        name: state,
        exact: true,
      },
    ).click(),
  }
}

const shows = ({
  list,
  titles,
}: {
  list: ReturnType<typeof projectList>
  titles: string
}) => until({
  what: `the list to show: ${titles}`,
  check: async () => await list.titles() === titles,
})

test(
  'closed cards match their row’s longest title, phones fit each title, four tall rows fit and lists scroll independently',
  async () => {
    const titan = await othrys.titan()

    for (const name of [
      'garden',
      'kitchen',
    ]) {
      const folder = titan.folder({ name })
      await titan.owner({
        args: [
          'project',
          'add',
          folder,
        ],
      })

      for (let index = 0; index < 16; index++) {
        await create({
          titan,
          key: `${name}-${index}`,
          title: index <= 2 || index >= 13 ? `Job ${index}` : LONG_TITLE,
          extra: [
            '--project',
            folder,
            '--brief',
            'A description only the open card shows',
          ],
        })
      }
    }

    await titan.owner({
      args: [
        'push',
        '--key',
        'garden-6',
        '--file',
        '-',
      ],
      input: JSON.stringify({ tags: ['weekend'] }),
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport: COMPUTER,
      reducedMotion: true,
    })
    const garden = projectList({
      page,
      titan,
      project: 'garden',
    }).row
    const kitchen = projectList({
      page,
      titan,
      project: 'kitchen',
    }).row

    const measure = () => garden.evaluate(row => {
      const list = row.querySelector('.project-list')!
      const box = list.getBoundingClientRect()
      const cards = [...row.querySelectorAll('.card')].map(card => card.getBoundingClientRect())
      const title = row.querySelector('.card-open')!

      return {
        heights: cards.map(card => Math.round(card.height)),
        tops: cards.map(card => Math.round(card.top)),
        whole: cards.filter(card => card.top >= box.top - 1 && card.bottom <= box.bottom + 1)
          .length,
        titleLines: Math.round(title.clientHeight / Number.parseFloat(getComputedStyle(title)
          .lineHeight)),
        titleIsCut: title.scrollHeight > title.clientHeight,
        scrolls: list.scrollHeight > list.clientHeight,
      }
    })

    await garden.locator('.card').nth(15)
      .waitFor()
    await page.evaluate(() => document.fonts.ready.then(() => undefined))
    const desktop = await measure()
    expect(desktop.titleLines).toBe(1)
    expect(desktop.titleIsCut).toBe(false)
    expect(desktop.scrolls).toBe(true)
    expect(desktop.whole).toBeGreaterThanOrEqual(8)
    expect(desktop.whole).toBeLessThan(16)
    expect(desktop.heights[0]).toBe(desktop.heights[1])
    expect(desktop.heights[0]).toBeLessThan(desktop.heights[2]!)

    for (let index = 1; index < desktop.heights.length; index++) {
      if (desktop.tops[index] === desktop.tops[index - 1]) {
        expect(desktop.heights[index]).toBe(desktop.heights[index - 1])
      }
    }

    expect(await garden.getByText('A description only the open card shows').count()).toBe(0)
    expect(await garden.getByText('weekend').count()).toBe(0)

    await page.setViewportSize(PHONE)
    await until({
      what: 'phone cards to fit their own titles',
      check: async () => {
        const phone = await measure()

        return phone.heights[0]! < phone.heights[3]!
          && phone.tops[0] !== phone.tops[1]
      },
    })

    await page.setViewportSize(COMPUTER)
    const scrolled = ({ row }: { row: typeof garden }) => row.locator('.project-list').evaluate(list => list.scrollTop)
    await garden.locator('.card').first()
      .hover()
    await page.mouse.wheel(
      0,
      120,
    )
    await until({
      what: 'the first list to scroll',
      check: async () => await scrolled({ row: garden }) > 0,
    })
    const placeBeforeReload = await scrolled({ row: garden })
    expect(await scrolled({ row: kitchen })).toBe(0)
    expect(await page.locator(`[data-titan-workspace="${titan.id}"] .project-rows`).evaluate(rows => rows.scrollTop)).toBe(0)
    await page.reload()
    await until({
      what: 'the list to be where it was after a reload',
      check: async () => await scrolled({ row: garden }) === placeBeforeReload,
    })
  },
)

test(
  'open projects share the free height of the column, a short one leaves its part to the others, and with many open each still shows four cards',
  async () => {
    const titan = await othrys.titan()
    const cardsIn = {
      attic: 24,
      barn: 24,
      cellar: 1,
      den: 24,
    }

    for (const [
      name,
      count,
    ] of Object.entries(cardsIn)) {
      const folder = titan.folder({ name })
      await titan.owner({
        args: [
          'project',
          'add',
          folder,
        ],
      })

      for (let index = 0; index < count; index++) {
        await create({
          titan,
          key: `${name}-${index}`,
          title: LONG_TITLE,
          extra: [
            '--project',
            folder,
          ],
        })
      }
    }

    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport: {
        width: 1440,
        height: 1800,
      },
      reducedMotion: true,
    })
    const column = page.locator(`[data-titan-workspace="${titan.id}"] .project-rows`)
    const rowOf = ({ project }: { project: string }) => projectList({
      page,
      titan,
      project,
    }).row
    const toggle = ({ project }: { project: string }) => rowOf({ project }).locator('[data-column-heading]')
      .click()
    const measure = () => column.evaluate(rows => {
      const bottom = ({ element }: { element: Element }) => element.getBoundingClientRect().bottom
      const lists = [...rows.querySelectorAll('.project-list:has(.card)')]
        .filter(list => list.clientHeight > 0)

      return {
        heights: lists.map(list => list.clientHeight),
        whole: lists.map(list => {
          const box = list.getBoundingClientRect()

          return [...list.querySelectorAll('.card')].map(card => card.getBoundingClientRect())
            .filter(card => card.top >= box.top - 1 && card.bottom <= box.bottom + 1).length
        }),
        scrolls: rows.scrollHeight > rows.clientHeight,
        empty: bottom({ element: rows }) - bottom({ element: rows.lastElementChild! }),
      }
    })
    type Sizes = Awaited<ReturnType<typeof measure>>
    const columnShows = ({
      what,
      check,
    }: {
      what: string
      check({ sizes }: { sizes: Sizes }): boolean
    }) => until({
      what,
      check: async () => check({ sizes: await measure() }),
    }).catch(async error => {
      throw new Error(
        `${what}: ${JSON.stringify(await measure())}`,
        { cause: error },
      )
    })
    const isFull = ({ sizes }: { sizes: Sizes }) => !sizes.scrolls && sizes.empty < 16

    await rowOf({ project: 'den' }).locator('.card')
      .first()
      .waitFor()
    await columnShows({
      what: 'four open projects to scroll the column and show four cards or all they have',
      check: ({ sizes }) => sizes.scrolls && sizes.whole.length === 4
        && sizes.whole.every(whole => whole === 1 || whole >= 4 && whole < 24),
    })

    await toggle({ project: 'den' })
    await toggle({ project: 'cellar' })
    await columnShows({
      what: 'two open projects to divide the column evenly',
      check: ({ sizes }) => isFull({ sizes }) && sizes.heights.length === 2
        && sizes.heights[0] === sizes.heights[1],
    })
    const [half = 0] = (await measure()).heights

    await toggle({ project: 'barn' })
    await columnShows({
      what: 'the only open project to fill the column',
      check: ({ sizes }) => isFull({ sizes }) && sizes.heights.length === 1
        && sizes.heights[0]! > half * 1.8,
    })

    await toggle({ project: 'cellar' })
    await columnShows({
      what: 'one card to take its own height and leave the rest to the other project',
      check: ({ sizes }) => isFull({ sizes }) && sizes.whole[1] === 1
        && sizes.heights[0]! > half * 1.4,
    })

    const attic = projectList({
      page,
      titan,
      project: 'attic',
    })
    await attic.filter.click()
    await attic.choose({ state: 'Not started' })
    await page.keyboard.press('Escape')
    await attic.row.getByRole(
      'button',
      { name: 'Clear filters' },
    ).waitFor()
    await columnShows({
      what: 'the list to make room for the chosen filter',
      check: isFull,
    })

    await titan.owner({
      args: [
        'view',
        'set',
        '--json',
        JSON.stringify({ rowsWidth: 400 }),
      ],
    })
    await toggle({ project: 'barn' })
    await toggle({ project: 'den' })
    await columnShows({
      what: 'four cards under each other in a narrow column',
      check: ({ sizes }) => sizes.scrolls && sizes.whole.join() === '4,4,1,4',
    })
  },
)

test(
  'the search and the filter of a project narrow its list, stay through a reload and keep an open card until it closes',
  async () => {
    const titan = await othrys.titan()

    for (const [
      key,
      title,
    ] of [
        [
          'cafe',
          'Paint the Café door',
        ],
        [
          'beds',
          'Plant the spring beds',
        ],
        [
          'seeds',
          'Order the seeds',
        ],
        [
          'color',
          'Choose a color',
        ],
      ] as const) {
      await create({
        titan,
        key,
        title,
      })
    }

    await create({
      titan,
      key: 'dig',
      title: 'Dig a trench',
      extra: [
        '--parent',
        'beds',
      ],
    })
    await workerLine({
      titan,
      key: 'color',
      line: 'needs-you: Which color?',
    })
    await workerLine({
      titan,
      key: 'seeds',
      line: 'blocked: The shop is closed',
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      reducedMotion: true,
    })
    const list = projectList({
      page,
      titan,
    })
    await shows({
      list,
      titles: 'Choose a color, Order the seeds, Plant the spring beds, Paint the Café door',
    })

    await list.search.fill('DOOR cafe')
    await shows({
      list,
      titles: 'Paint the Café door',
    })
    await list.search.fill('trench')
    await shows({
      list,
      titles: 'Plant the spring beds, Dig a trench',
    })
    await list.search.fill('nothing like it')
    await list.row.getByText('No matching tasks.').waitFor()
    await list.search.press('Escape')
    await until({
      what: 'Escape to empty the search',
      check: async () => (await list.row.locator('[data-family]').count()) === 4,
    })

    const clear = list.row.getByRole(
      'button',
      { name: 'Clear filters' },
    )
    expect(await clear.count()).toBe(0)
    await list.filter.click()
    await list.choose({ state: 'Blocked' })
    await list.choose({ state: 'Needs you' })
    await list.filter.click()
    await shows({
      list,
      titles: 'Choose a color, Order the seeds',
    })
    await page.reload()
    await shows({
      list,
      titles: 'Choose a color, Order the seeds',
    })

    await list.row.getByRole(
      'button',
      { name: 'Remove the filter Blocked' },
    ).click()
    await shows({
      list,
      titles: 'Choose a color',
    })
    await list.row.locator('.card-open').click()
    const opened = page.getByRole(
      'dialog',
      { name: 'Choose a color' },
    )
    await opened.waitFor()
    await workerLine({
      titan,
      key: 'color',
      line: 'done: Took blue',
    })
    await list.row.getByText('Finished').waitFor()
    expect(await opened.isVisible()).toBe(true)
    await opened.getByRole(
      'button',
      {
        name: 'Close',
        exact: true,
      },
    ).click()
    await list.row.getByText('No matching tasks.').waitFor()

    await clear.click()
    await until({
      what: 'every task after Clear',
      check: async () => (await list.row.locator('[data-family]').count()) === 4,
    })
    expect(await clear.count()).toBe(0)
  },
)

test(
  'All done cards brings back the cards that left the board, which open and return for good with a pin',
  async () => {
    const titan = await othrys.titan()

    for (let index = 0; index < 45; index++) {
      const key = `old-${index}`
      await create({
        titan,
        key,
        title: `Old job ${index}`,
      })
      await finish({
        titan,
        key,
      })
    }

    await hideDone({
      titanId: titan.id,
      at: '2099-01-01T00:00:00.000Z',
    })
    await create({
      titan,
      key: 'live',
      title: 'Live job',
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      reducedMotion: true,
    })
    const list = projectList({
      page,
      titan,
    })
    await shows({
      list,
      titles: 'Live job',
    })

    await list.filter.click()
    await list.choose({ state: 'All done cards' })
    await page.keyboard.press('Escape')
    await list.row.getByText(
      'Old job 44',
      { exact: true },
    ).waitFor()
    expect(await list.row.getByText('Live job').count()).toBe(0)
    await until({
      what: 'scrolling to bring every old card',
      check: async () => {
        await list.row.locator('.project-list').evaluate(element => {
          element.scrollTop = element.scrollHeight
        })

        return await list.row.locator('.card').count() === 45
      },
    })

    await list.search.fill('job 42 old')
    await shows({
      list,
      titles: 'Old job 42',
    })
    const card = list.row.locator('.card')
    await card.locator('.card-open').click()
    const opened = page.getByRole(
      'dialog',
      { name: 'Old job 42' },
    )
    await opened.waitFor()
    await opened.getByRole(
      'button',
      {
        name: 'Close',
        exact: true,
      },
    ).click()
    await opened.waitFor({ state: 'detached' })

    await card.hover()
    expect(await page.getByRole(
      'button',
      {
        name: 'Hide',
        exact: true,
      },
    ).count()).toBe(0)
    await page.getByRole(
      'button',
      {
        name: 'Pin',
        exact: true,
      },
    ).click()
    await until({
      what: 'the pin to be saved',
      check: async () => {
        const { id } = await titan.task({ key: 'old-42' })
        const saved = loadTitan({ titanId: titan.id }).state.cards[id]!

        return saved.pinned === true && !saved.hidden
      },
    })
    await list.search.fill('')
    await list.row.getByRole(
      'button',
      { name: 'Clear filters' },
    ).click()
    await shows({
      list,
      titles: 'Old job 42, Live job',
    })
  },
)

test(
  'a pin from the buttons of a card holds it on top, with a mouse and on a phone',
  async () => {
    const titan = await othrys.titan()

    for (const key of [
      'Third',
      'Second',
      'First',
    ]) {
      await create({
        titan,
        key,
      })
    }

    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      reducedMotion: true,
    })
    const list = projectList({
      page,
      titan,
    })
    const cardOf = ({ title }: { title: string }) => list.row.locator(
      '.card',
      { hasText: title },
    )
    await shows({
      list,
      titles: 'First, Second, Third',
    })
    await cardOf({ title: 'Third' }).hover()
    await page.getByRole(
      'button',
      {
        name: 'Pin',
        exact: true,
      },
    ).click()
    await shows({
      list,
      titles: 'Third, First, Second',
    })
    await cardOf({ title: 'Third' }).getByLabel('Not started · pinned')
      .waitFor()
    await workerLine({
      titan,
      key: 'Second',
      line: 'needs-you: Which one?',
    })
    await shows({
      list,
      titles: 'Third, Second, First',
    })

    const phone = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport: PHONE,
      touch: true,
      reducedMotion: true,
    })
    const phoneList = projectList({
      page: phone,
      titan,
    })
    await shows({
      list: phoneList,
      titles: 'Third, Second, First',
    })
    await phone.locator('.workspace-axis').evaluate(axis => {
      axis.scrollLeft = axis.clientWidth
    })
    await phoneList.row.locator(
      '.card',
      { hasText: 'Third' },
    ).getByRole(
      'button',
      { name: 'Card actions' },
    )
      .tap()
    await phone.getByRole(
      'button',
      {
        name: 'Unpin',
        exact: true,
      },
    ).tap()
    await shows({
      list: phoneList,
      titles: 'Second, First, Third',
    })
  },
)

test(
  'a card dragged in a scrolled list lands where it is dropped after auto-scroll, and cards scrolled out of sight take no part',
  async () => {
    const titan = await othrys.titan()

    for (let index = 9; index >= 0; index--) {
      await create({
        titan,
        key: `Job ${index}`,
      })
    }

    await titan.owner({
      args: [
        'view',
        'set',
        '--json',
        JSON.stringify({ rowsWidth: 400 }),
      ],
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport: COMPUTER,
      reducedMotion: true,
    })
    const list = projectList({
      page,
      titan,
    })
    const edge = list.row.getByRole(
      'separator',
      { name: 'Resize project card list' },
    )
    await edge.focus()
    await page.keyboard.press('Home')

    for (let step = 0; step < 6; step++) {
      await page.keyboard.press('Shift+ArrowDown')
    }

    const jobs = [
      0,
      1,
      2,
      3,
      4,
      5,
      6,
      7,
      8,
      9,
    ].map(index => `Job ${index}`)
    await shows({
      list,
      titles: jobs.join(', '),
    })

    const place = async ({ title }: { title: string }) => {
      const box = await page.locator(`[data-titan-workspace="${titan.id}"]`).getByLabel('Projects')
        .locator(
          '.card',
          { hasText: title },
        )
        .boundingBox()

      return {
        x: box!.x + 40,
        y: box!.y + box!.height / 2,
        height: box!.height,
      }
    }

    await list.row.locator('.project-list').evaluate(element => {
      const target = element.querySelectorAll('.card')[2]!
      element.scrollTop += target.getBoundingClientRect().top - element.getBoundingClientRect().top
    })
    await until({
      what: 'both drag cards to be fully inside the resized list',
      check: () => list.row.locator('.project-list').evaluate(element => {
        const view = element.getBoundingClientRect()

        return [...element.querySelectorAll('.card')].slice(
          3,
          5,
        ).every(card => {
          const box = card.getBoundingClientRect()

          return box.top >= view.top && box.bottom <= view.bottom
        })
      }),
    })
    const from = await place({ title: 'Job 4' })
    const to = await place({ title: 'Job 3' })
    const below = await list.row.locator('.project-list').evaluate(element => {
      const box = element.getBoundingClientRect()

      return {
        x: box.left + 40,
        y: box.bottom + 4,
      }
    })
    await page.mouse.move(
      from.x,
      from.y,
    )
    await page.mouse.down()
    await page.mouse.move(
      from.x + 12,
      from.y,
    )
    await page.locator('[data-drag-preview]').waitFor()
    const dropped = 'Job 0, Job 1, Job 2, Job 4, Job 3, Job 5, Job 6, Job 7, Job 8, Job 9'
    await page.mouse.move(
      to.x,
      to.y - to.height / 4,
      { steps: 6 },
    )
    await shows({
      list,
      titles: dropped,
    })
    await page.mouse.move(
      below.x,
      below.y,
      { steps: 6 },
    )
    await shows({
      list,
      titles: jobs.join(', '),
    })
    await until({
      what: 'the list to auto-scroll to its end while the pointer is below it',
      check: () => list.row.locator('.project-list').evaluate(element =>
        element.scrollTop + element.clientHeight >= element.scrollHeight - 1),
    })
    const returned = await place({ title: 'Job 8' })
    const afterScroll = 'Job 0, Job 1, Job 2, Job 3, Job 5, Job 6, Job 7, Job 4, Job 8, Job 9'
    await page.mouse.move(
      returned.x,
      returned.y - returned.height / 4,
      { steps: 6 },
    )
    await shows({
      list,
      titles: afterScroll,
    })
    await page.mouse.up()
    await until({
      what: 'the drop to be saved',
      check: () => {
        const { state } = loadTitan({ titanId: titan.id })
        const rank = ({ key }: { key: string }) => state.cards[state.keys[key]!]!.rank!

        return rank({ key: 'Job 4' }) < rank({ key: 'Job 8' })
          && rank({ key: 'Job 7' }) < rank({ key: 'Job 4' })
      },
    })
    await page.reload()
    await shows({
      list,
      titles: afterScroll,
    })
  },
)

test(
  'a done sub-task that left the board shows once inside its parent, an old card stays open past what the list has loaded, and a drag works beside it',
  async () => {
    const titan = await othrys.titan()

    for (let index = 0; index < 43; index++) {
      await create({
        titan,
        key: `old-${index}`,
        title: `Old job ${index}`,
      })
      await finish({
        titan,
        key: `old-${index}`,
      })
    }

    await create({
      titan,
      key: 'beds',
      title: 'Plant the beds',
    })
    await create({
      titan,
      key: 'dig',
      title: 'Dig a trench',
      extra: [
        '--parent',
        'beds',
      ],
    })
    await finish({
      titan,
      key: 'dig',
    })
    await hideDone({
      titanId: titan.id,
      at: '2099-01-01T00:00:00.000Z',
    })
    await create({
      titan,
      key: 'water',
      title: 'Water the beds',
    })
    await titan.owner({
      args: [
        'view',
        'set',
        '--json',
        JSON.stringify({ rowsWidth: 900 }),
      ],
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      reducedMotion: true,
    })
    const list = projectList({
      page,
      titan,
    })
    const floating = page.locator('[data-floating-card]')
    await list.filter.click()
    await list.choose({ state: 'All done cards' })
    await page.keyboard.press('Escape')

    await list.search.fill('trench')
    await shows({
      list,
      titles: 'Plant the beds, Dig a trench',
    })
    await list.row.getByRole(
      'button',
      {
        name: 'Dig a trench',
        exact: true,
      },
    ).click()
    await page.getByRole(
      'dialog',
      { name: 'Dig a trench' },
    ).waitFor()
    expect(await floating.count()).toBe(1)
    await page.keyboard.press('Escape')
    await floating.waitFor({ state: 'detached' })

    await list.search.fill('old job 0')
    await list.row.getByRole(
      'button',
      {
        name: 'Old job 0',
        exact: true,
      },
    ).click()
    const oldest = page.getByRole(
      'dialog',
      {
        name: 'Old job 0',
        exact: true,
      },
    )
    await oldest.waitFor()
    await list.search.focus()
    await page.keyboard.press('Escape')
    await list.row.getByRole(
      'button',
      {
        name: 'Old job 42',
        exact: true,
      },
    ).waitFor()
    expect(await oldest.isVisible()).toBe(true)

    await list.row.getByRole(
      'button',
      { name: 'Clear filters' },
    ).click()
    await list.row.getByRole(
      'button',
      {
        name: 'Water the beds',
        exact: true,
      },
    ).waitFor()
    const from = (await list.row.locator(
      '.card',
      { hasText: 'Water the beds' },
    ).boundingBox())!
    const to = (await list.row.locator(
      '.card',
      { hasText: 'Plant the beds' },
    ).boundingBox())!
    await page.mouse.move(
      from.x + 40,
      from.y + from.height / 2,
    )
    await page.mouse.down()
    await page.mouse.move(
      from.x + 52,
      from.y + from.height / 2,
    )
    await page.locator('[data-drag-preview]').waitFor()
    await page.mouse.move(
      to.x + 40,
      to.y + to.height / 2,
      { steps: 6 },
    )
    await until({
      what: 'the card to stand behind the other one',
      check: async () => (await list.titles()).startsWith('Plant the beds, Water the beds'),
    })
    await page.mouse.up()
    await until({
      what: 'the drop to be saved beside an open old card',
      check: () => {
        const { state } = loadTitan({ titanId: titan.id })
        const card = ({ key }: { key: string }) => state.cards[state.keys[key]!]!

        return card({ key: 'beds' }).arranged === true
          && card({ key: 'beds' }).rank! < card({ key: 'water' }).rank!
      },
    })
    expect(await oldest.isVisible()).toBe(true)
  },
)

test(
  'the search keeps its field while a card floats beside it, and a new task shows although the list was filtered or scrolled',
  async () => {
    const titan = await othrys.titan()

    for (let index = 7; index >= 0; index--) {
      await create({
        titan,
        key: `job-${index}`,
        title: `Job ${index}`,
      })
    }

    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      reducedMotion: true,
    })
    const list = projectList({
      page,
      titan,
    })
    await list.search.fill('job 5')
    await shows({
      list,
      titles: 'Job 5',
    })
    await list.row.locator('.card-open').click()
    await page.getByRole(
      'dialog',
      { name: 'Job 5' },
    ).waitFor()
    await list.search.click()
    await page.keyboard.press('Escape')
    await until({
      what: 'the whole list after Escape',
      check: async () => await list.row.locator('.card').count() === 8,
    })
    await page.keyboard.type('job 6')
    await until({
      what: 'typing to go on in the search',
      check: async () => (await list.titles()).includes('Job 6') && await list.row.locator('.card').count() === 2,
    })

    const addTask = async ({ title }: { title: string }) => {
      await list.row.getByRole(
        'button',
        { name: 'New task in Ideas' },
      ).click()
      await list.row.getByRole(
        'textbox',
        {
          name: 'Task title',
          exact: true,
        },
      ).fill(title)
      await list.row.getByRole(
        'button',
        {
          name: 'Save task',
          exact: true,
        },
      ).click()
      const added = list.row.locator(
        '.card',
        { hasText: title },
      )
      await added.waitFor()
      await until({
        what: 'the new card to be inside the list',
        check: () => added.evaluate(card => {
          const box = card.getBoundingClientRect()
          const view = card.closest('.project-list')!.getBoundingClientRect()

          return box.top >= view.top - 1 && box.bottom <= view.bottom + 1
        }),
      })
    }

    await addTask({ title: 'Saved while filtered' })
    await list.row.locator('.project-list').evaluate(element => {
      element.scrollTop = element.scrollHeight
    })
    await addTask({ title: 'Saved while scrolled' })
  },
)

test(
  'project card lists resize independently, remember this device, reset to automatic and leave phones unchanged',
  async () => {
    const titan = await othrys.titan()
    const folder = titan.folder({ name: 'workshop' })
    await titan.owner({
      args: [
        'project',
        'add',
        folder,
      ],
    })

    for (let index = 0; index < 32; index++) {
      await create({
        titan,
        key: `sample-${index}`,
        title: index % 4 === 0 ? LONG_TITLE : `Synthetic card ${index}`,
        extra: index < 16 ? [] : [
          '--project',
          folder,
        ],
      })
      await titan.owner({
        args: [
          'push',
          '--key',
          `sample-${index}`,
          '--file',
          '-',
        ],
        input: JSON.stringify({ tags: ['Synthetic'] }),
      })
    }

    const pictures = join(
      othrysHome(),
      'screenshots',
    )
    mkdirSync(
      pictures,
      { recursive: true },
    )
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport: {
        width: 1440,
        height: 1800,
      },
      reducedMotion: true,
      recordVideo: { dir: pictures },
    })
    const ideas = projectList({
      page,
      titan,
    }).row
    const list = ideas.locator('.project-list')
    const edge = ideas.getByRole(
      'separator',
      { name: 'Resize project card list' },
    )
    const height = () => list.evaluate(element => element.clientHeight)
    await ideas.locator('.card').nth(15)
      .waitFor()

    const showPhoneBoard = async () => {
      await ideas.evaluate(row => row.closest('.titan-main')!.scrollIntoView({
        inline: 'start',
        block: 'nearest',
        behavior: 'instant',
      }))
      await until({
        what: 'the phone board pane to fill the viewport',
        check: () => ideas.evaluate(row => {
          const box = row.closest('.titan-main')!.getBoundingClientRect()
          return Math.abs(box.left) <= 1 && Math.abs(box.right - innerWidth) <= 1
        }),
      })
      await page.evaluate(() => new Promise<void>(resolve => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      }))
    }

    const capture = async ({ stage }: { stage: string }) => {
      for (const theme of [
        'light',
        'dark',
      ]) {
        await titan.owner({
          args: [
            'view',
            'set',
            '--json',
            JSON.stringify({ theme }),
          ],
        })
        await until({
          what: 'the selected theme',
          check: async () => await page.locator('html').getAttribute('data-theme') === theme,
        })

        for (const width of [
          1440,
          900,
          390,
        ]) {
          await page.setViewportSize({
            width,
            height: 1000,
          })
          if (width === 390) {
            await showPhoneBoard()
          }

          await page.screenshot({
            path: join(
              pictures,
              `project-list-${stage}-${theme}-${width}.png`,
            ),
          })
        }
      }

      await page.setViewportSize({
        width: 1440,
        height: 1800,
      })
    }

    await capture({ stage: 'automatic' })
    await until({
      what: 'desktop height sharing to fill the column after capture',
      check: () => ideas.locator('.project-list').evaluate(list => {
        const rows = list.closest('.project-rows')!

        const empty = rows.getBoundingClientRect().bottom
          - rows.lastElementChild!.getBoundingClientRect().bottom

        return rows.scrollHeight <= rows.clientHeight && empty < 16
      }),
    }).catch(async error => {
      const geometry = await list.evaluate(element => {
        const rows = element.closest('.project-rows')!

        return {
          client: rows.clientHeight,
          scroll: rows.scrollHeight,
          share: getComputedStyle(rows).getPropertyValue('--project-list-share'),
          lists: [...rows.querySelectorAll('.project-list')].map(list => ({
            height: list.clientHeight,
            content: list.scrollHeight,
            maximum: getComputedStyle(list).maxHeight,
          })),
          empty: rows.getBoundingClientRect().bottom
            - rows.lastElementChild!.getBoundingClientRect().bottom,
        }
      })
      throw new Error(
        `Desktop sharing: ${JSON.stringify(geometry)}`,
        { cause: error },
      )
    })
    await edge.waitFor()
    const automatic = await height()
    const from = (await edge.boundingBox())!
    await page.mouse.move(
      from.x + from.width / 2,
      from.y + from.height / 2,
    )
    await page.mouse.down()
    await page.mouse.move(
      from.x + from.width / 2,
      from.y + from.height / 2 - 120,
      { steps: 8 },
    )
    await page.mouse.up()
    await until({
      what: 'the dragged list to shrink',
      check: async () => await height() < automatic - 100,
    })
    const dragged = await height()
    const workshop = projectList({
      page,
      titan,
      project: 'workshop',
    }).row
    const otherList = workshop.locator('.project-list')
    const otherEdge = workshop.getByRole(
      'separator',
      { name: 'Resize project card list' },
    )
    expect(await otherList.evaluate(element => element.clientHeight)).toBeGreaterThan(dragged)
    await otherEdge.focus()
    await page.keyboard.press('Home')
    await page.keyboard.press('Shift+ArrowDown')
    const otherHeight = await otherList.evaluate(element => element.clientHeight)
    expect(otherHeight).not.toBe(dragged)
    await page.reload()
    await until({
      what: 'the saved project height after reload',
      check: async () => await height() === dragged,
    })
    expect(await otherList.evaluate(element => element.clientHeight)).toBe(otherHeight)
    await workshop.locator('[data-column-heading]').click()
    await workshop.locator('[data-column-heading]').click()
    expect(await otherList.evaluate(element => element.clientHeight)).toBe(otherHeight)
    await otherEdge.dblclick()
    const otherPage = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport: {
        width: 1440,
        height: 1800,
      },
      reducedMotion: true,
    })
    expect(await otherPage.locator(`[data-titan-workspace="${titan.id}"] [data-column="ideas"] .project-list`).evaluate(element => element.clientHeight)).toBe(automatic)
    await otherPage.context().close()
    await edge.focus()
    await page.keyboard.press('Home')
    const cardHeight = Number(await edge.getAttribute('aria-valuemin'))
    await until({
      what: 'the minimum to show one row of cards',
      check: async () => Math.abs(await height() - cardHeight) <= 1,
    })
    const fontSize = savedSettings().global.fontSize
    const panelMinimum = () => list.evaluate(
      element => Number.parseFloat(getComputedStyle(element.parentElement!).minHeight),
    )
    editSettings({
      change: ({ document }) => {
        document.global.fontSize = fontSize + 4
      },
    })
    onTestFinished(() => editSettings({
      change: ({ document }) => {
        document.global.fontSize = fontSize
      },
    }))
    await until({
      what: 'the larger text size to raise the one-row minimum',
      check: async () => await panelMinimum() > cardHeight + 1,
    })
    const largerMinimum = await panelMinimum()
    await edge.focus()
    await page.keyboard.press('Home')
    await until({
      what: 'Home to use the minimum for the larger text',
      check: async () => Math.abs(Number(await edge.getAttribute('aria-valuemin')) - largerMinimum) <= 1
        && Math.abs(await height() - largerMinimum) <= 1,
    })
    editSettings({
      change: ({ document }) => {
        document.global.fontSize = fontSize
      },
    })
    await until({
      what: 'the original text size to restore the one-row minimum',
      check: async () => Math.abs(await panelMinimum() - cardHeight) <= 1,
    })
    await edge.focus()
    await page.keyboard.press('Home')
    await until({
      what: 'Home to use the restored minimum',
      check: async () => Math.abs(await height() - cardHeight) <= 1,
    })
    await page.keyboard.press('Shift+ArrowDown')
    expect(await height()).toBeCloseTo(
      cardHeight + 32,
      0,
    )

    for (const theme of [
      'light',
      'dark',
    ]) {
      await titan.owner({
        args: [
          'view',
          'set',
          '--json',
          JSON.stringify({ theme }),
        ],
      })
      await until({
        what: 'the selected theme',
        check: async () => await page.locator('html').getAttribute('data-theme') === theme,
      })

      for (const width of [
        1440,
        900,
        390,
      ]) {
        await page.setViewportSize({
          width,
          height: 1000,
        })

        if (width === 390) {
          await showPhoneBoard()
          expect(await edge.isVisible()).toBe(false)
          expect(await height()).toBeGreaterThan(cardHeight + 32)
        }

        await page.screenshot({
          path: join(
            pictures,
            `project-list-${theme}-${width}.png`,
          ),
        })
      }
    }

    await workshop.locator('[data-column-heading]').click()
    await capture({ stage: 'one-project' })
    await workshop.locator('[data-column-heading]').click()
    await edge.dblclick()
    await until({
      what: 'double click to restore automatic sharing',
      check: async () => await height() === automatic,
    })
    await page.reload()
    await until({
      what: 'automatic sizing to survive reload',
      check: async () => await height() === automatic,
    })
  },
)
