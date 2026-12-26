// Runs for: apps/server/workers, apps/web/src/accounts, apps/web/src/agents, apps/web/src/chat, apps/web/src/settings
import { beforeAll, expect, test } from 'vitest'
import { startOthrys, type Othrys } from '../setup/othrys.ts'
import { openTitan } from './page.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

test(
  'agent pickers keep the icons of their options before a model catalog is available',
  async () => {
    othrys.claude.models.failure = 'Catalog unavailable'
    const titan = await othrys.titan()
    const socket = await titan.page()
    await socket.send({
      name: 'titan-agent',
      args: [JSON.stringify({ harness: 'claude' })],
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      engine: 'chromium',
    })
    const workspace = page.locator('[data-titan-workspace][data-active=true]')
    const effort = workspace.getByRole(
      'combobox',
      {
        name: 'Effort',
        exact: true,
      },
    )
    await effort.waitFor()
    await effort.locator('[data-icon="effort-high"]').waitFor()

    othrys.claude.models.failure = undefined
    await socket.send({
      name: 'titan-agent',
      args: [
        JSON.stringify({
          harness: 'claude',
          model: 'opus',
          effort: 'xhigh',
        }),
      ],
    })
    socket.close()
    await page.reload()
    await workspace.locator('[data-icon="effort-xhigh"]').waitFor()
    await page.setViewportSize({
      width: 390,
      height: 900,
    })
    expect(await workspace.getByRole(
      'combobox',
      {
        name: 'Permissions',
        exact: true,
      },
    ).count()).toBe(0)
  },
)
