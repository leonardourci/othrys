// Runs for: apps/server/deslop, apps/web/src/deslop, apps/web/src/tasks, apps/web/src/titan, apps/web/src/projects
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, onTestFinished, test } from 'vitest'
import { tempFolderPath } from '#tasks/temp-folder.ts'
import { openTitan } from '../setup/browser/page.ts'
import { deslopRun } from '../setup/deslop.ts'
import { writeRecord } from '../setup/fixtures/write-record.ts'
import { fakeGithubTools } from '../setup/github.ts'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'
import { createProject } from '../setup/projects.ts'
import { savedSettings } from '../setup/settings-file.ts'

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
  mkdirSync(
    join(
      github,
      'leonardourci',
      'deslop',
    ),
    { recursive: true },
  )
  writeFileSync(
    join(
      github,
      'leonardourci',
      'deslop',
      'releases.json',
    ),
    JSON.stringify([{ tag_name: 'v0.10.0' }]),
  )
  process.env.OTHRYS_FAKE_GITHUB = github
  Object.assign(
    process.env,
    fakeGithubTools({ answers: 'gh-answers.mjs' }),
  )
  othrys = await startOthrys({ stallCheckDelay: 250 })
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

test(
  'the card switches its own reviews off and on, and Settings switches a whole Titan, then a project, and starts its update',
  async () => {
    const titan = await othrys.titan()
    const project = await createProject({
      titan,
      landing: 'pr',
      name: 'shop',
    })
    writeFileSync(
      join(
        project,
        'deslop.config.json',
      ),
      '{}',
    )
    writeFileSync(
      join(
        project,
        'package.json',
      ),
      JSON.stringify({ devDependencies: { deslop: 'https://github.com/leonardourci/deslop/releases/download/v0.2.1/deslop.tgz' } }),
    )
    const { card: created } = await titan.owner({
      args: [
        'task',
        'create',
        '--title',
        'Add the cart',
        '--project',
        'shop',
      ],
    })
    deslopRun({
      checkout: join(
        tempFolderPath({ task: created.id }),
        'cart',
      ),
      branch: 'the-switched-cart',
      kind: 'passed',
      head: REVIEWED,
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    onTestFinished(() => page.close())
    await page.locator(`[data-task="${created.id}"] .card-open`).click()
    const card = page.locator('[data-floating-card]')
    const line = card.getByRole(
      'button',
      { name: 'Reviewed' },
    )
    await line.waitFor()
    await card.hover()
    const toggle = page.getByRole(
      'button',
      {
        name: 'Review with deslop',
        pressed: true,
      },
    )
    await toggle.click()
    await line.waitFor({ state: 'detached' })
    await page.getByRole(
      'button',
      {
        name: 'Review with deslop',
        pressed: false,
      },
    ).click()
    await line.waitFor()

    const titanName = savedSettings().titans[titan.id]!.name!
    await page.goto(`http://127.0.0.1:${othrys.port()}/settings/titans/`)
    await page.getByRole(
      'region',
      { name: titanName },
    ).getByRole(
      'button',
      {
        name: titanName,
        exact: true,
      },
    )
      .click()
    const titanWindow = page.getByRole(
      'dialog',
      { name: titanName },
    )
    const inTitan = titanWindow.getByRole(
      'switch',
      { name: 'Reviews with deslop' },
    )
    await inTitan.click()
    await until({
      what: 'the whole Titan to be switched off',
      check: async () => await inTitan.getAttribute('aria-checked') === 'false',
    })
    expect(savedSettings().titans[titan.id]!.deslop).toBe(false)
    await titanWindow.getByRole(
      'button',
      { name: 'Close' },
    ).click()

    await page.getByRole(
      'button',
      { name: 'Open shop' },
    ).click()
    const shopWindow = page.getByRole(
      'dialog',
      { name: 'shop' },
    )
    await shopWindow.getByText('in the repository').waitFor()
    const inShop = shopWindow.getByRole(
      'switch',
      { name: 'deslop in shop' },
    )
    await inShop.click()
    await until({
      what: 'the project to be switched off',
      check: async () => await inShop.getAttribute('aria-checked') === 'false',
    })
    expect(savedSettings().projects.shop!.deslop).toBe(false)
    await shopWindow.getByRole(
      'button',
      { name: 'Update to 0.10.0' },
    ).click()
    await shopWindow.getByRole(
      'button',
      { name: 'Update deslop to 0.10.0' },
    ).click()
    await page.getByRole(
      'dialog',
      { name: 'Update deslop to 0.10.0' },
    ).waitFor()
  },
)

test(
  'a project’s window keeps one size while its facts arrive, while it is switched and once its update has started',
  async () => {
    const titan = await othrys.titan()
    const project = await createProject({
      titan,
      landing: 'pr',
      name: 'bakery',
    })
    writeFileSync(
      join(
        project,
        'deslop.config.json',
      ),
      '{}',
    )
    writeFileSync(
      join(
        project,
        'package.json',
      ),
      JSON.stringify({ devDependencies: { deslop: 'https://github.com/leonardourci/deslop/releases/download/v0.2.1/deslop.tgz' } }),
    )
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    onTestFinished(() => page.close())
    await page.goto(`http://127.0.0.1:${othrys.port()}/settings/titans/`)
    await page.getByRole(
      'button',
      { name: 'Open bakery' },
    ).waitFor()
    const heights = await page.evaluateHandle(() => {
      const seen: number[] = []
      const sizes = new ResizeObserver(entries => {
        for (const { target } of entries) {
          seen.push(Math.round(target.getBoundingClientRect().height))
        }
      })
      new MutationObserver(() => {
        for (const dialog of document.querySelectorAll('dialog')) {
          sizes.observe(dialog)
        }
      }).observe(
        document.body,
        {
          childList: true,
          subtree: true,
        },
      )

      return seen
    })
    await page.getByRole(
      'button',
      { name: 'Open bakery' },
    ).click()
    const bakery = page.getByRole(
      'dialog',
      { name: 'bakery' },
    )
    await bakery.getByText('Does not ask').waitFor()
    await bakery.getByRole(
      'switch',
      { name: 'deslop in bakery' },
    ).click()
    await bakery.getByText('Workers are told not to run it').waitFor()
    await bakery.getByRole(
      'button',
      { name: 'Update to 0.10.0' },
    ).click()
    await bakery.getByRole(
      'button',
      { name: 'Update deslop to 0.10.0' },
    ).waitFor()

    const shown = (await heights.jsonValue()).filter(height => height > 0)
    expect(shown.length).toBeGreaterThan(0)
    expect(new Set(shown).size).toBe(1)
  },
)
