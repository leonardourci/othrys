import { beforeAll, expect, test } from 'vitest'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'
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
    const mode = workspace.getByRole(
      'combobox',
      {
        name: 'Permissions',
        exact: true,
      },
    )
    await effort.waitFor()
    await effort.locator('[data-icon="effort-high"]').waitFor()
    expect(await mode.locator('.tabler-icon-message-question').count()).toBe(1)

    othrys.claude.models.failure = undefined
    await socket.send({
      name: 'titan-agent',
      args: [
        JSON.stringify({
          harness: 'claude',
          model: 'opus',
          effort: 'xhigh',
          mode: 'bypassPermissions',
        }),
      ],
    })
    socket.close()
    await page.reload()
    await workspace.locator('[data-icon="effort-xhigh"]').waitFor()
    expect(await mode.locator('.tabler-icon-lock-open').count()).toBe(1)
    await page.setViewportSize({
      width: 390,
      height: 900,
    })
    const folded = workspace.locator('.agent-settings-menu > button')
    await folded.waitFor()
    await folded.click()
    const settings = page.getByRole(
      'listbox',
      {
        name: 'Settings',
        exact: true,
      },
    )
    const permissions = settings.getByRole(
      'option',
      {
        name: 'Mode: Bypass permissions',
        exact: true,
      },
    )
    await permissions.waitFor()
    expect(await permissions.locator('.tabler-icon-lock-open').count()).toBe(1)
    await permissions.getByRole('button').click()
    await until({
      what: 'the selected permission icon in the mode menu',
      check: async () => await page.getByRole(
        'listbox',
        {
          name: 'Mode',
          exact: true,
        },
      ).getByRole(
        'option',
        {
          name: 'Bypass permissions',
          exact: true,
        },
      )
        .locator('.tabler-icon-lock-open')
        .count() === 1,
    })
  },
)
