// Runs for: apps/server/poleis, apps/web/src/chat
import { beforeAll, expect, test } from 'vitest'
import { startOthrys, type Othrys } from '../setup/othrys.ts'
import { editSettings } from '../setup/settings-file.ts'
import { openTitan } from './page.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

test(
  'the chat shows with the warning icon that Titan moved to an account of its polis',
  async () => {
    const titan = await othrys.titan()
    editSettings({
      change: ({ document }) => {
        document.accounts['claude:other'] = {
          provider: 'claude',
          folder: titan.folder({ name: 'other-login' }),
        }
      },
    })
    const settingsPage = await titan.page()
    await settingsPage.send({
      name: 'titan-agent',
      args: [
        JSON.stringify({
          harness: 'claude',
          account: 'claude:test',
        }),
      ],
    })
    settingsPage.close()
    editSettings({
      change: ({ document }) => {
        document.poleis = {
          shared: {
            folders: [],
            accounts: ['claude:other'],
          },
        }
      },
    })
    await titan.chat({ text: 'Plan the release' })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      engine: 'chromium',
    })
    const warning = page.locator(
      '[data-othrys]',
      { hasText: 'Titan runs on claude:other, because claude:test is outside polis shared' },
    )
    await warning.waitFor()
    expect(await warning.locator('svg.tabler-icon-alert-triangle').count()).toBe(1)
    expect(await warning.locator('svg.tabler-icon-robot').count()).toBe(0)
  },
)
