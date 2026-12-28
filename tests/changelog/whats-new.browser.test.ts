// Runs for: apps/server/changelog, apps/server/upgrade, apps/web/src/changelog, apps/web/src/upgrade
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Page } from 'playwright-core'
import { beforeAll, expect, test } from 'vitest'
import { changelogData, changelogOf, dayUtc, type Changelog } from '#changelog/notes.ts'
import { NOTHING_SEEN, seenAfter, type SeenChanges } from '#changelog/seen.ts'
import { changelog, note, repository, write } from '../setup/changelog.ts'
import { startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'
import { git, upgradeFolder } from '../setup/upgrade.ts'
import { openTitan } from '../setup/browser/page.ts'

const PHONE = {
  width: 390,
  height: 844,
}
const SEEN_AFTER_PAYLOAD: SeenChanges = {
  release: '0.6.0',
  notes: ['2026-12-22-00000910'],
  upgrade: '',
}
const REPOSITORY = join(
  import.meta.dirname,
  '..',
  '..',
)
const AFTER_THE_CHECK_WINDOW = 5 * 60_000 + 1

const noteTemplate = () => readFileSync(
  join(
    REPOSITORY,
    'changelog',
    'template.md',
  ),
  'utf8',
)

let othrys: Othrys
let owner: Titan
let folder: ReturnType<typeof upgradeFolder>
let payload: Changelog
let seenAtStart: SeenChanges
let clock = 0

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
        'Boards open at once.\n\n[![Play the release film](https://example.com/poster.jpg)](https://youtu.be/G5OY2t8crwQ)',
      ),
  )
  write({
    root,
    file: '2026-12-22-910-gift.md',
    text: note({ newItem: '- **What\'s new.** A gift shows what changed.' }),
  })

  mkdirSync(
    join(
      root,
      'changelog',
      'posters',
    ),
    { recursive: true },
  )
  writeFileSync(
    join(
      root,
      'changelog',
      'posters',
      'G5OY2t8crwQ.svg',
    ),
    readFileSync(join(
      REPOSITORY,
      'changelog',
      'posters',
      'G5OY2t8crwQ.svg',
    )),
  )

  return changelogData({ root })
}

const settings = async () => (await owner.owner({
  args: [
    'settings',
    'show',
  ],
})).settings

const setSettings = ({ patch }: { patch: Record<string, unknown> }) => owner.owner({
  args: [
    'settings',
    'set',
    '--json',
    JSON.stringify(patch),
  ],
})

const noUpgradeOut = async () => {
  await setSettings({ patch: { upgradeChannel: 'stable' } })
  await until({
    what: 'the stable channel to clear the upgrade status',
    check: () => !othrys.home().upgrade,
  })
}

beforeAll(async () => {
  const root = join(
    process.env.TMPDIR!,
    'upgrades',
  )
  mkdirSync(root)
  folder = upgradeFolder({ root })
  othrys = await startOthrys({
    upgradeRoot: folder.install,
    upgradeCheckNow: () => clock,
  })
  owner = await othrys.titan()
  seenAtStart = (await settings()).whatsNewSeen
  payload = releasedChangelog()
})

const open = ({
  titanId,
  viewport,
  shown = payload,
}: {
  titanId: string
  viewport?: typeof PHONE
  shown?: Changelog
}) => openTitan({
  port: othrys.port(),
  titanId,
  engine: 'chromium',
  viewport,
  beforeLoad: async ({ page }) => {
    await page.route(
      '**/changelog.json',
      route => route.fulfill({ json: shown }),
    )
  },
})

const gift = ({ page }: { page: Page }) => page.locator('.whats-new button')

test(
  'a new home counts the changes in its own build as seen',
  () => {
    const built = JSON.parse(readFileSync(
      join(
        REPOSITORY,
        'dist',
        'ui',
        'changelog.json',
      ),
      'utf8',
    )) as Changelog

    expect(seenAtStart).toEqual(built.items.length ? seenAfter({
      seen: NOTHING_SEEN,
      installed: built,
    }) : NOTHING_SEEN)
  },
)

