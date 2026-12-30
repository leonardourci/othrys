// Runs for: apps/server/tasks, apps/web/src/tasks
import { beforeAll, expect, test } from 'vitest'
import { loadTitan } from '#store/store.ts'
import { shownTasks } from '#tasks/order.ts'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'
import { workerLine } from '../setup/worker-log.ts'
import { openTitan } from '../setup/browser/page.ts'

let othrys: Othrys
beforeAll(async () => {
  othrys = await startOthrys()
})

test(
  'task dragging crosses states and attention stays visible when its card is below the fold',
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
      'review',
      'idle',
      'done',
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
    const columnSelector = `[data-titan-workspace="${titan.id}"] [data-column="ideas"]`
    const column = page.locator(columnSelector)
    const taskIds = ({ selector }: { selector: string }) => page.evaluate(
      ({ selector }) =>
        Array.from(
          document.querySelectorAll(selector),
          card => card.getAttribute('data-task'),
        ),
      { selector },
    )
    const order = () => taskIds({ selector: `${columnSelector} [data-task]:not([data-parent])` })
    // The page shows a drop at once, but a reload loses what it has not sent yet.
    const placeSaved = () => until({
      what: 'the dropped task to be saved in its place',
      check: () => {
        const { state } = loadTitan({ titanId: titan.id })
        const roots = Object.values(state.cards)
          .filter(card => ids.includes(card.id) && !card.parentId)
        const saved = shownTasks({
          state,
          cards: roots,
        }).map(card => card.id)

        return roots.every(card => card.arrangedAt) && JSON.stringify(saved) === JSON.stringify([
          ids[0],
          ids[2],
          ids[1],
        ])
      },
    })
    await until({
      what: 'a list nobody dragged in state order',
      check: async () => JSON.stringify(await order()) === JSON.stringify(ids),
    })
    const done = page.locator(`[data-task="${ids[2]}"]`)
    const moveSource = await done.boundingBox()
    const moveTarget = await page.locator(`[data-task="${ids[1]}"]`).boundingBox()

    if (!moveSource || !moveTarget) {
      throw new Error('Missing reorder bounds')
    }

    await page.mouse.move(
      moveSource.x + 20,
      moveSource.y + 16,
    )
    await page.mouse.down()
    await page.mouse.move(
      moveSource.x + 35,
      moveSource.y + 16,
    )
    await page.locator('[data-drag-preview]').waitFor()
    await page.mouse.move(
      moveTarget.x + moveTarget.width / 2,
      moveTarget.y + moveTarget.height / 2,
      { steps: 8 },
    )
    await until({
      what: 'cross-state landing preview',
      check: async () => JSON.stringify(await order()) === JSON.stringify([
        ids[0],
        ids[2],
        ids[1],
      ]),
    })
    await page.mouse.up()
    await placeSaved()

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
    const childOrder = () => taskIds({ selector: `${columnSelector} [data-parent="${ids[1]}"]` })
    await until({
      what: 'children in state order',
      check: async () => JSON.stringify(await childOrder()) === JSON.stringify([
        childReview,
        childDone,
      ]),
    })
    await titan.owner({
      args: [
        'task',
        'arrange',
        'child-done',
        '--before',
        'child-review',
      ],
    })
    await until({
      what: 'children reordered against state',
      check: async () => JSON.stringify(await childOrder()) === JSON.stringify([
        childDone,
        childReview,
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
        childDone,
        childReview,
      ]),
    })
    await page.reload()
    await until({
      what: 'child order after reload',
      check: async () => JSON.stringify(await childOrder()) === JSON.stringify([
        childDone,
        childReview,
      ]),
    })

    const rootReview = page.locator(`[data-task="${ids[0]}"]`)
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
        ids[0],
        ids[2],
        ids[1],
      ]),
    })
    await placeSaved()
    await page.reload()
    await until({
      what: 'outdent order persisted',
      check: async () => JSON.stringify(await order()) === JSON.stringify([
        ids[0],
        ids[2],
        ids[1],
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
    await page.locator(`[data-titan-workspace="${titan.id}"] .project-rows`).evaluate(element => {
      element.scrollTop = 0
    })
    const review = page.locator(`[data-task="${ids[0]}"]`)
    const header = column.locator('.project-row-heading')
    expect(await header.locator('[aria-label="1 waiting for you"]').isVisible()).toBe(true)
    const belowViewport = await review.evaluate(element => {
      return element.getBoundingClientRect().top > innerHeight
    })
    expect(belowViewport).toBe(true)
    const toggle = header.getByRole(
      'button',
      {
        name: 'Ideas',
        exact: true,
      },
    )
    await toggle.click()
    expect(await toggle.getAttribute('aria-expanded')).toBe('false')
    expect(await column.locator('[aria-label="1 waiting for you"]').isVisible()).toBe(true)
    await toggle.click()
    await review.scrollIntoViewIfNeeded()
    expect(await review.locator('.activity-needs-you').isVisible()).toBe(true)
  },
)

test(
  'the tag of a dragged task stays inside the window, and the project below keeps its name',
  async () => {
    const titan = await othrys.titan()

    for (const key of [
      'target',
      'dragged',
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

    const { keys } = loadTitan({ titanId: titan.id }).state
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport: {
        width: 1000,
        height: 900,
      },
      reducedMotion: true,
    })
    const cardOf = ({ key }: { key: string }) => page.locator(`[data-task="${keys[key]}"]`)
    const boundsOf = async ({ key }: { key: string }) => (await cardOf({ key }).boundingBox())!
    await cardOf({ key: 'dragged' }).waitFor()
    const dragged = await boundsOf({ key: 'dragged' })
    const target = await boundsOf({ key: 'target' })
    const name = page.locator(`[data-titan-workspace="${titan.id}"] [data-column-heading="ideas"]`)

    await page.mouse.move(
      dragged.x + 20,
      dragged.y + 16,
    )
    await page.mouse.down()
    await page.mouse.move(
      dragged.x + 35,
      dragged.y + 16,
    )
    await page.mouse.move(
      target.x + target.width - 12,
      target.y + target.height / 2,
      { steps: 8 },
    )
    const tag = page.locator('[data-drag-nest-hint]')
    await tag.waitFor()
    const card = (await page.locator('[data-drag-preview]').boundingBox())!
    expect(card.x + card.width).toBeGreaterThan(1000)
    await expect.poll(async () => {
      const shown = (await tag.boundingBox())!

      return shown.x + shown.width
    }).toBeLessThanOrEqual(1000)
    expect(await name.innerText()).toBe('Ideas')
    expect(await name.isVisible()).toBe(true)
    await page.mouse.up()
  },
)
