// Runs for: apps/web/src/accounts, apps/web/src/app, apps/web/src/chat, apps/web/src/oracle, apps/web/src/schedules, apps/web/src/shared, apps/web/src/settings, apps/web/src/tasks, apps/web/src/titan
import { beforeAll, beforeEach, expect, test } from 'vitest'
import { startOthrys, type Othrys } from '../setup/othrys.ts'
import { openTitan } from '../setup/browser/page.ts'

let othrys: Othrys
beforeAll(async () => {
  othrys = await startOthrys()
})

beforeEach(() => othrys.restart())

test(
  'a start menu closes on repeated click, Enter and Space and opens again',
  async () => {
    const titan = await othrys.titan()
    await titan.chat({ text: 'Planning release notes' })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    await page.getByRole(
      'button',
      {
        name: 'New task in Ideas',
        exact: true,
      },
    ).click()
    await page.getByRole(
      'textbox',
      {
        name: 'Task title',
        exact: true,
      },
    ).fill('Repeated activation')
    const trigger = page.getByRole(
      'button',
      {
        name: 'More start options',
        exact: true,
      },
    ).first()
    const menu = page.getByRole(
      'menu',
      {
        name: 'Start options',
        exact: true,
      },
    )

    await trigger.click()
    await menu.waitFor()
    await trigger.click()
    await menu.waitFor({ state: 'hidden' })
    expect(await trigger.getAttribute('aria-expanded')).toBe('false')
    await trigger.click()
    await menu.waitFor()
    await page.keyboard.press('Escape')
    await menu.waitFor({ state: 'hidden' })

    await trigger.focus()
    await trigger.press('Enter')
    await menu.waitFor()
    await trigger.focus()
    await trigger.press('Enter')
    await menu.waitFor({ state: 'hidden' })
    expect(await trigger.getAttribute('aria-expanded')).toBe('false')
    await trigger.focus()
    await trigger.press('Enter')
    await menu.waitFor()
    await page.keyboard.press('Escape')
    await menu.waitFor({ state: 'hidden' })

    await trigger.focus()
    await trigger.press('Space')
    await menu.waitFor()
    await trigger.focus()
    await trigger.press('Space')
    await menu.waitFor({ state: 'hidden' })
    expect(await trigger.getAttribute('aria-expanded')).toBe('false')
    await trigger.focus()
    await trigger.press('Space')
    await menu.waitFor()
    await page.keyboard.press('Escape')
    await menu.waitFor({ state: 'hidden' })
  },
)

test(
  'the Settings shortcut closes both directly opened and Oracle-opened Settings',
  async () => {
    const titan = await othrys.titan()
    await titan.chat({ text: 'Planning release notes' })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    const apple = await page.evaluate(() => /Mac|iPhone|iPad/.test(navigator.platform))
    const shortcut = apple ? 'Meta+,' : 'Control+,'
    const openSetting = apple ? 'Meta+Enter' : 'Control+Enter'
    const settings = page.getByRole(
      'region',
      {
        name: 'Settings',
        exact: true,
      },
    )
    await page.getByRole(
      'button',
      {
        name: 'Settings',
        exact: true,
      },
    ).waitFor()
    await page.keyboard.press(shortcut)
    await settings.waitFor()
    await page.keyboard.press(shortcut)
    await settings.waitFor({ state: 'hidden' })
    expect(new URL(page.url()).pathname).toContain('/titan/')

    const oracle = page.getByRole(
      'dialog',
      { name: 'Oracle' },
    )
    await page.getByRole(
      'button',
      {
        name: 'Oracle',
        exact: true,
      },
    ).click()
    await oracle.getByRole(
      'combobox',
      { name: 'Oracle' },
    ).fill('Models')
    await oracle.getByRole(
      'option',
      { name: /Models/ },
    ).first()
      .hover()
    await page.keyboard.press(openSetting)
    await settings.waitFor()
    await page.keyboard.press(shortcut)
    await settings.waitFor({ state: 'hidden' })
  },
)

test(
  'a Select and a Popover close on a repeated press of their opener',
  async () => {
    const titan = await othrys.titan()
    await titan.chat({ text: 'Planning release notes' })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    const workspace = page.locator(`[data-titan-workspace="${titan.id}"]`)
    const popover = workspace.getByRole(
      'button',
      {
        name: 'Add to message',
        exact: true,
      },
    ).first()
    const popoverPanel = page.getByRole(
      'dialog',
      {
        name: 'Add to message',
        exact: true,
      },
    )
    await popover.click()
    await popoverPanel.waitFor()
    await popover.click()
    await popoverPanel.waitFor({ state: 'hidden' })
    await popover.click()
    await popoverPanel.waitFor()
    await page.keyboard.press('Escape')

    await page.getByRole(
      'button',
      {
        name: 'Settings',
        exact: true,
      },
    ).click()
    await page.getByRole(
      'button',
      {
        name: 'Models',
        exact: true,
      },
    ).click()
    await page.getByRole(
      'button',
      {
        name: 'Add account',
        exact: true,
      },
    ).click()
    const select = page.getByRole(
      'combobox',
      {
        name: 'Account provider',
        exact: true,
      },
    )
    const choices = page.getByRole(
      'listbox',
      {
        name: 'Account provider',
        exact: true,
      },
    )
    await select.click()
    await choices.waitFor()
    await select.click()
    await choices.waitFor({ state: 'hidden' })
    await select.click()
    await choices.waitFor()
  },
)

test(
  'a Titan menu closes on a repeated right click and on a left click, and opens again',
  async () => {
    const titan = await othrys.titan()
    await titan.chat({ text: 'Planning release notes' })
    await titan.owner({
      args: [
        'titan',
        'set',
        '--name',
        'Repeated menu',
      ],
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    const head = page.getByRole(
      'button',
      {
        name: /^Repeated menu(?:, stopped)?$/,
        exact: true,
      },
    )
    const bounds = await head.boundingBox()

    if (!bounds) {
      throw new Error('The Titan header must be visible')
    }

    const otherSide = {
      x: 4,
      y: 4,
    }
    const menu = page.getByRole(
      'menu',
      { name: /menu$/ },
    )
    const edge = {
      button: 'right',
      position: {
        x: bounds.width - 4,
        y: 4,
      },
    } as const

    await head.click(edge)
    await menu.waitFor()
    await head.click({
      button: 'right',
      position: otherSide,
    })
    await menu.waitFor({ state: 'hidden' })
    await head.click(edge)
    await menu.waitFor()
    await head.click({ position: otherSide })
    await menu.waitFor({ state: 'hidden' })
  },
)

test(
  'the schedules shortcut closes its window on the next press',
  async () => {
    const titan = await othrys.titan()
    await titan.chat({ text: 'Planning release notes' })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    const schedules = page.getByRole(
      'dialog',
      {
        name: 'Schedules',
        exact: true,
      },
    )
    await page.getByRole(
      'button',
      {
        name: 'Schedules',
        exact: true,
      },
    ).waitFor()
    await page.keyboard.press('Alt+KeyK')
    await schedules.waitFor()
    await page.keyboard.press('Alt+KeyK')
    await schedules.waitFor({ state: 'hidden' })
  },
)