test(
  'the gift shows a dot for unread changes, and the window lists every change newest first with the installed one outlined and unread ones marked, once on every Titan',
  async () => {
    await noUpgradeOut()
    await setSettings({ patch: { whatsNewSeen: NOTHING_SEEN } })
    const titan = await othrys.titan()
    const page = await open({ titanId: titan.id })

    await expect.poll(() => gift({ page }).getAttribute('aria-label')).toBe('What\'s new: something new')
    expect(await page.locator('.whats-new-dot').count()).toBe(1)
    await gift({ page }).click()
    const window = page.locator('.whats-new-window')
    const installed = window.locator('.whats-new-installed')
    await installed.getByText('You have this').waitFor()
    await installed.getByText('A gift shows what changed.').waitFor()
    expect(await window.getByRole('tab').count()).toBe(0)
    const headings = await window.locator('.dialog-body h3').allTextContents()
    expect(headings).toHaveLength(2)
    expect(headings[1]).toBe('Othrys 0.6.0: Faster boards')
    await window.getByText('Boards open at once.').waitFor()
    expect(await installed.getByText('Boards open faster.').count()).toBe(0)
    expect(await window.locator(
      '.whats-new-unread',
      { hasText: 'A gift shows what changed.' },
    ).count()).toBe(1)
    expect(await window.locator(
      '.whats-new-unread',
      { hasText: 'Boards open faster.' },
    ).count()).toBe(1)
    expect(await window.getByRole(
      'link',
      { name: '#910' },
    ).getAttribute('href')).toBe('https://github.com/leonardourci/othrys/pull/910')
    expect(await window.locator(
      'details',
      { hasText: 'For agents' },
    ).getAttribute('open')).toBeNull()

    await page.keyboard.press('Escape')
    await expect.poll(() => gift({ page }).getAttribute('aria-label')).toBe('What\'s new')
    await expect.poll(async () => (await settings()).whatsNewSeen).toEqual(SEEN_AFTER_PAYLOAD)

    await page.reload()
    await expect.poll(() => gift({ page }).getAttribute('aria-label')).toBe('What\'s new')
    expect(await page.locator('.whats-new-dot').count()).toBe(0)
    await gift({ page }).click()
    await page.locator('.whats-new-window').getByText('A gift shows what changed.')
      .waitFor()
    expect(await page.locator('.whats-new-unread').count()).toBe(0)

    const other = await open({ titanId: (await othrys.titan()).id })
    await expect.poll(() => gift({ page: other }).getAttribute('aria-label')).toBe('What\'s new')
  },
)

test(
  'a change that lands later with an older date and a lower number still shows as new, once',
  async () => {
    await noUpgradeOut()
    await setSettings({ patch: { whatsNewSeen: SEEN_AFTER_PAYLOAD } })
    const late: Changelog = {
      ...payload,
      items: [
        ...payload.items,
        {
          key: '2026-12-21-00000828',
          date: '2026-12-21',
          pr: 828,
          section: 'Fixed',
          fold: false,
          text: 'A change that merged late.',
        },
      ],
    }
    const page = await open({
      titanId: owner.id,
      shown: late,
    })

    await expect.poll(() => gift({ page }).getAttribute('aria-label')).toBe('What\'s new: something new')
    await gift({ page }).click()
    const window = page.locator('.whats-new-window')
    await window.locator(
      '.whats-new-unread',
      { hasText: 'A change that merged late.' },
    ).waitFor()
    expect(await window.locator('.whats-new-unread').count()).toBe(1)
    await page.keyboard.press('Escape')
    await until({
      what: 'the late change to count as shown',
      check: async () => (await settings()).whatsNewSeen.notes.includes('2026-12-21-00000828'),
    })

    await page.reload()
    await expect.poll(() => gift({ page }).getAttribute('aria-label')).toBe('What\'s new')
  },
)

