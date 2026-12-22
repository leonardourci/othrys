import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Page } from 'playwright-core'
import { beforeAll, expect, test } from 'vitest'
import { changelogData } from '#changelog/notes.ts'
import { changelog, note, repository, write } from '../setup/changelog.ts'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'
import { openTitan } from './page.ts'

const PHONE = {
  width: 390,
  height: 844,
}
const NEWEST = '2026-12-22-00000910'

let othrys: Othrys
let payload: ReturnType<typeof changelogData>

function releasedChangelog() {
  const root = repository()
  write({
    root,
    file: '2026-12-20-901-boards.md',
    text: note({
      newItem: '- **Faster boards.** Boards open faster.',
      agents: '- Boards load lazily now.',
    }),
  })
  expect(changelog({
    root,
    args: ['release'],
  }).status).toBe(0)
  const file = join(
    root,
    'changelog',
    '0.6.0.md',
  )
  writeFileSync(
    file,
    readFileSync(
      file,
      'utf8',
    ).replace(
      '{title}',
      'Faster boards',
    )
      .replace(
        '{text}',
        'Boards open at once.',
      ),
  )
  write({
    root,
    file: '2026-12-22-910-gift.md',
    text: note({ newItem: '- **What\'s new.** A gift shows what changed.' }),
  })

  return changelogData({ root })
}

beforeAll(async () => {
  othrys = await startOthrys()
  payload = releasedChangelog()
})

const open = ({
  titanId,
  viewport,
}: {
  titanId: string
  viewport?: typeof PHONE
}) => openTitan({
  port: othrys.port(),
  titanId,
  engine: 'chromium',
  viewport,
  beforeLoad: async ({ page }) => {
    await page.route(
      '**/changelog.json',
      route => route.fulfill({ json: payload }),
    )
  },
})

const gift = ({ page }: { page: Page }) => page.locator('.whats-new button')

test(
  'the gift shows a dot for unseen changes, New for you lists them once, and History groups every change by release or day',
  async () => {
    const titan = await othrys.titan()
    const page = await open({ titanId: titan.id })

    await expect.poll(() => gift({ page }).getAttribute('aria-label')).toBe('What\'s new: something new')
    expect(await page.locator('.whats-new-dot').count()).toBe(1)
    await gift({ page }).click()
    const window = page.locator('.whats-new-window')
    await window.getByText('A gift shows what changed.').waitFor()
    await window.getByText('Boards open faster.').waitFor()
    expect(await window.locator(
      'details',
      { hasText: 'For agents' },
    ).getAttribute('open')).toBeNull()

    await window.getByRole(
      'tab',
      { name: 'History' },
    ).click()
    const headings = await window.locator('.dialog-body h3').allTextContents()
    expect(headings).toHaveLength(2)
    expect(headings[1]).toBe('Othrys 0.6.0: Faster boards')
    await window.getByText('Boards open at once.').waitFor()

    await page.keyboard.press('Escape')
    await expect.poll(() => gift({ page }).getAttribute('aria-label')).toBe('What\'s new')
    await until({
      what: 'the Titan\'s view to keep the newest change shown',
      check: async () => (await titan.owner({
        args: [
          'view',
          'show',
        ],
      })).view.whatsNewSeen === NEWEST,
    })

    await page.reload()
    await expect.poll(() => gift({ page }).getAttribute('aria-label')).toBe('What\'s new')
    expect(await page.locator('.whats-new-dot').count()).toBe(0)
    await gift({ page }).click()
    await page.locator('.whats-new-window').getByText('Nothing new since you last looked.')
      .waitFor()
  },
)

test(
  'the phone header carries the gift and the window fills the screen',
  async () => {
    const titan = await othrys.titan()
    const page = await open({
      titanId: titan.id,
      viewport: PHONE,
    })

    await gift({ page }).click()
    const box = await page.locator('.whats-new-window').boundingBox()
    expect(box?.width).toBe(PHONE.width)
    expect(box?.height).toBe(PHONE.height)
  },
)

test(
  'history keeps a release together when an unreleased change falls between its items',
  async () => {
    const titan = await othrys.titan()
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      engine: 'chromium',
      beforeLoad: async ({ page }) => {
        await page.route('**/changelog.json', route => route.fulfill({ json: {
          ...payload,
          items: [
            { key: '2026-12-23-00000911', date: '2026-12-23', pr: 911, section: 'New', fold: false, text: 'A later released change.', release: '0.6.0' },
            ...payload.items,
          ],
        } }))
      },
    })

    await gift({ page }).click()
    await page.getByRole('tab', { name: 'History' }).click()
    await page.getByText('A later released change.').waitFor()
    expect(await page.getByRole('heading', { name: 'Othrys 0.6.0: Faster boards' }).count()).toBe(1)
    await page.getByText('Boards open faster.').waitFor()
  },
)

test(
  'a Titan view refuses a seen value that is not a change key',
  async () => {
    const titan = await othrys.titan()

    expect((await titan.ownerRefused({
      args: [
        'view',
        'set',
        '--json',
        '{"whatsNewSeen":"soon"}',
      ],
    })).error).toContain('invalid view preference: whatsNewSeen')
  },
)
