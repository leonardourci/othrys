// Runs for: apps/server/titan, apps/web/src/chat, apps/web/src/shared/time.ts, apps/web/src/titan
import { beforeAll, expect, test } from 'vitest'
import { loadTitan } from '#store/store.ts'
import { agentCli, startOthrys, type Othrys } from '../setup/othrys.ts'
import { openTitan } from '../setup/browser/page.ts'

let app: Othrys
beforeAll(async () => {
  app = await startOthrys()
})

test(
  'when Titan moves itself, the picker follows at once and the chat says until when in the time of the device',
  async () => {
    const titan = await app.titan()
    const words = 'use the smaller effort until six'
    const session = await titan.chat({ text: words })
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
      timezone: 'America/Sao_Paulo',
      beforeLoad: async ({ page }) => {
        await page.clock.setFixedTime(new Date('2098-12-31T15:00:00Z'))
      },
    })
    const workspace = page.locator(`[data-titan-workspace="${titan.id}"]`)
    const settings = workspace.getByRole(
      'button',
      { name: /^Titan agent settings:/ },
    )
    await settings.waitFor()
    expect(await settings.getAttribute('aria-label')).not.toMatch(/Effort low/i)

    const lent = await agentCli({
      titan,
      session,
      args: [
        'titan',
        'agent',
        '--model',
        'opus',
        '--effort',
        'low',
        '--until',
        '2099-01-01T21:00:00Z',
        '--ask',
        words,
        '--message',
        loadTitan({ titanId: titan.id }).state.titanMessages!
          .find(message => message.text === words)!.id,
      ],
    })
    expect(lent.status).toBe(0)
    await expect.poll(() => settings.getAttribute('aria-label')).toMatch(/Effort low/i)
    await workspace.getByRole(
      'separator',
      { name: /claude:test \(Claude Opus .+, low\).+until Thursday 6:00 PM.+use the smaller effort until six/ },
    ).waitFor()
  },
)
