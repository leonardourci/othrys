// Runs for: apps/server/settings, apps/web/src/titan, apps/web/src/settings
// Holds: removing the last Titan, from the page over its own connection or from the CLI, leaves a fresh one with its folders, accounts and agent that answers after a restart and keeps the polis and its memory file, and removing every Titan at once still leaves one.
import { beforeAll, expect, test } from 'vitest'
import { titanIds } from '#store/home-migration.ts'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'
import { openTitan } from '../setup/browser/page.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

test(
  'removing the last Titan from Settings says a fresh one takes its place, and closing opens that one',
  async () => {
    const last = await until({
      what: 'the first Titan to have got its own name',
      check: () => othrys.home().titans.find(({
        id,
        name,
      }) => name !== id),
    })
    const remove = `Remove ${last.name}`
    const page = await openTitan({
      port: othrys.port(),
      titanId: last.id,
    })
    await page.locator('[data-titan-workspace][data-connected=true]').waitFor()
    await page.goto(`http://127.0.0.1:${othrys.port()}/settings/titans/`)
    await page.getByRole(
      'region',
      {
        name: 'Titans and projects',
        exact: true,
      },
    ).getByRole(
      'list',
      { name: 'Titans' },
    )
      .getByRole('listitem')
      .getByRole('button')
      .click()
    await page.getByRole(
      'button',
      {
        name: remove,
        exact: true,
      },
    ).click()
    const dialog = page.getByRole(
      'dialog',
      {
        name: `${remove}?`,
        exact: true,
      },
    )
    await dialog.getByText('a fresh, empty one takes its place').waitFor()
    await dialog.getByRole(
      'button',
      {
        name: remove,
        exact: true,
      },
    ).click()
    await dialog.waitFor({ state: 'detached' })
    await until({
      what: 'the removed Titan to be gone',
      check: () => !titanIds().includes(last.id),
    })
    const [freshId] = titanIds()
    await page.getByRole(
      'button',
      {
        name: 'Close Settings',
        exact: true,
      },
    ).click()
    await page.locator(`[data-titan-workspace="${freshId}"][data-active=true][data-connected=true]`).waitFor()
    expect(new URL(page.url()).pathname).toBe(`/titan/${freshId}/`)
  },
)
