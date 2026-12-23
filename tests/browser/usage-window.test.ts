import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, expect, onTestFinished, test } from 'vitest'
import { useFakeClock } from '../setup/clock.ts'
import { editSettings, savedSettings } from '../setup/settings-file.ts'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'
import { openTitan } from './page.ts'

let app: Othrys
beforeAll(async () => {
  app = await startOthrys()
})

test(
  'the usage window adds, renames and removes an account in place',
  async () => {
    const titan = await app.titan()
    const folder = mkdtempSync(join(
      tmpdir(),
      'usage-window-',
    ))
    onTestFinished(() => rmSync(
      folder,
      {
        recursive: true,
        force: true,
      },
    ))
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
      viewport: {
        width: 1280,
        height: 900,
      },
      reducedMotion: true,
    })
    const labels = async () => Object.values((await titan.owner({
      args: [
        'account',
        'list',
      ],
    })).accounts as Record<string, { label?: string }>).map(account => account.label)

    await page.getByRole(
      'button',
      { name: 'Usage' },
    ).click()
    const usage = page.getByRole(
      'dialog',
      { name: 'Usage' },
    )
    await usage.getByRole(
      'button',
      { name: 'Add account' },
    ).click()
    const row = usage.getByRole(
      'group',
      { name: 'New account' },
    )
    await row.getByLabel('Account name').fill('Spare')
    await row.getByLabel('Home folder').fill(folder)
    await row.getByText(`CLAUDE_CONFIG_DIR=${folder} claude auth login`).waitFor()
    await row.getByLabel('Home folder').fill(`${folder}/other`)
    await row.getByText(`CLAUDE_CONFIG_DIR=${folder} claude auth login`).waitFor({ state: 'detached' })
    await row.getByLabel('Home folder').fill(folder)
    await row.getByLabel('Home folder').press('Enter')

    await usage.getByRole(
      'button',
      { name: 'Edit Spare' },
    ).click()
    const name = usage.getByLabel('Account name')
    await name.fill('Backup')
    await name.press('Enter')
    await usage.getByRole(
      'button',
      { name: 'Edit Backup' },
    ).waitFor()
    expect(await labels()).toContain('Backup')

    await usage.getByRole(
      'button',
      { name: 'Edit Backup' },
    ).click()
    await usage.getByLabel('Account name').fill('Discarded')
    await usage.getByLabel('Account name').press('Escape')
    await usage.getByRole(
      'button',
      { name: 'Edit Backup' },
    ).waitFor()

    await usage.getByRole(
      'button',
      { name: 'Remove Backup' },
    ).click()
    await usage.getByRole(
      'group',
      { name: 'Remove Backup' },
    ).getByRole(
      'button',
      { name: 'Remove' },
    )
      .click()
    await usage.getByRole(
      'button',
      { name: 'Edit Backup' },
    ).waitFor({ state: 'detached' })
    expect(await labels()).not.toContain('Backup')
  },
)

const levelsDocument = async ({ titan }: { titan: Awaited<ReturnType<Othrys['titan']>> }) => (await titan.owner({
  args: [
    'rule',
    'show',
  ],
})) as {
  revision: number
  document: {
    levels: Record<string, {
      effort: string
      models: {
        harness: string
        account?: string
      }[]
    }>
  }
}

const applyLevels = async ({
  titan,
  levels,
}: {
  titan: Awaited<ReturnType<Othrys['titan']>>
  levels: Record<string, unknown>
}) => {
  const shown = await levelsDocument({ titan })
  await titan.owner({
    args: [
      'rule',
      'apply',
      '--json',
      JSON.stringify({
        version: 1,
        expected: { revision: shown.revision },
        patch: { levels },
      }),
    ],
  })
}

test(
  'the usage window checks the model each level starts now, says why a level cannot start, and edits a level in place without undoing another window',
  async () => {
    const titan = await app.titan()
    await applyLevels({
      titan,
      levels: {
        hard: {
          models: [
            {
              harness: 'claude',
              account: 'claude:test',
            },
            { harness: 'claude' },
          ],
        },
        simple: { models: [{ harness: 'codex' }] },
        medium: null,
      },
    })
    const { accounts } = await titan.owner({
      args: [
        'account',
        'list',
      ],
    }) as { accounts: Record<string, { folder: string }> }
    const codexFolder = accounts['codex:test']!.folder
    const away = `${codexFolder}-away`
    renameSync(
      codexFolder,
      away,
    )
    onTestFinished(() => renameSync(
      away,
      codexFolder,
    ))
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
      viewport: {
        width: 1280,
        height: 900,
      },
      reducedMotion: true,
    })

    await page.getByRole(
      'button',
      { name: 'Usage' },
    ).click()
    const usage = page.getByRole(
      'dialog',
      { name: 'Usage' },
    )
    const hard = usage.locator('[data-level="hard"]')
    await usage.locator('[data-account="codex:test"]').getByText(`CODEX_HOME=${codexFolder} codex login`)
      .waitFor()
    await hard.locator('.model-chip').first()
      .and(hard.locator('[data-now]'))
      .waitFor()
    await usage.locator('[data-level="simple"]').getByText(/^Can't start now: .*codex:test/)
      .waitFor()

    await applyLevels({
      titan,
      levels: { premium: { effort: 'high' } },
    })
    await hard.getByRole(
      'button',
      { name: 'Remove default model on claude:test' },
    ).nth(1)
      .click()
    await until({
      what: 'hard saved with one model while premium kept the other window\'s effort',
      check: async () => {
        const { document } = await levelsDocument({ titan })

        return document.levels.hard!.models.length === 1 && document.levels.premium!.effort === 'high'
      },
    })

    await hard.getByRole(
      'button',
      { name: /^default model on claude:test: account, levels and order/ },
    ).first()
      .click()
    await page.getByRole(
      'button',
      { name: /^Level simple/ },
    ).click()
    await until({
      what: 'the model added to simple from its menu',
      check: async () => (await levelsDocument({ titan })).document.levels.simple?.models.some(model => model.account === 'claude:test') === true,
    })

    const medium = usage.locator('[data-level="medium"]')
    await medium.getByText('Othrys defaults').waitFor()
    await medium.getByRole(
      'button',
      { name: /^Remove opus on claude:test/ },
    ).click()
    await until({
      what: 'medium written into settings without the removed default',
      check: async () => {
        const models = (await levelsDocument({ titan })).document.levels.medium!.models

        return models.length === 1 && models[0]!.harness === 'codex'
      },
    })
  },
)