test(
  'the window lists the changes an upgrade would install above the installed ones, with the Upgrade button',
  async () => {
    folder.publish({
      files: {
        'changelog/template.md': noteTemplate(),
        'changelog/next/2026-12-20-901-boards.md': note({ newItem: '- **Boards.** Already installed.' }),
      },
      message: 'installed notes',
    })
    git({
      cwd: folder.install,
      args: [
        'pull',
        '-q',
        '--ff-only',
      ],
    })
    const coming = folder.publish({
      files: {
        'changelog/next/2026-12-21-905-freeze.md': note({ fixed: '- **No more freezes.** The server keeps answering.' }),
        'changelog/0.7.0.md': '# Othrys 0.7.0: keeps answering\n\n[![Film](https://example.com/poster.jpg)](https://youtu.be/G5OY2t8crwQ)\n\n## Fixed\n\n- **No more freezes.** The film is here. (2026-12-21, #906)\n',
        'changelog/posters/G5OY2t8crwQ.svg': readFileSync(
          join(
            REPOSITORY,
            'changelog',
            'posters',
            'G5OY2t8crwQ.svg',
          ),
          'utf8',
        ),
      },
      message: 'pull request #905 from someone/freeze',
      mergePullRequest: true,
    })
    await noUpgradeOut()
    await setSettings({ patch: { upgradeChannel: 'canary' } })
    await until({
      what: 'the upgrade check to read the changes it would install',
      check: () => othrys.home().upgrade?.coming?.items.length,
    })
    const mergedAt = Number(git({
      cwd: folder.install,
      args: [
        'show',
        '-s',
        '--format=%ct',
        coming,
      ],
    }))
    const day = dayUtc({ date: new Date(mergedAt * 1000) })
    expect(othrys.home().upgrade?.coming?.items.map(item => item.date)).toEqual([
      day,
      '2026-12-21',
    ])
    const page = await open({ titanId: owner.id })

    await gift({ page }).click()
    const offer = page.locator('.upgrade-offer')
    await offer.getByText('Upgrading restarts Othrys. Workers stop for a moment and pick up where they were.').waitFor()
    await offer.getByRole(
      'region',
      { name: 'Not installed yet' },
    ).getByText('The server keeps answering.')
      .waitFor()
    await offer.getByRole(
      'link',
      { name: 'Play the film of Othrys 0.7.0' },
    ).waitFor()
    expect(othrys.home().upgrade?.coming?.releases.find(release => release.version === '0.7.0')?.film?.poster).toMatch(/^data:image\/svg\+xml;base64,/)
    expect(await offer.getByText('Already installed.').count()).toBe(0)
    const offerBox = await offer.boundingBox()
    const installedBox = await page.locator('.whats-new-installed').boundingBox()
    expect(offerBox!.y + offerBox!.height).toBeLessThanOrEqual(installedBox!.y)

    await page.keyboard.press('Escape')
    await expect.poll(() => gift({ page }).getAttribute('aria-label')).toBe('What\'s new')

    const recheck = async () => {
      const before = othrys.home().upgrade?.checkedAt
      await setSettings({ patch: { upgradeChannel: 'stable' } })
      await until({
        what: 'the stable switch to clear the upgrade status',
        check: () => !othrys.home().upgrade,
      })
      await setSettings({ patch: { upgradeChannel: 'canary' } })
      await until({
        what: 'a new upgrade check with its changes',
        check: () => {
          const status = othrys.home().upgrade

          return status?.coming && status.checkedAt !== before
        },
      })
    }

    await recheck()
    expect(await gift({ page }).getAttribute('aria-label')).toBe('What\'s new')

    folder.publish({
      files: { 'changelog/next/2026-12-19-830-late.md': note({ fixed: '- **Late fix.** Merged after the others.' }) },
      message: 'a later note',
    })
    await recheck()
    await expect.poll(() => gift({ page }).getAttribute('aria-label')).toBe('What\'s new: something new')
  },
)

test(
  'opening the window or coming back to the app checks for an upgrade',
  async () => {
    const publishComing = ({
      pr,
      text,
    }: {
      pr: number
      text: string
    }) => folder.publish({
      files: {
        'changelog/template.md': noteTemplate(),
        [`changelog/next/2026-12-23-${pr}-coming.md`]: note({ fixed: `- **Coming.** ${text}` }),
      },
      message: text,
    })
    await noUpgradeOut()
    await setSettings({ patch: { upgradeChannel: 'canary' } })
    await until({
      what: 'the canary switch to check for an upgrade',
      check: () => othrys.home().upgrade,
    })
    const page = await open({ titanId: owner.id })
    await gift({ page }).waitFor()

    publishComing({
      pr: 920,
      text: 'Found when the window opens.',
    })
    clock += AFTER_THE_CHECK_WINDOW
    await gift({ page }).click()
    await until({
      what: 'opening the window to check for an upgrade',
      check: () => othrys.home().upgrade?.coming?.items.some(item => item.text.includes('Found when the window opens.')),
    })
    await page.locator('.upgrade-offer').getByRole(
      'region',
      { name: 'Not installed yet' },
    )
      .getByText('Found when the window opens.')
      .waitFor()
    await page.keyboard.press('Escape')

    publishComing({
      pr: 921,
      text: 'Found when the owner comes back.',
    })
    clock += AFTER_THE_CHECK_WINDOW
    await page.evaluate(() => {
      window.dispatchEvent(new Event('blur'))
      window.dispatchEvent(new Event('focus'))
    })
    await until({
      what: 'coming back to the app to check for an upgrade',
      check: () => othrys.home().upgrade?.coming?.items.some(item => item.text.includes('Found when the owner comes back.')),
    })
  },
)

