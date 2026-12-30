// Runs for: apps/server/messages, apps/server/tasks, apps/web/src/tasks
// Holds: the Activity of an open card is one feed, newest first unless the owner turns it round. What a worker's line or Titan's message marks as a decision, a learning or work left to do is an entry of its own, a comment shows the owner's words, a switch turns the order round, several filters show together, search and the filter work together and reach updates that are not loaded yet, and only text beyond five lines folds.
import { beforeAll, expect, test } from 'vitest'
import type { Locator } from 'playwright-core'
import { drawingSection } from '#chat/comment-message.ts'
import { openTitan } from '../setup/browser/page.ts'
import { startOthrys, type Othrys, type Titan } from '../setup/othrys.ts'
import { workerLine } from '../setup/worker-log.ts'

const LATER_UPDATES = 60

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

const savedCard = ({
  titan,
  key,
}: {
  titan: Titan
  key: string
}) => titan.owner({
  args: [
    'task',
    'create',
    '--no-start',
    '--key',
    key,
    '--title',
    `Task ${key}`,
  ],
})

const send = ({
  titan,
  key,
  text,
  actor = 'cli',
}: {
  titan: Titan
  key: string
  text: string
  actor?: string
}) => titan.owner({
  args: [
    'task',
    'send',
    key,
    '--harness',
    'claude',
    '--text',
    text,
    '--actor',
    actor,
    '--about',
    'update',
  ],
})

async function openActivity({
  titan,
  key,
}: {
  titan: Titan
  key: string
}) {
  const { id } = await titan.task({ key })
  const page = await openTitan({
    port: othrys.port(),
    titanId: titan.id,
  })
  await page.locator(`[data-task="${id}"] .card-open`).click()
  const card = page.locator(`[data-floating-card="${id}"]`)
  await card.getByRole(
    'tab',
    { name: 'Activity' },
  ).click()
  const feed = card.getByRole(
    'region',
    { name: 'Task activity' },
  )
  await feed.locator('.update-row').first()
    .waitFor()

  return {
    feed,
    rows: feed.locator('.update-row'),
    search: feed.getByRole(
      'combobox',
      { name: 'Search activity' },
    ),
    show: async ({ filters }: { filters: string[] }) => {
      const button = feed.getByRole(
        'button',
        { name: /^Filter activity/ },
      )
      await button.click()

      for (const option of await feed.getByRole('option').all()) {
        const wanted = filters.includes(await option.getAttribute('aria-label') ?? '')
        const picked = await option.getAttribute('aria-selected') === 'true'

        if (wanted !== picked) {
          await option.click()
        }
      }

      await button.click()
      await feed.getByRole('option').first()
        .waitFor({ state: 'detached' })
    },
  }
}

const texts = async ({ rows }: { rows: Locator }) => (await rows.locator('.collapsible-text').allInnerTexts())
  .map(text => text.replace(
    /\s+/g,
    ' ',
  ).trim())

test(
  'what a worker’s line and Titan’s message mark shows under Decisions, Learnings and Left to do, and the owner’s words stay a message',
  async () => {
    const titan = await othrys.titan()
    await titan.startTask({ key: 'marks' })
    await send({
      titan,
      key: 'marks',
      text: 'Decision: this is only how I write.',
    })
    await workerLine({
      titan,
      key: 'marks',
      line: 'note: Decision: You said “Keep every task.”',
    })
    await send({
      titan,
      key: 'marks',
      actor: 'titan',
      text: 'Go on with the phone.\n\n**Left to do:** the empty state.',
    })
    await workerLine({
      titan,
      key: 'marks',
      line: 'done: The phone is finished. Learned: the list scrolls by itself. Left to do: long titles.',
    })
    const {
      feed,
      rows,
      show,
    } = await openActivity({
      titan,
      key: 'marks',
    })

    const shownUnder = async ({ filter }: { filter: string }) => {
      await show({ filters: [filter] })
      await feed.getByRole(
        'button',
        { name: `Remove the filter ${filter}` },
      ).waitFor()

      return texts({ rows })
    }

    expect(await shownUnder({ filter: 'Decisions' })).toEqual(['Decision · You said “Keep every task.”'])
    expect(await shownUnder({ filter: 'Learnings' })).toEqual(['Learned · the list scrolls by itself.'])
    expect(await shownUnder({ filter: 'Left to do' })).toEqual([
      'Left to do · long titles.',
      'Left to do · the empty state.',
    ])
    expect(await shownUnder({ filter: 'Messages' })).toEqual([
      'Go on with the phone.',
      'Decision: this is only how I write.',
    ])
    expect(await shownUnder({ filter: 'Status' })).toContain('The phone is finished.')
  },
)

