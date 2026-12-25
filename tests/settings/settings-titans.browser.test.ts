// Runs for: apps/server/settings, apps/web/src/poleis, apps/web/src/settings
// Holds: Settings keeps its own address through a reload, marks no Titan open, takes old Titan addresses and closes back to the Titan it was opened from. A Titan's window changes only that Titan's settings. Removing a Titan asks first with focus on Cancel and returns to its window when cancelled, names the card whose work has not landed and opens it, and stays in Settings.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Page } from 'playwright-core'
import { beforeAll, expect, test } from 'vitest'
import { loadTitan } from '#store/store.ts'
import { viewFor } from '#preferences/view.ts'
import { pickView } from '#settings/settings.ts'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'
import { savedSettings } from '../setup/settings-file.ts'
import { git } from '../setup/upgrade.ts'
import { openTitan } from '../setup/browser/page.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

const button = ({
  page,
  name,
}: {
  page: Page
  name: string
}) => page.getByRole(
  'button',
  {
    name,
    exact: true,
  },
)

const openTitanWindow = async ({
  page,
  id,
}: {
  page: Page
  id: string
}) => {
  const name = nameOf({ id })
  await page.getByRole(
    'region',
    {
      name: 'Poleis and projects',
      exact: true,
    },
  ).getByRole(
    'button',
    {
      name,
      exact: true,
    },
  )
    .click()
  const dialog = page.getByRole(
    'dialog',
    {
      name,
      exact: true,
    },
  )
  await dialog.waitFor()

  return dialog
}

const nameOf = ({ id }: { id: string }) => othrys.home().titans.find(titan => titan.id === id)!.name

test(
  'Settings has its own address, selects no Titan, and closing it returns to the Titan it was opened from',
  async () => {
    const first = await othrys.titan()
    const second = await othrys.titan()
    const page = await openTitan({
      port: othrys.port(),
      titanId: first.id,
    })
    const root = `http://127.0.0.1:${othrys.port()}`
    const chips = page.getByRole(
      'navigation',
      { name: 'Titan navigation' },
    )
    await chips.locator('[aria-current=page]').waitFor()

    await button({
      page,
      name: 'Settings',
    }).click()
    await page.waitForURL(`${root}/settings/`)
    await chips.locator('[aria-current=page]').waitFor({ state: 'detached' })
    await page.reload()
    await button({
      page,
      name: 'Close Settings',
    }).click()
    await page.waitForURL(`${root}/titan/${first.id}/`)
    await chips.locator('[aria-current=page]').waitFor()

    await page.goto(`${root}/titan/${second.id}/settings/about/`)
    await page.waitForURL(`${root}/settings/about/`)
    await page.getByText(
      'Version and upgrade',
      { exact: true },
    ).waitFor()
    await button({
      page,
      name: 'Close Settings',
    }).click()
    await page.waitForURL(`${root}/titan/${second.id}/`)
  },
)

test(
  'a Titan’s window in Settings changes that Titan’s own settings, and the Layout width changes only the default',
  async () => {
    const opened = await othrys.titan()
    const other = await othrys.titan()
    const page = await openTitan({
      port: othrys.port(),
      titanId: opened.id,
    })
    await page.locator(`[data-titan-workspace="${opened.id}"][data-connected=true]`).waitFor()
    await page.goto(`http://127.0.0.1:${othrys.port()}/settings/titans/`)
    const otherWindow = await openTitanWindow({
      page,
      id: other.id,
    })
    const interval = otherWindow.getByRole(
      'textbox',
      { name: 'Recheck interval' },
    )
    await interval.fill('25')
    await interval.press('Enter')
    await until({
      what: 'the other Titan’s recheck interval to save',
      check: () => savedSettings().titans[other.id]?.reviewMinutes === 25,
    })
    expect(savedSettings().titans[opened.id]?.reviewMinutes).not.toBe(25)

    await page.keyboard.press('Escape')
    await otherWindow.waitFor({ state: 'detached' })
    const openedWindow = await openTitanWindow({
      page,
      id: opened.id,
    })
    const ownWidth = openedWindow.getByRole(
      'textbox',
      { name: 'Chat width' },
    )
    await ownWidth.fill('560')
    await ownWidth.press('Enter')
    const chatWidth = ({ id }: { id: string }) => viewFor({
      state: loadTitan({ titanId: id }).state,
      settings: pickView({ view: othrys.home().settings.settings }),
    }).titanWidth
    await until({
      what: 'the opened Titan’s own chat width to save',
      check: () => chatWidth({ id: opened.id }) === 560,
    })

    await page.goto(`http://127.0.0.1:${othrys.port()}/settings/layout/`)
    const defaultWidth = page.getByRole(
      'textbox',
      { name: 'Default chat width' },
    )
    await defaultWidth.fill('700')
    await defaultWidth.press('Enter')
    await until({
      what: 'the default chat width to save',
      check: () => othrys.home().settings.settings.defaultTitanWidth === 700,
    })
    expect(chatWidth({ id: opened.id })).toBe(560)
    expect(chatWidth({ id: other.id })).toBe(700)

    await other.owner({
      args: [
        'view',
        'set',
        '--json',
        JSON.stringify({ workspace: { chatCollapsed: true } }),
      ],
    })
    expect(chatWidth({ id: other.id })).toBe(700)
    await opened.owner({
      args: [
        'view',
        'set',
        '--json',
        JSON.stringify({ titanWidth: null }),
      ],
    })
    expect(chatWidth({ id: opened.id })).toBe(700)
  },
)

