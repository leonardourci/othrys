import { beforeAll, expect, test } from 'vitest'
import { loadTitan } from '#core/store.ts'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'
import { workerLine } from '../setup/worker-log.ts'
import { openTitan } from './page.ts'

let othrys: Othrys
beforeAll(async () => {
  othrys = await startOthrys()
})

test(
  'keyboard sorting crosses states and attention stays visible when its card is below the fold',
  async () => {
    const titan = await othrys.titan()

    for (const key of [
      'review',
      'idle',
      'done',
    ]) {
      await titan.owner({
        args: [
          'task',
          'create',
          '--key',
          key,
          '--title',
          key,
          '--no-start',
        ],
      })
    }

    await titan.owner({
      args: [
        'outcome',
        'done',
        'done',
      ],
    })
    await workerLine({
      titan,
      key: 'review',
      line: 'needs-you: Please review the sample',
    })
    const state = loadTitan({ titanId: titan.id }).state
    const ids = [
      'done',
      'idle',
      'review',
    ].map(key => state.keys[key]!)
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport: {
        width: 1000,
        height: 900,
      },
      reducedMotion: true,
    })
    const column = page.locator(`[data-titan-workspace="${titan.id}"] [data-column="ideas"]`)
    // eslint-disable-next-line othrys/object-params -- Playwright supplies the element list.
    const order = () => column.locator('[data-task]:not([data-parent])').evaluateAll(cards => cards.map(card => card.getAttribute('data-task')))
    await until({
      what: 'rank order instead of state groups',
      check: async () => JSON.stringify(await order()) === JSON.stringify(ids),
    })
    const done = page.locator(`[data-task="${ids[0]}"]`)
    await done.hover()
    await page.getByRole(
      'button',
      {
        name: 'Move done',
        exact: true,
      },
    ).focus()
    await page.keyboard.press('Space')
    await page.locator('[data-drag-preview]').waitFor()
    const firstBox = await done.boundingBox()
    const secondBox = await page.locator(`[data-task="${ids[1]}"]`).boundingBox()

    if (!firstBox || !secondBox) {
      throw new Error('Missing card bounds')
    }

    const direction = secondBox.y > firstBox.y + firstBox.height / 2 ? 'ArrowDown' : 'ArrowRight'
    await page.keyboard.press(direction)
    await until({
      what: 'keyboard landing preview',
      check: async () => JSON.stringify(await order()) === JSON.stringify([
        ids[1],
        ids[0],
        ids[2],
      ]),
    })
    await page.keyboard.press('Space')
    await until({
      what: 'a done card placed after an idle card by keyboard',
      check: async () => JSON.stringify(await order()) === JSON.stringify([
        ids[1],
        ids[0],
        ids[2],
      ]),
    })

    for (const key of [
      'child-review',
      'child-done',
    ]) {
      await titan.owner({
        args: [
          'task',
          'create',
          '--key',
          key,
          '--title',
          key,
          '--parent',
          'idle',
          '--no-start',
        ],
      })
    }

    const childReview = (await titan.task({ key: 'child-review' })).id
    const childDone = (await titan.task({ key: 'child-done' })).id
    await workerLine({
      titan,
      key: 'child-review',
      line: 'needs-you: Review the child',
    })
    await titan.owner({
      args: [
        'outcome',
        'child-done',
        'done',
      ],
    })
    // eslint-disable-next-line othrys/object-params -- Playwright supplies the element list.
    const childOrder = () => column.locator(`[data-parent="${ids[1]}"]`).evaluateAll(cards => cards.map(card => card.getAttribute('data-task')))
    await until({
      what: 'mixed-state children in newest-first order',
      check: async () => JSON.stringify(await childOrder()) === JSON.stringify([
        childDone,
        childReview,
      ]),
    })
    await titan.owner({
      args: [
        'task',
        'arrange',
        'child-review',
        '--before',
        'child-done',
      ],
    })
    await until({
      what: 'children reordered across states',
      check: async () => JSON.stringify(await childOrder()) === JSON.stringify([
        childReview,
        childDone,
      ]),
    })
    await workerLine({
      titan,
      key: 'child-review',
      line: 'note: Review received',
    })
    await titan.owner({
      args: [
        'outcome',
        'child-review',
        'done',
      ],
    })
    await until({
      what: 'child status change retains its position',
      check: async () => JSON.stringify(await childOrder()) === JSON.stringify([
        childReview,
        childDone,
      ]),
    })
    await page.reload()
    await until({
      what: 'child order after reload',
      check: async () => JSON.stringify(await childOrder()) === JSON.stringify([
        childReview,
        childDone,
      ]),
    })

    const rootReview = page.locator(`[data-task="${ids[2]}"]`)
    const parentCard = page.locator(`[data-task="${ids[1]}"]`)
    const sourceBox = await rootReview.boundingBox()
    const parentBox = await parentCard.boundingBox()

    if (!sourceBox || !parentBox) {
      throw new Error('Missing nesting bounds')
    }

    await page.keyboard.down('Shift')
    await page.mouse.move(
      sourceBox.x + 20,
      sourceBox.y + 16,
    )
    await page.mouse.down()
    await page.mouse.move(
      sourceBox.x + 35,
      sourceBox.y + 16,
    )
    await page.locator('[data-drag-preview]').waitFor()
    await page.mouse.move(
      parentBox.x + parentBox.width / 2,
      parentBox.y + 32,
      { steps: 8 },
    )
    await until({
      what: 'Shift nesting target',
      check: async () => await parentCard.getAttribute('data-nest-armed') === 'true',
    })
    await page.mouse.up()
    await page.keyboard.up('Shift')
    await until({
      what: 'review card nested',
      check: async () => await rootReview.getAttribute('data-parent') === ids[1],
    })
    const nestedBox = await rootReview.boundingBox()
    const doneBox = await done.boundingBox()
    const columnBox = await column.boundingBox()

    if (!nestedBox || !doneBox || !columnBox) {
      throw new Error('Missing outdent bounds')
    }

    await page.keyboard.down('Shift')
    await page.mouse.move(
      nestedBox.x + 20,
      nestedBox.y + 16,
    )
    await page.mouse.down()
    await page.mouse.move(
      nestedBox.x + 35,
      nestedBox.y + 16,
    )
    await page.locator('[data-drag-preview]').waitFor()
    await page.mouse.move(
      columnBox.x + 4,
      doneBox.y + 8,
      { steps: 8 },
    )
    await until({
      what: 'Shift outdent zone',
      check: async () => await column.getAttribute('data-outdent-armed') === 'true',
    })
    await page.mouse.up()
    await page.keyboard.up('Shift')
    await until({
      what: 'outdent before a root of a different state',
      check: async () => JSON.stringify(await order()) === JSON.stringify([
        ids[1],
        ids[2],
        ids[0],
      ]),
    })
    await page.reload()
    await until({
      what: 'outdent order persisted',
      check: async () => JSON.stringify(await order()) === JSON.stringify([
        ids[1],
        ids[2],
        ids[0],
      ]),
    })
    await page.setViewportSize({
      width: 1000,
      height: 450,
    })

    for (let index = 0; index < 8; index++) {
      await titan.owner({
        args: [
          'task',
          'create',
          '--key',
          `extra-${index}`,
          '--title',
          `Sample ${index}`,
          '--no-start',
        ],
      })
    }

    await until({
      what: 'all new cards at the top',
      check: async () => (await order()).length === 11,
    })
    await column.locator('.column-cards').evaluate(element => {
      element.scrollTop = 0
    })
    const review = page.locator(`[data-task="${ids[2]}"]`)
    const header = column.locator('.project-column-heading')
    expect(await header.locator('[aria-label="1 waiting for you"]').isVisible()).toBe(true)
    const belowViewport = await review.evaluate(element => {
      return element.getBoundingClientRect().top > innerHeight
    })
    expect(belowViewport).toBe(true)
    await header.getByRole(
      'button',
      {
        name: 'Fold Ideas',
        exact: true,
      },
    ).click()
    expect(await column.locator('[aria-label="1 waiting for you"]').isVisible()).toBe(true)
    await header.getByRole(
      'button',
      {
        name: 'Unfold Ideas',
        exact: true,
      },
    ).click()
    await review.scrollIntoViewIfNeeded()
    expect(await review.locator('.activity-needs-you').isVisible()).toBe(true)
  },
)