test(
  'a long list scrolls inside the window, keeping the header and reaching the last link by Tab, on a computer and a phone',
  async () => {
    await noUpgradeOut()
    const long: Changelog = {
      ...payload,
      items: Array.from(
        { length: 40 },
        (
          _,
          index,
        ) => {
          const date = `2026-12-${String(19 - index % 9).padStart(
            2,
            '0',
          )}`

          return {
            key: `${date}-${String(700 + index).padStart(
              8,
              '0',
            )}`,
            date,
            pr: 700 + index,
            section: 'Fixed',
            fold: false,
            text: `**Change ${index}.** A change long enough to wrap onto a second line in the window on a phone.`,
          }
        },
      ).toSorted((
        first,
        second,
      ) => second.key.localeCompare(first.key)),
    }

    for (const viewport of [
      undefined,
      PHONE,
    ]) {
      await setSettings({ patch: { whatsNewSeen: NOTHING_SEEN } })
      const page = await open({
        titanId: owner.id,
        viewport,
        shown: long,
      })
      await gift({ page }).click()
      const window = page.locator('.whats-new-window')
      await window.locator('.whats-new-unread').first()
        .waitFor()
      await window.locator('.dialog-body').evaluate(element => {
        element.scrollTop = element.scrollHeight
      })
      const links = window.locator('.dialog-body a')
      await links.nth(await links.count() - 2).focus()
      await page.keyboard.press('Tab')

      expect(await links.last().evaluate(element => element === document.activeElement)).toBe(true)
      expect(await window.evaluate(element => element.scrollHeight - element.clientHeight)).toBe(0)
      const frame = await window.boundingBox()
      const header = await window.locator('.dialog-head').boundingBox()
      const last = await window.locator('.dialog-body li').last()
        .boundingBox()
      expect(header!.y).toBeGreaterThanOrEqual(frame!.y)
      expect(last!.y + last!.height).toBeLessThanOrEqual(frame!.y + frame!.height)
    }
  },
)

test(
  'words find a change, also in a folded section or by its release, and the window keeps its size',
  async () => {
    await noUpgradeOut()
    const page = await open({ titanId: owner.id })
    await gift({ page }).click()
    const window = page.locator('.whats-new-window')
    const field = window.getByRole(
      'combobox',
      { name: 'Search what\'s new' },
    )
    const changes = window.locator('.dialog-body li:visible')
    await window.getByText('A gift shows what changed.').waitFor()
    const size = await window.boundingBox()

    await field.fill('changed gift')
    await expect.poll(() => changes.count()).toBe(1)
    await window.getByText('You have this').waitFor()
    await field.fill('lazily')
    await window.getByText('Boards load lazily now.').waitFor()
    expect(await window.getByText('You have this').count()).toBe(0)
    await field.fill('0.6.0 faster')
    await window.getByText('Boards open faster.').waitFor()
    await field.fill('zeppelin')
    await window.getByText('Nothing found.').waitFor()
    expect(await window.boundingBox()).toEqual(size)

    await field.press('Escape')
    await window.getByText('A gift shows what changed.').waitFor()
    await field.press('Escape')
    await window.waitFor({ state: 'detached' })
  },
)

test(
  'the list keeps a release together when an unreleased change falls between its items',
  async () => {
    const titan = await othrys.titan()
    const page = await open({
      titanId: titan.id,
      shown: {
        ...payload,
        items: [
          {
            key: '2026-12-23-00000911',
            date: '2026-12-23',
            pr: 911,
            section: 'New',
            fold: false,
            text: 'A later released change.',
            release: '0.6.0',
          },
          ...payload.items,
        ],
      },
    })

    await gift({ page }).click()
    await page.getByText('A later released change.').waitFor()
    expect(await page.getByRole(
      'heading',
      { name: 'Othrys 0.6.0: Faster boards' },
    ).count()).toBe(1)
    await page.getByText('Boards open faster.').waitFor()
  },
)