test(
  'removing a Titan asks first, names the card whose work has not landed, and keeps Settings open once it is gone',
  async () => {
    const survivor = await othrys.titan()
    const target = await othrys.titan()
    const folder = target.folder({ name: 'removal' })
    const inFolder = ({
      args,
      cwd = folder,
    }: {
      args: string[]
      cwd?: string
    }) => git({
      cwd,
      args,
    })
    inFolder({
      args: [
        'init',
        '-b',
        'main',
      ],
    })
    inFolder({
      args: [
        'commit',
        '--allow-empty',
        '-m',
        'base',
      ],
    })
    await target.owner({
      args: [
        'project',
        'add',
        folder,
        '--landing',
        'branch',
      ],
    })
    await target.owner({
      args: [
        'task',
        'create',
        '--key',
        'unlanded',
        '--title',
        'Unlanded narwhal',
        '--project',
        folder,
        '--no-start',
      ],
    })
    const copy = (await target.owner({
      args: [
        'task',
        'start',
        'unlanded',
      ],
    })).agent.folder as string
    writeFileSync(
      join(
        copy,
        'work.txt',
      ),
      'not landed yet',
    )

    const name = nameOf({ id: target.id })
    const page = await openTitan({
      port: othrys.port(),
      titanId: target.id,
    })
    await page.locator(`[data-titan-workspace="${target.id}"] [data-task]`).first()
      .waitFor()
    await button({
      page,
      name: 'Settings',
    }).click()
    await page.getByRole(
      'navigation',
      { name: 'Settings sections' },
    ).getByText(
      'Poleis and projects',
      { exact: true },
    )
      .click()
    const removeButton = button({
      page,
      name: `Remove ${name}`,
    }).first()
    const titanWindow = await openTitanWindow({
      page,
      id: target.id,
    })
    await removeButton.click()
    const dialog = page.getByRole(
      'dialog',
      { name: `Remove ${name}?` },
    )
    const cancel = dialog.getByRole(
      'button',
      { name: 'Cancel' },
    )
    await expect.poll(() => cancel.evaluate(element => element === document.activeElement))
      .toBe(true)
    await dialog.getByText('1 open card').waitFor()
    await dialog.getByText(
      'Unlanded narwhal',
      { exact: true },
    ).waitFor()
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'detached' })
    await titanWindow.waitFor()

    await removeButton.click()
    const confirm = dialog.getByRole(
      'button',
      { name: `Remove ${name}` },
    )
    await confirm.click()
    await dialog.getByRole('alert').getByRole(
      'button',
      { name: 'Open Unlanded narwhal' },
    )
      .click()
    await page.getByRole(
      'dialog',
      {
        name: 'Unlanded narwhal',
        exact: true,
      },
    ).waitFor()
    expect(othrys.home().titans.some(titan => titan.id === target.id)).toBe(true)

    inFolder({
      cwd: copy,
      args: [
        'add',
        '.',
      ],
    })
    inFolder({
      cwd: copy,
      args: [
        'commit',
        '-m',
        'work',
      ],
    })
    const head = inFolder({
      cwd: copy,
      args: [
        'rev-parse',
        'HEAD',
      ],
    }).trim()
    inFolder({
      args: [
        'merge',
        '--no-edit',
        head,
      ],
    })
    await button({
      page,
      name: 'Settings',
    }).click()
    await openTitanWindow({
      page,
      id: target.id,
    })
    await removeButton.click()
    await confirm.click()
    await dialog.waitFor({ state: 'detached' })
    await removeButton.waitFor({ state: 'detached' })
    expect(new URL(page.url()).pathname).toMatch(/^\/settings\//)
    await until({
      what: 'the Titan to leave the list',
      check: () => !othrys.home().titans.some(titan => titan.id === target.id),
    })

    await button({
      page,
      name: 'Close Settings',
    }).click()
    await page.locator('[data-titan-workspace][data-active=true][data-connected=true]').waitFor()
    expect(new URL(page.url()).pathname).not.toContain(target.id)
    expect(othrys.home().titans.some(titan => titan.id === survivor.id)).toBe(true)
  },
)