test(
  'several filters show together, a chip takes one away, Clear takes all, and there is no choice for everything',
  async () => {
    const titan = await othrys.titan()
    await savedCard({
      titan,
      key: 'several',
    })

    for (const line of [
      'note: Decision: one feed',
      'note: Learned: it scrolls',
      'note: On my way',
    ]) {
      await workerLine({
        titan,
        key: 'several',
        line,
      })
    }

    const {
      feed,
      rows,
      show,
    } = await openActivity({
      titan,
      key: 'several',
    })
    const everything = await rows.count()
    const press = ({ name }: { name: string }) => feed.getByRole(
      'button',
      {
        name,
        exact: true,
      },
    ).click()
    await press({ name: 'Filter activity' })
    expect(await feed.getByRole('option').allInnerTexts()).toEqual([
      'Decisions',
      'Learnings',
      'Left to do',
      'Messages',
      'Reports',
      'Status',
      'Links',
    ])
    await press({ name: 'Filter activity' })
    await show({
      filters: [
        'Decisions',
        'Learnings',
      ],
    })
    await expect.poll(() => texts({ rows })).toEqual([
      'Learned · it scrolls',
      'Decision · one feed',
    ])
    await press({ name: 'Remove the filter Learnings' })
    await expect.poll(() => texts({ rows })).toEqual(['Decision · one feed'])
    await press({ name: 'Clear filters' })
    await expect.poll(() => rows.count()).toBe(everything)
    expect(await feed.getByRole(
      'button',
      { name: 'Clear filters' },
    ).count()).toBe(0)
  },
)

test(
  'an entry carries the icon of its filter',
  async () => {
    const titan = await othrys.titan()
    await savedCard({
      titan,
      key: 'icons',
    })

    for (const line of [
      'note: Decision: one feed',
      'note: Learned: it scrolls',
      'note: Left to do: the phone',
      'reply: Which width?',
      'link: https://example.com/notes Notes',
      'waiting: the answer',
    ]) {
      await workerLine({
        titan,
        key: 'icons',
        line,
      })
    }

    const {
      feed,
      rows,
      show,
    } = await openActivity({
      titan,
      key: 'icons',
    })
    const iconOf = ({ within }: { within: Locator }) => within.locator('svg').first()
      .getAttribute('class')

    for (const filter of [
      'Decisions',
      'Learnings',
      'Left to do',
      'Reports',
      'Links',
      'Status',
    ]) {
      await show({ filters: [filter] })
      const chosen = feed.getByRole(
        'group',
        { name: 'Active filters of the activity' },
      )
      await chosen.getByText(
        filter,
        { exact: true },
      ).waitFor()
      const iconName = async ({ within }: { within: Locator }) => /tabler-icon-[\w-]+/.exec(await iconOf({ within }) ?? '')?.[0]
      expect(await iconName({ within: rows.first() })).toBe(await iconName({ within: chosen }))
    }
  },
)

