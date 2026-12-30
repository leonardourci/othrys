// Runs for: apps/server/projects, apps/web/src/projects
// Holds: the project window shows what its lock file installs, saves a command typed there, and goes back to the lock file on reset.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, onTestFinished, test } from 'vitest'
import { openTitan } from '../setup/browser/page.ts'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'
import { createProject } from '../setup/projects.ts'
import { columnOf, savedSettings } from '../setup/settings-file.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

test(
  'the install command shows the lock file\'s, takes one typed in its place, and is reset to it',
  async () => {
    const titan = await othrys.titan()
    const path = await createProject({
      titan,
      landing: 'pr',
      name: 'bakery',
    })
    writeFileSync(
      join(
        path,
        'pnpm-lock.yaml',
      ),
      '',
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
    ).click()
    const field = page.getByRole(
      'textbox',
      { name: 'Install command' },
    )
    await until({
      what: 'the lock file\'s command',
      check: async () => await field.getAttribute('placeholder') === 'pnpm install --frozen-lockfile',
    })

    const saved = () => savedSettings().projects[columnOf({ path })!]!.install
    await field.fill('make setup')
    await field.press('Enter')
    await until({
      what: 'the typed command to be saved',
      check: () => saved() === 'make setup',
    })
    await page.reload()
    await page.getByRole(
      'button',
      { name: 'Open bakery' },
    ).click()
    expect(await field.inputValue()).toBe('make setup')

    await page.getByRole(
      'button',
      { name: 'Reset to default (pnpm install --frozen-lockfile)' },
    ).click()
    await page.getByRole(
      'button',
      {
        name: 'Reset',
        exact: true,
      },
    ).click()
    await until({
      what: 'the lock file\'s command to count again',
      check: async () => saved() === undefined && await field.inputValue() === '',
    })
  },
)
