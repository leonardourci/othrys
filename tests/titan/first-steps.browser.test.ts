// Runs for: apps/server/accounts, apps/web/src/accounts, apps/web/src/projects, apps/web/src/titan
// Holds: the first steps on a board without tasks: signing in, a project and a message, each leading to its place and going once it is done; "Add project" at the end of the board only while that step does not stand there; no steps once there is a task; and on a phone the steps at the start of the chat.
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, beforeEach, expect, onTestFinished, test } from 'vitest'
import type { Page } from 'playwright-core'
import { startOthrys, type Othrys } from '../setup/othrys.ts'
import { savedSettings } from '../setup/settings-file.ts'
import { forgetQuota } from '../setup/quota.ts'
import { openTitan } from '../setup/browser/page.ts'

const PHONE = {
  width: 390,
  height: 844,
}
const SIGN_IN = 'Sign in to Claude Code or Codex'
const ADD_PROJECT = 'Add your first project'
const WRITE = 'Write your first message'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

const signedOutFiles = () => Object.values(savedSettings().accounts).map(({ folder }) => join(
  folder!,
  'signed-out',
))

const signIn = () => {
  for (const file of signedOutFiles()) {
    rmSync(
      file,
      { force: true },
    )
  }
}

beforeEach(async () => {
  for (const file of signedOutFiles()) {
    writeFileSync(
      file,
      '',
    )
  }

  await forgetQuota()
  onTestFinished(async () => {
    signIn()
    await forgetQuota()
  })
})

const list = ({ page }: { page: Page }) => page.getByRole(
  'list',
  { name: 'First steps' },
)

const steps = ({ page }: { page: Page }) => expect.poll(() => list({ page }).locator('li:not([inert])')
  .allTextContents())

test(
  'an empty board leads a new person through signing in, a project and a message, and each step goes once it is done',
  async () => {
    const titan = await othrys.titan()
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    onTestFinished(() => page.close())
    const press = ({ name }: { name: string }) => page.getByRole(
      'button',
      {
        name,
        exact: true,
      },
    ).click()
    const boardLink = page.getByRole(
      'button',
      {
        name: 'Add project',
        exact: true,
      },
    )
    await steps({ page }).toEqual([
      SIGN_IN,
      ADD_PROJECT,
      WRITE,
    ])
    expect(await boardLink.count()).toBe(0)

    await press({ name: SIGN_IN })
    const usage = page.getByRole(
      'dialog',
      { name: 'Usage' },
    )
    await usage.getByText(/claude auth login$/).waitFor()
    await page.keyboard.press('Escape')
    await usage.waitFor({ state: 'detached' })
    signIn()
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await steps({ page }).toEqual([
      ADD_PROJECT,
      WRITE,
    ])

    await press({ name: ADD_PROJECT })
    const folders = page.getByRole(
      'dialog',
      { name: 'Add project' },
    )
    await folders.waitFor()
    await page.keyboard.press('Escape')
    await folders.waitFor({ state: 'detached' })
    await titan.owner({
      args: [
        'project',
        'add',
        titan.folder({ name: 'shop' }),
      ],
    })
    await steps({ page }).toEqual([WRITE])
    await boardLink.waitFor()

    await press({ name: WRITE })
    await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('Reply to Titan')
    await page.keyboard.type('Have a look around')
    await page.keyboard.press('Enter')
    await steps({ page }).toEqual([])

    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'first',
        '--title',
        'First task',
      ],
    })
    await list({ page }).waitFor({ state: 'detached' })
  },
)

test(
  'on a phone the first steps stand at the start of the chat',
  async () => {
    signIn()
    const titan = await othrys.titan()
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport: PHONE,
      touch: true,
    })
    onTestFinished(() => page.close())
    const chat = page.getByRole(
      'region',
      { name: 'Titan conversation' },
    )
    await chat.getByRole(
      'list',
      { name: 'First steps' },
    ).waitFor()
    await steps({ page }).toEqual([
      ADD_PROJECT,
      WRITE,
    ])
    expect(await list({ page }).count()).toBe(1)
    expect(await page.getByText('What are we working on?').count()).toBe(0)
  },
)
