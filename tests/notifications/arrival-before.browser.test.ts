// Runs for: apps/server/notifications, apps/web/src/notifications
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, test, vi } from 'vitest'
import { othrysHome } from '#store/storage.ts'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'
import { editSettings } from '../setup/settings-file.ts'
import { openTitan } from '../setup/browser/page.ts'
import { browserNotifications } from '../setup/browser/notifications.ts'

vi.mock(
  'web-push',
  async () => ({
    ...await vi.importActual<typeof import('web-push')>('web-push'),
    sendNotification: async () => ({
      statusCode: 201,
      headers: {},
      body: '',
    }),
  }),
)
let othrys: Othrys
beforeAll(async () => {
  othrys = await startOthrys()
  editSettings({
    change: ({ document }) => {
      document.global.allowedHosts = ['othrys.example']
    },
  })
  await until({
    what: 'made-up HTTPS origin allowed',
    check: async () => (await fetch(
      `http://127.0.0.1:${othrys.port()}/`,
      { headers: { origin: 'https://othrys.example' } },
    )).ok,
  })
})

test(
  'capture the previous queued-only test notice on synthetic data',
  async () => {
    const titan = await othrys.titan()
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      beforeLoad: ({ page }) => browserNotifications({
        page,
        port: othrys.port(),
      }),
    })
    await page.goto(`https://othrys.example/titan/${titan.id}/settings/access/`)
    await page.getByRole(
      'switch',
      { name: 'Notifications on this device' },
    ).click()
    const button = page.getByRole(
      'button',
      { name: 'Send a test notice' },
    )
    await until({
      what: 'initial device ready',
      check: () => button.isEnabled(),
    })
    const folder = join(
      othrysHome(),
      'screenshots',
    )
    mkdirSync(
      folder,
      { recursive: true },
    )

    for (const theme of [
      'light',
      'dark',
    ]) {
      editSettings({
        change: ({ document }) => {
          document.global.theme = theme
        },
      })

      for (const width of [
        390,
        1440,
      ]) {
        await page.setViewportSize({
          width,
          height: 900,
        })
        await page.reload()
        await until({
          what: 'restored device ready before its previous-state picture',
          check: () => button.isEnabled(),
        })
        await until({
          what: 'previous-state theme applied',
          check: async () => await page.locator('html').getAttribute('data-theme') === theme,
        })
        await button.click()
        await page.getByRole('status').filter({ hasText: 'Test notice queued. Check this device’s notifications.' })
          .waitFor()
        const fits = await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)
        expect(fits).toBe(true)
        await page.screenshot({
          path: join(
            folder,
            `notifications-before-${width}-${theme}.png`,
          ),
        })
      }
    }
  },
)
