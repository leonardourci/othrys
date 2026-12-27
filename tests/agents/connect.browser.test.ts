// Runs for: apps/server/agents, apps/server/setup, apps/web/src/setup, apps/web/src/accounts, apps/web/src/agents
import { beforeAll, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import * as discovery from '#setup/found.ts'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'
import { editSettings, savedSettings } from '../setup/settings-file.ts'
import { restartUnsavedHomeWithOnly, writeAcpProgram } from '../setup/agent-programs.ts'
import { openTitan } from '../setup/browser/page.ts'
import { loginClis } from '../setup/login-clis.ts'

let othrys: Othrys
beforeAll(async () => {
  othrys = await startOthrys()
})
beforeEach(() => {
  const saved = savedSettings()
  onTestFinished(() => editSettings({
    change: ({ document }) => Object.assign(
      document,
      saved,
    ),
  }))
})

async function open({
  flags = [],
  failFirstDiscovery = false,
}: {
  flags?: string[]
  failFirstDiscovery?: boolean
} = {}) {
  await restartUnsavedHomeWithOnly({
    othrys,
    agents: {},
  })
  writeAcpProgram({
    command: 'opencode',
    flags,
  })
  editSettings({
    change: ({ document }) => {
      document.projects = {}
    },
  })
  const titan = await othrys.titan()

  if (failFirstDiscovery) {
    const failed = vi.spyOn(
      discovery,
      'foundHere',
    ).mockRejectedValueOnce(new Error('Temporary discovery failure'))
    onTestFinished(() => failed.mockRestore())
  }

  const page = await openTitan({
    port: othrys.port(),
    titanId: titan.id,
    viewport: {
      width: 1280,
      height: 900,
    },
  })
  onTestFinished(() => page.close())

  return {
    titan,
    page,
    workspace: page.locator(`[data-titan-workspace="${titan.id}"]`),
  }
}

test(
  'the first page connects a found agent in place, labels sign-in unknown, and sends it the first message',
  async () => {
    const {
      page,
      workspace,
    } = await open()
    const firstPage = workspace.getByRole(
      'region',
      { name: 'This computer' },
    )
    const row = firstPage.getByRole('listitem').filter({ hasText: 'OpenCode' })
    await row.getByRole(
      'button',
      { name: 'Connect: OpenCode' },
    ).waitFor()
    await row.getByText(
      'Sign-in unknown',
      { exact: true },
    ).waitFor()
    const original = await row.elementHandle()
    await row.getByRole(
      'button',
      { name: 'Connect: OpenCode' },
    ).click()
    await until({
      what: 'the first-page Connect to finish',
      check: async () => await row.getByRole(
        'button',
        { name: 'Connect: OpenCode' },
      ).count() === 0,
    })
    expect(await original!.evaluate(element => element.isConnected)).toBe(true)
    expect(await row.getByText(
      'Ready',
      { exact: true },
    ).count()).toBe(0)
    expect(savedSettings().global.agents.opencode?.transport).toBe('acp')
    const composer = workspace.getByRole(
      'textbox',
      {
        name: 'Reply to Titan',
        exact: true,
      },
    )
    await composer.fill('Hello from the first page')
    await composer.press('Enter')
    await workspace.getByText(
      'ACP reply: Hello from the first page',
      { exact: true },
    ).waitFor()
    await page.reload()
    await workspace.getByText(
      'ACP reply: Hello from the first page',
      { exact: true },
    ).waitFor()
  },
)

test(
  'a failed first discovery retries, and native account edits and removals use current membership without replacing the editor',
  async () => {
    const {
      titan,
      page,
      workspace,
    } = await open({ failFirstDiscovery: true })
    await workspace.getByRole(
      'region',
      { name: 'This computer' },
    ).getByRole(
      'button',
      { name: 'Connect: OpenCode' },
    )
      .waitFor()
    const folder = join(
      process.env.HOME!,
      'extra-login',
    )
    mkdirSync(
      folder,
      { recursive: true },
    )
    writeFileSync(
      join(
        folder,
        'signed-out',
      ),
      '',
    )
    loginClis()
    await titan.owner({
      args: [
        'account',
        'set',
        'codex:extra',
        '--provider',
        'codex',
        '--folder',
        folder,
        '--label',
        'Extra',
      ],
    })
    await page.goto(`http://127.0.0.1:${othrys.port()}/titan/${titan.id}/settings/models/`)
    const accounts = page.locator('#settings-models').getByRole(
      'region',
      {
        name: 'Accounts',
        exact: true,
      },
    )
    const row = accounts.locator('[data-account="codex:extra"]')
    await row.getByRole(
      'button',
      { name: 'Edit Extra' },
    ).click()
    const original = await row.elementHandle()
    await row.getByRole(
      'textbox',
      { name: 'Account name' },
    ).fill('Renamed')
    await row.getByRole(
      'textbox',
      { name: 'Account name' },
    ).press('Enter')
    await row.getByRole(
      'button',
      { name: 'Edit Renamed' },
    ).waitFor()
    expect(await original!.evaluate(element => element.isConnected)).toBe(true)
    const signIn = row.locator('code').filter({ hasText: folder })
    await signIn.waitFor()
    const oldCommand = await signIn.textContent()
    const nextFolder = `${folder}-new`
    mkdirSync(nextFolder)
    writeFileSync(
      join(
        nextFolder,
        'signed-out',
      ),
      '',
    )
    let release!: () => void
    const held = new Promise<void>(resolve => {
      release = resolve
    })
    const foundHere = discovery.foundHere
    let looking = false
    const delayed = vi.spyOn(
      discovery,
      'foundHere',
    ).mockImplementation(async () => {
      looking = true
      await held

      return foundHere()
    })
    onTestFinished(() => {
      release()
      delayed.mockRestore()
    })
    await titan.owner({
      args: [
        'account',
        'set',
        'codex:extra',
        '--provider',
        'codex',
        '--folder',
        nextFolder,
      ],
    })
    await until({
      what: 'discovery to wait on the changed login folder',
      check: () => looking,
    })
    expect(await row.locator('code').filter({ hasText: oldCommand! })
      .count()).toBe(0)
    expect(await original!.evaluate(element => element.isConnected)).toBe(true)
    release()
    await row.locator('code').filter({ hasText: nextFolder })
      .waitFor()
    delayed.mockRestore()
    await titan.owner({
      args: [
        'account',
        'remove',
        'codex:extra',
      ],
    })
    await row.waitFor({ state: 'detached' })
    await page.reload()
    expect(await accounts.locator('[data-account="codex:extra"]').count()).toBe(0)
  },
)

test(
  'Settings retries a refused connection in place, keeps its account once connected, and names it in the model picker',
  async () => {
    const {
      titan,
      page,
      workspace,
    } = await open({ flags: ['--v2'] })
    await page.goto(`http://127.0.0.1:${othrys.port()}/titan/${titan.id}/settings/models/`)
    const accounts = page.locator('#settings-models').getByRole(
      'region',
      {
        name: 'Accounts',
        exact: true,
      },
    )
    const candidate = accounts.locator('[data-account="opencode"]')
    await candidate.getByRole(
      'button',
      { name: 'Connect: OpenCode' },
    ).waitFor()
    const original = await candidate.elementHandle()
    await candidate.getByRole(
      'button',
      { name: 'Connect: OpenCode' },
    ).click()
    await candidate.getByRole('alert').filter({ hasText: 'ACP protocol 2 is unsupported' })
      .waitFor()
    expect(savedSettings().global.agents.opencode).toBeUndefined()
    writeAcpProgram({ command: 'opencode' })
    await candidate.getByRole(
      'button',
      { name: 'Connect: OpenCode' },
    ).click()
    const connected = accounts.locator('[data-account="agent:opencode"]')
    await connected.getByText(
      'Connected',
      { exact: true },
    ).waitFor()
    expect(await original!.evaluate(element => element.matches('[data-account="agent:opencode"]'))).toBe(true)
    await connected.getByText(
      'Sign-in unknown',
      { exact: true },
    ).waitFor()
    expect(await connected.getByText(
      'Ready',
      { exact: true },
    ).count()).toBe(0)
    expect(await accounts.getByText(
      'OpenCode',
      { exact: true },
    ).count()).toBe(1)
    await page.getByRole(
      'button',
      { name: 'Close Settings' },
    ).click()
    await workspace.getByRole(
      'button',
      { name: /^Model: / },
    ).click()
    const providers = page.getByRole(
      'listbox',
      { name: 'Providers' },
    )
    await providers.getByRole(
      'button',
      {
        name: 'OpenCode',
        exact: true,
      },
    ).click()
    const models = page.getByRole(
      'listbox',
      { name: 'Models' },
    )
    await models.getByRole(
      'option',
      {
        name: 'Local Free',
        exact: true,
      },
    ).waitFor()
    await page.locator('.account-model-menu').getByText(
      'Messages wait for the turn to finish; resume and usage depend on the agent.',
      { exact: true },
    )
      .waitFor()
    expect(await page.locator('.account-model-menu').getByText('Protecting other poleis’ files relies on the agent following its instructions.')
      .count()).toBe(0)
    await models.getByRole(
      'option',
      {
        name: 'Local Free',
        exact: true,
      },
    ).getByRole(
      'button',
      {
        name: 'Local Free',
        exact: true,
      },
    )
      .click()
    await workspace.getByRole(
      'button',
      { name: /^Model: .*OpenCode.*Local Free/ },
    ).waitFor()
  },
)
