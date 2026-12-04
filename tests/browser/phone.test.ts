import type { Locator, Page } from 'playwright-core'
import { beforeAll, expect, test } from 'vitest'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'
import { columnOf } from '../setup/settings-file.ts'
import { openTitan } from './page.ts'

const PHONE = {
  width: 390,
  height: 844,
}
const ENGINES = [
  'chromium',
  'webkit',
] as const

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

async function titanWithTasks({ project }: { project: string }) {
  const titan = await othrys.titan()
  const folder = titan.folder({ name: project })
  await titan.owner({
    args: [
      'project',
      'add',
      folder,
    ],
  })

  for (const key of [
    `${project}-first`,
    `${project}-second`,
  ]) {
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        key,
        '--title',
        key,
        '--project',
        folder,
      ],
    })
  }

  return {
    titan,
    folder,
  }
}

const box = ({ target }: { target: Locator }) => target.evaluate(element => {
  const {
    left,
    top,
    width,
    height,
  } = element.getBoundingClientRect()

  return {
    left,
    top,
    width,
    height,
  }
})

const sideways = ({ page }: { page: Page }) => page.evaluate(() => ({
  page: document.documentElement.scrollWidth - innerWidth,
  scrollers: [...document.querySelectorAll('*')].filter(element => {
    const overflow = getComputedStyle(element).overflowX

    return (overflow === 'auto' || overflow === 'scroll') && element.scrollWidth > element.clientWidth + 1
  }).length,
}))

for (const engine of ENGINES) {
  test(
    `${engine} phone: the chat fills the screen under the top bar, nothing scrolls sideways, and the sheet reaches each project full screen, even with folds saved on a wide screen`,
    async () => {
      const {
        titan,
        folder,
      } = await titanWithTasks({ project: `orbit-${engine}` })
      await titan.owner({
        args: [
          'view',
          'set',
          '--json',
          JSON.stringify({
            workspace: {
              collapsed: true,
              chatCollapsed: true,
              foldedProjects: { [columnOf({ path: folder })!]: true },
            },
          }),
        ],
      })
      const page = await openTitan({
        port: othrys.port(),
        titanId: titan.id,
        engine,
        viewport: PHONE,
        touch: true,
      })
      const workspace = page.locator(`[data-titan-workspace="${titan.id}"]`)
      const header = page.locator('header[aria-label="Othrys navigation"]')
      const messages = workspace.locator('.chat-messages')
      await messages.waitFor()
      const bar = await box({ target: header })

      await until({
        what: 'the message list to start under the top bar and span the screen',
        check: async () => {
          const list = await box({ target: messages })

          return list.top === bar.top + bar.height && list.left === 0 && list.width === PHONE.width
        },
      })
      await expect(workspace.locator('.titan-head').isVisible()).resolves.toBe(false)
      await expect(sideways({ page })).resolves.toEqual({
        page: 0,
        scrollers: 0,
      })

      await header.getByRole(
        'button',
        { name: 'Open navigation' },
      ).tap()
      const sheet = page.getByRole(
        'dialog',
        { name: 'Navigation' },
      )
      await sheet.getByRole(
        'button',
        { name: new RegExp(`^orbit-${engine}`) },
      ).tap()
      const column = workspace.locator(`[data-column="${columnOf({ path: folder })}"]`)
      await until({
        what: 'the project to fill the screen',
        check: async () => {
          const shown = await box({ target: column })

          return shown.left === 0 && shown.width === PHONE.width
        },
      })
      await expect(sideways({ page })).resolves.toEqual({
        page: 0,
        scrollers: 0,
      })
      await expect(column.getByRole(
        'heading',
        {
          name: `orbit-${engine}`,
          exact: true,
        },
      ).isVisible()).resolves.toBe(true)

      await header.getByRole(
        'button',
        { name: 'Open navigation' },
      ).tap()
      await sheet.getByRole(
        'button',
        { name: 'Chat' },
      ).tap()
      await until({
        what: 'the chat to come back',
        check: async () => (await box({ target: messages })).left === 0,
      })
    },
  )
}
