// Runs for: apps/web/src/app, apps/web/src/shared, apps/web/src/settings, apps/web/src/tasks, apps/web/src/titan
import { beforeAll, expect, test } from 'vitest'
import { startOthrys, type Othrys } from '../setup/othrys.ts'
import { openTitan } from '../setup/browser/page.ts'

let othrys: Othrys
beforeAll(async () => {
  othrys = await startOthrys()
})

for (const activation of [
  'click',
  'Enter',
  'Space',
] as const) {
  test(
    `a start menu closes on repeated ${activation} and opens again`,
    async () => {
      const titan = await othrys.titan()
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
  'the schedules shortcut closes its window on the next press',
  async () => {
    const titan = await othrys.titan()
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
