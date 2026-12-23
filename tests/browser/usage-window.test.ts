import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, expect, onTestFinished, test } from 'vitest'
import { startOthrys, type Othrys } from '../setup/othrys.ts'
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
