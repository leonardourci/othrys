import { beforeAll, expect, test } from 'vitest'
import type { Locator, Page } from 'playwright-core'
import { startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'
import { columnOf } from '../setup/settings-file.ts'
import { nextFrames, openTitan } from './page.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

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

// Frames for the drag's collision check to settle once the pointer stops over a row.
const SETTLING_FRAMES = 10

// Drags by mouse; a given row is checked for lighting up, and settled must hold before release.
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
  'a closed project row is one line with only its counts, and its header opens and closes it by keyboard without losing focus',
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

    await page.keyboard.press('Space')
    await until({
      what: 'Space to open the row',
      check: async () => await toggle.getAttribute('aria-expanded') === 'true',
    })
    expect(await focusedIn({ target: toggle })).toBe(true)
    await row.getByText(
      'Alpha question',
      { exact: true },
    ).waitFor()

    const firstCard = row.locator('[data-task]').first()

    for (let press = 0; press < 4 && !await focusedIn({ target: firstCard }); press++) {
      await page.keyboard.press('Tab')
    }

    expect(await focusedIn({ target: firstCard })).toBe(true)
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
  'dragging a project row reorders the rows and the order survives a reload; Ideas stays first and the keyboard reorders from the grip without losing focus',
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
    expect(await workspace.locator('[data-column="ideas"] [data-drag-handle]').count()).toBe(0)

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

    const grip = workspace.locator(`[data-column="${beta}"] [data-drag-handle]`)
    const back = JSON.stringify([
      'ideas',
      alpha,
      beta,
    ])
    await grip.focus()
    await page.keyboard.press('Space')
    await page.locator('[data-drag-preview]').waitFor()
    await until({
      what: 'the arrow key to move the lifted row down',
      check: async () => {
        await page.keyboard.press('ArrowDown')

        return await shownOrder() === back
      },
    })
    await page.keyboard.press('Space')
    await page.locator('[data-drag-preview]').waitFor({ state: 'detached' })
    expect(await shownOrder()).toBe(back)
    await until({
      what: 'focus to stay on the moved row’s grip',
      check: () => focusedIn({ target: grip }),
    })
  },
)
