// Runs for: apps/server/titan, apps/web/src/chat
import { beforeAll, test } from 'vitest'
import { startOthrys, type Othrys } from '../setup/othrys.ts'
import { editSettings } from '../setup/settings-file.ts'
import { openTitan } from '../setup/browser/page.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

test(
  'the chat says that Titan moved to an account it has',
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
        Object.assign(
          document.titans[titan.id]!,
          {
            name: 'Hades',
            accounts: ['claude:other'],
          },
        )
      },
    })
    await titan.chat({ text: 'Plan the release' })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      engine: 'chromium',
    })
    await page.locator(
      '[data-othrys]',
      { hasText: 'Titan runs on claude:other, because claude:test is not one of Hades’s accounts' },
    ).waitFor()
  },
)