test(
  'a comment on a drawing shows the owner’s words and what they are about, and search finds both',
  async () => {
    const titan = await othrys.titan()
    await titan.startTask({ key: 'comment' })
    const envelope = drawingSection({
      title: 'Project list',
      version: 2,
      places: [{ selector: '#search-place' }],
    })
    await send({
      titan,
      key: 'comment',
      text: `${envelope}\n\n### Comment 1\n> search placement\n\nKeep the café on its row.`,
    })
    const {
      feed,
      rows,
      search,
      show,
    } = await openActivity({
      titan,
      key: 'comment',
    })
    const comment = rows.filter({ hasText: 'Keep the café on its row.' })
    await comment.getByText('About “search placement” · Project list, version 2').waitFor()
    expect(await comment.innerText()).not.toMatch(/Comments on your drawing|#search-place|Comment 1/)

    for (const query of [
      'cafe row',
      'project list',
    ]) {
      await search.fill(query)
      await expect.poll(() => rows.count()).toBe(1)
      await comment.waitFor()
    }

    await show({ filters: ['Links'] })
    await feed.getByText('No matching activity.').waitFor()
    await search.fill('')
    await show({ filters: [] })
    await expect.poll(() => rows.count()).toBeGreaterThan(1)
  },
)

test(
  'the filter and search find an update older than the page that is loaded',
  async () => {
    const titan = await othrys.titan()
    await savedCard({
      titan,
      key: 'older',
    })
    await workerLine({
      titan,
      key: 'older',
      line: 'note: Learned: the first thing of all',
    })
    await titan.owner({
      args: [
        'apply',
        '--file',
        '-',
      ],
      input: JSON.stringify({
        version: 1,
        changes: Array.from(
          { length: LATER_UPDATES },
          (
            _,
            index,
          ) => ({
            op: 'task.brief',
            task: 'older',
            brief: `Version ${index}`,
          }),
        ),
      }),
    })
    const {
      feed,
      rows,
      search,
      show,
    } = await openActivity({
      titan,
      key: 'older',
    })
    const learning = rows.filter({ hasText: 'the first thing of all' })
    expect(await learning.count()).toBe(0)
    await show({ filters: ['Learnings'] })
    await learning.waitFor()
    expect(await rows.count()).toBe(1)
    await search.fill('nothing says this')
    await feed.getByText('No matching activity.').waitFor()
  },
)

test(
  'the switch shows the oldest entry first and back, and what one line says stays in its order',
  async () => {
    const titan = await othrys.titan()
    await savedCard({
      titan,
      key: 'order',
    })
    await workerLine({
      titan,
      key: 'order',
      line: 'note: The start',
    })
    await workerLine({
      titan,
      key: 'order',
      line: 'done: The end. Learned: it scrolls. Left to do: the phone.',
    })
    const {
      feed,
      rows,
    } = await openActivity({
      titan,
      key: 'order',
    })
    const end = [
      'The end.',
      'Learned · it scrolls.',
      'Left to do · the phone.',
    ]
    await expect.poll(() => texts({ rows })).toEqual([
      ...end,
      'The start',
      'Task order',
    ])
    await feed.getByRole(
      'button',
      { name: 'Show oldest updates first' },
    ).click()
    await expect.poll(() => texts({ rows })).toEqual([
      'Task order',
      'The start',
      ...end,
    ])
    await feed.getByRole(
      'button',
      { name: 'Show newest updates first' },
    ).click()
    await expect.poll(async () => (await texts({ rows }))[0]).toBe('The end.')
  },
)

test(
  'only text beyond five lines folds, behind Show more or a click on the entry',
  async () => {
    const titan = await othrys.titan()
    await savedCard({
      titan,
      key: 'long',
    })
    await workerLine({
      titan,
      key: 'long',
      line: 'note: A short note that fits',
    })
    await workerLine({
      titan,
      key: 'long',
      line: `reply: ${'The layout holds at every width I tried. '.repeat(20)}The end.`,
    })
    const { rows } = await openActivity({
      titan,
      key: 'long',
    })
    const report = rows.filter({ hasText: 'Reported to Titan' })
    const words = report.locator('.collapsible-text > div')
    const lines = () => words.evaluate(element =>
      Math.round(element.clientHeight / parseFloat(getComputedStyle(element).lineHeight)))
    await expect.poll(lines).toBe(5)
    await report.getByRole(
      'button',
      { name: 'Show more' },
    ).click()
    await expect.poll(lines).toBeGreaterThan(5)
    await report.getByRole(
      'button',
      { name: 'Show less' },
    ).click()
    await expect.poll(lines).toBe(5)
    await words.click()
    await expect.poll(lines).toBeGreaterThan(5)
    await words.click()
    await expect.poll(lines).toBe(5)
    expect(await rows.filter({ hasText: 'A short note that fits' }).getByRole('button')
      .count()).toBe(0)
  },
)
