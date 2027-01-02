// Runs for: apps/web/src/app, apps/web/src/shared, apps/web/src/settings, apps/web/src/tasks, apps/web/src/titan
import { beforeAll, beforeEach, expect, test } from 'vitest'
import { startOthrys, type Othrys } from '../setup/othrys.ts'
import { openTitan } from '../setup/browser/page.ts'

let othrys: Othrys
beforeAll(async () => {
  othrys = await startOthrys()
})

beforeEach(() => othrys.restart())

for (const activation of [
  'click',
  'Enter',
  'Space',
] as const) {
  test(
    `a start menu closes on repeated ${activation} and opens again`,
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

      const press = async () => {
        if (activation === 'click') {
          await trigger.click()
        } else {
          await trigger.focus()
          await trigger.press(activation)
        }
      }

      await press()
      await menu.waitFor()
      await press()
      await menu.waitFor({ state: 'hidden' })
      expect(await trigger.getAttribute('aria-expanded')).toBe('false')
      await press()
      await menu.waitFor()
      await page.keyboard.press('Escape')
      await menu.waitFor({ state: 'hidden' })
    },
  )
}

test(
  'the Settings shortcut closes the current Settings page on its second press',
  async () => {
    const titan = await othrys.titan()
    await titan.chat({ text: 'Planning release notes' })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    const shortcut = await page.evaluate(() => /Mac|iPhone|iPad/.test(navigator.platform) ? 'Meta+,' : 'Control+,')
    await page.keyboard.press(shortcut)
    await page.locator('.settings-route').waitFor()
    await page.keyboard.press(shortcut)
    await page.locator('.settings-route').waitFor({ state: 'hidden' })
    expect(new URL(page.url()).pathname).toContain('/titan/')
  },
)

test(
  'the Settings shortcut closes Settings that the Oracle opened with a search query',
  async () => {
    const titan = await othrys.titan()
    await titan.chat({ text: 'Planning release notes' })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    const shortcut = await page.evaluate(() => /Mac|iPhone|iPad/.test(navigator.platform) ? 'Meta+,' : 'Control+,')
    const oracle = page.getByRole(
      'dialog',
      { name: 'Oracle' },
    )
    await page.locator('.oracle-trigger').click()
    await oracle.getByRole(
      'combobox',
      { name: 'Oracle' },
    ).fill('Models')
    await oracle.getByRole(
      'option',
      { name: /Models/ },
    ).first()
      .hover()
    const openSetting = await page.evaluate(() => /Mac|iPhone|iPad/.test(navigator.platform) ? 'Meta+Enter' : 'Control+Enter')
    await page.keyboard.press(openSetting)
    await page.locator('.settings-route').waitFor()
    await page.keyboard.press(shortcut)
    await page.locator('.settings-route').waitFor({ state: 'hidden' })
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
    await page.keyboard.press('Alt+KeyK')
    await schedules.waitFor()
    await page.keyboard.press('Alt+KeyK')
    await schedules.waitFor({ state: 'hidden' })
  },
)
