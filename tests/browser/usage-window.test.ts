import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, expect, onTestFinished, test } from 'vitest'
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
    const form = usage.getByRole(
      'form',
      { name: 'New account' },
    )
    await form.getByLabel('Display name').fill('Spare')
    await form.getByLabel('Existing home folder').fill(folder)
    await form.getByLabel('Existing home folder').blur()
    await form.getByText(`CLAUDE_CONFIG_DIR=${folder} claude auth login`).waitFor()
    await form.getByLabel('Existing home folder').fill(`${folder}/other`)
    await form.getByText(`CLAUDE_CONFIG_DIR=${folder} claude auth login`).waitFor({ state: 'detached' })
    await form.getByLabel('Existing home folder').fill(folder)
    await form.getByRole(
      'button',
      { name: 'Add' },
    ).click()

    await usage.getByRole(
      'button',
      { name: 'Rename Spare' },
    ).click()
    const name = usage.getByLabel('Account name')
    await name.fill('Backup')
    await name.press('Enter')
    await usage.getByRole(
      'button',
      { name: 'Rename Backup' },
    ).waitFor()
    expect(await labels()).toContain('Backup')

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
      { name: 'Rename Backup' },
    ).waitFor({ state: 'detached' })
    expect(await labels()).not.toContain('Backup')
  },
)

test(
  'the usage window marks what each rule picks now or why it cannot start, removes a candidate in place and shows how to sign in',
  async () => {
    const titan = await app.titan()
    const shown = await titan.owner({
      args: [
        'rule',
        'show',
      ],
    })
    await titan.owner({
      args: [
        'rule',
        'apply',
        '--json',
        JSON.stringify({
          version: 1,
          expected: { revision: shown.revision },
          patch: {
            default: [
              {
                harness: 'claude',
                account: 'claude:test',
              },
              {
                harness: 'codex',
                account: 'codex:test',
              },
            ],
            rules: {
              offline: {
                when: 'Only the signed-out Codex account',
                candidates: [{ harness: 'codex' }],
              },
            },
          },
        }),
      ],
    })
    const { accounts } = await titan.owner({
      args: [
        'account',
        'list',
      ],
    }) as { accounts: Record<string, { folder: string }> }
    const codexFolder = accounts['codex:test']!.folder
    const signedOut = join(
      codexFolder,
      'signed-out',
    )
    writeFileSync(
      signedOut,
      '',
    )
    onTestFinished(() => rmSync(
      signedOut,
      { force: true },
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
    await usage.locator('[data-account="codex:test"]').getByText(`CODEX_HOME=${codexFolder} codex login`)
      .waitFor()
    await usage.locator('[data-rule="default"] [data-picked]').waitFor()
    await usage.locator('[data-rule="offline"]').getByText(/^Cannot start now: account codex:test is signed out/)
      .waitFor()

    await usage.getByRole(
      'button',
      { name: 'Remove default candidate 2' },
    ).click()
    await usage.getByRole(
      'group',
      { name: 'Remove default candidate 2' },
    ).getByRole(
      'button',
      { name: 'Remove' },
    )
      .click()

    await until({
      what: 'the default rule saved with one candidate',
      check: async () => (await titan.owner({
        args: [
          'rule',
          'show',
        ],
      })).document.default.length === 1,
    })
  },
)