test(
  'the install refuses a seen value that is not a change key',
  async () => {
    expect((await owner.ownerRefused({
      args: [
        'settings',
        'set',
        '--json',
        '{"whatsNewSeen":"soon"}',
      ],
    })).error).toContain('whatsNewSeen')
  },
)

test(
  'release films use a local poster, open YouTube only on a press and keep notes readable when the picture fails',
  async () => {
    await noUpgradeOut()

    for (const viewport of [
      undefined,
      PHONE,
    ]) {
      const page = await open({
        titanId: owner.id,
        viewport,
      })
      const requests: string[] = []
      await page.context().route(
        /youtube|youtu\.be|example\.com/,
        route => {
          requests.push(route.request().url())

          return route.fulfill({
            body: 'Film destination',
            contentType: 'text/html',
          })
        },
      )
      await gift({ page }).click()
      const film = page.getByRole(
        'link',
        { name: 'Play the film of Othrys 0.6.0' },
      )
      await film.waitFor()
      const image = film.locator('img')
      await expect.poll(() => image.evaluate(element => {
        return element instanceof HTMLImageElement ? element.naturalWidth : 0
      }))
        .toBeGreaterThan(0)
      expect(await image.getAttribute('src')).toMatch(/^data:image\/svg\+xml;base64,/)
      expect(requests).toEqual([])
      expect(await page.locator('iframe').count()).toBe(0)
      const frame = await film.boundingBox()
      expect(frame!.width).toBeLessThanOrEqual(viewport?.width ?? 1440)
      const popup = page.waitForEvent('popup')
      await film.click()
      const destination = await popup
      await destination.waitForURL('https://www.youtube.com/watch?v=G5OY2t8crwQ')
      await destination.close()
      await image.evaluate(element => element.dispatchEvent(new Event('error')))
      await expect.poll(() => film.count()).toBe(0)
      await page.getByText('Boards open at once.').waitFor()
      await page.getByText('Boards open faster.').waitFor()
    }
  },
)

test(
  'a release shows a film only when its poster ships, and reads a watch address too',
  () => {
    const release = ({ film }: { film: string }) => `# Othrys 0.5.0: Plain\n\n[![Film](https://example.com/poster.jpg)](${film})\n\n## Fixed\n\n- **Fix.** Done. (2026-12-01, #800)\n`
    const read = ({
      film,
      posters,
    }: {
      film: string
      posters: Record<string, string>
    }) => changelogOf({
      files: {
        'changelog/template.md': noteTemplate(),
        'changelog/0.5.0.md': release({ film }),
        ...posters,
      },
      merged: new Map(),
    })

    const without = read({
      film: 'https://youtu.be/G5OY2t8crwQ',
      posters: {},
    })
    expect(without.releases[0].film).toBeUndefined()
    expect(without.items).toHaveLength(1)

    const watched = read({
      film: 'https://www.youtube.com/watch?v=G5OY2t8crwQ',
      posters: { 'changelog/posters/G5OY2t8crwQ.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>' },
    })
    expect(watched.releases[0].film?.youtube).toBe('G5OY2t8crwQ')
  },
)

test('capture the changelog for review at phone and desktop widths in both themes', async () => {
  const { path: destination, phase } = JSON.parse(readFileSync(join(REPOSITORY, '.films-proof.json'), 'utf8'))
  await noUpgradeOut()
  for (const width of [390, 1440]) {
    for (const theme of ['light', 'dark'] as const) {
      await setSettings({ patch: { theme } })
      const page = await open({ titanId: owner.id, viewport: { width, height: 900 } })
      await page.context().route(/youtube|youtu\.be|example\.com/, route => route.abort())
      await gift({ page }).click()
      const dialog = page.locator('.whats-new-window')
      await dialog.getByText('Boards open faster.').waitFor()
      await page.evaluate(async () => { await document.fonts.ready })
      await page.screenshot({ path: `${destination}/${phase}-${width}-${theme}.png` })
    }
  }
})
