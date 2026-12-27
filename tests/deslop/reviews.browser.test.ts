// Runs for: apps/server/deslop, apps/web/src/deslop, apps/web/src/tasks
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, onTestFinished, test } from 'vitest'
import { tempFolderPath } from '#tasks/temp-folder.ts'
import { openTitan } from '../setup/browser/page.ts'
import { deslopRun } from '../setup/deslop.ts'
import { writeRecord } from '../setup/fixtures/write-record.ts'
import { fakeGithubTools } from '../setup/github.ts'
import { startOthrys, type Othrys } from '../setup/othrys.ts'

const REVIEWED = 'a'.repeat(40)
const github = join(
  process.env.TMPDIR!,
  'github',
)
const PHONE = {
  touch: true,
  viewport: {
    width: 390,
    height: 844,
  },
}

let othrys: Othrys

beforeAll(async () => {
  mkdirSync(
    join(
      github,
      'o',
      'shop',
    ),
    { recursive: true },
  )
  process.env.OTHRYS_FAKE_GITHUB = github
  Object.assign(
    process.env,
    fakeGithubTools({ answers: 'gh-answers.mjs' }),
  )
  othrys = await startOthrys({ stallDelay: 1000 })
})

const pullRequest = ({
  number,
  head,
}: {
  number: number
  head: string
}) => writeRecord({
  file: join(
    github,
    'o',
    'shop',
    `${number}.json`,
  ),
  content: JSON.stringify({
    state: 'open',
    title: 'Add the cart',
    head,
    checks: '1 passed, 0 failed, 1 total',
  }),
})

test.each([
  {
    screen: 'computer',
    number: 41,
  },
  {
    screen: 'phone',
    number: 42,
  },
])(
  'an open card follows its review without a reload, and a press shows the questions and what it found ($screen)',
  async ({
    screen,
    number,
  }) => {
    const titan = await othrys.titan()
    await titan.startTask({ key: 'cart' })
    const { id } = await titan.task({ key: 'cart' })
    pullRequest({
      number,
      head: REVIEWED,
    })
    await titan.owner({
      args: [
        'link',
        'cart',
        '--url',
        `https://github.com/o/shop/pull/${number}`,
      ],
    })
    const run = {
      checkout: join(
        tempFolderPath({ task: id }),
        'cart',
      ),
      branch: `the-cart-${screen}`,
      number,
      head: REVIEWED,
    }
    deslopRun({
      ...run,
      kind: 'failed',
      startedAt: '2026-12-20T10:00:00.000Z',
    })
    const { id: current } = deslopRun({
      ...run,
      kind: 'running',
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      ...(screen === 'phone' ? PHONE : {}),
    })
    onTestFinished(() => page.close())
    await page.locator(`[data-task="${id}"] .card-open`).click()
    const card = page.locator('[data-floating-card]')
    const review = card.getByRole(
      'region',
      { name: 'Review' },
    )
    await review.getByText('Reviewing · at the checks').waitFor()

    deslopRun({
      ...run,
      kind: 'asking',
      id: current,
    })
    await review.getByRole(
      'button',
      { name: '5 questions · 2 blockers' },
    ).click()
    const shown = page.getByRole(
      'dialog',
      { name: `Review of #${number}` },
    )
    await shown.getByText('aaaaaaa is the newest version').waitFor()
    await shown.getByText('A lost connection drops the turn.').waitFor()
    const text = await shown.innerText()
    expect(text).toContain('deslop would: A, because the turn carries its own ID.')
    expect(text).toContain('The worker has it')
    expect(text).toContain('Answered: keep it')
    expect(text).toContain('the total was counted twice')
    expect(text).toContain('Failed on aaaaaaa')
    expect(text).not.toContain('Something settled long ago?')
    expect(text.match(/A lost connection drops the turn/g)).toHaveLength(1)

    await page.keyboard.press('Escape')
    await shown.waitFor({ state: 'hidden' })
    await card.waitFor()
    pullRequest({
      number,
      head: 'c'.repeat(40),
    })
    await titan.owner({
      args: [
        'task',
        'refresh-links',
        'cart',
      ],
    })
    await review.getByRole(
      'button',
      { name: 'An earlier version was reviewed' },
    ).waitFor()
  },
)