test(
  'a rate-limited account says when Othrys checks it again, with the day only when it is not today',
  async () => {
    const now = '2026-12-23T15:00:00Z'
    const clock = useFakeClock({
      now,
      dateOnly: true,
    })
    const titan = await app.titan()
    const { accounts } = await titan.owner({
      args: [
        'account',
        'list',
      ],
    }) as { accounts: Record<string, { folder: string }> }
    const limited = join(
      accounts['claude:test']!.folder,
      'rate-limited',
    )
    const limitUntil = ({ minutes }: { minutes: number }) => writeFileSync(
      limited,
      new Date(new Date(now).getTime() + minutes * 60_000).toISOString(),
    )
    onTestFinished(() => rmSync(
      limited,
      { force: true },
    ))
    limitUntil({ minutes: 1 })
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
      reducedMotion: true,
    })
    onTestFinished(() => page.close())
    await page.clock.setFixedTime(new Date(now))

    await page.getByRole(
      'button',
      { name: 'Usage' },
    ).click()
    const usage = page.getByRole(
      'dialog',
      { name: 'Usage' },
    )
    const claude = usage.locator('[data-account="claude:test"]')
    await usage.getByRole(
      'button',
      { name: 'Read accounts again' },
    ).click()
    await claude.getByText(/^Checks again at \d/).waitFor()

    clock.set({ at: '2026-12-23T15:02:00Z' })
    limitUntil({ minutes: 2 * 24 * 60 })
    await usage.getByRole(
      'button',
      { name: 'Read accounts again' },
    ).click()
    await claude.getByText(/^Checks again \S+ at \d/).waitFor()
  },
)

test(
  'a model chip with no fixed account names its provider\'s accounts in the order the server gives the polis, with the old worker orders gone',
  async () => {
    const titan = await app.titan()
    const previous = savedSettings()
    onTestFinished(() => editSettings({
      change: ({ document }) => {
        document.accounts = previous.accounts
        document.dispatch = previous.dispatch
        document.poleis = previous.poleis
        document.titans = previous.titans
      },
    }))
    const workLogin = mkdtempSync(join(
      tmpdir(),
      'usage-window-work-',
    ))
    onTestFinished(() => rmSync(
      workLogin,
      {
        recursive: true,
        force: true,
      },
    ))
    editSettings({
      change: ({ document }) => {
        document.accounts['claude:work'] = {
          provider: 'claude',
          folder: workLogin,
        }
        document.poleis = {
          personal: {
            folders: [titan.folder({ name: 'personal' })],
            accounts: [
              'claude:work',
              'claude:test',
              'codex:test',
            ],
          },
        }
        document.titans[titan.id]!.polis = 'personal'
        const older = document.dispatch as Partial<typeof document.dispatch>
        delete older.workers
        delete older.projects
        document.dispatch.levels = {
          ...document.dispatch.levels,
          hard: {
            effort: 'medium',
            models: [{ harness: 'claude' }],
          },
        }
      },
    })
    // The server's own order: the Titan's running account or the main account first, then the rest of the polis.
    const listed = await titan.owner({
      args: [
        'rule',
        'list',
      ],
    }) as {
      accounts: Record<string, { provider: string }>
      polis?: { accounts?: string[] }
    }
    const claudes = (listed.polis?.accounts ?? []).filter(name => listed.accounts[name]?.provider === 'claude')
    expect(claudes.toSorted()).toEqual([
      'claude:test',
      'claude:work',
    ])
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
      reducedMotion: true,
    })
    onTestFinished(() => page.close())

    await page.getByRole(
      'button',
      { name: 'Usage' },
    ).click()
    await page.getByRole(
      'dialog',
      { name: 'Usage' },
    ).locator('[data-level="hard"]')
      .getByRole(
        'button',
        {
          name: `default model on ${claudes[0]}: account, levels and order. Runs on ${claudes.join(', then ')}`,
          exact: true,
        },
      )
      .waitFor()
  },
)
