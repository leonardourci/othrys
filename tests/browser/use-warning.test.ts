import { beforeAll, expect, test } from 'vitest'
import { startOthrys, type Othrys } from '../setup/othrys.ts'
import { editSettings } from '../setup/settings-file.ts'
import { openTitan } from './page.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

test(
  'the chat shows the use-list warning with the warning icon',
  async () => {
    const titan = await othrys.titan()
    editSettings({
      change: ({ document }) => {
        document.titans[titan.id].dispatch = { use: ['codex'] }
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
      { hasText: `Titan runs on claude:test, which is outside titans.${titan.id}.dispatch.use` },
    )
    await warning.waitFor()
    expect(await warning.locator('svg.tabler-icon-alert-triangle').count()).toBe(1)
    expect(await warning.locator('svg.tabler-icon-robot').count()).toBe(0)
  },
)
