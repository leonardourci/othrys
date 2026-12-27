// Runs for: apps/server/agents, apps/server/setup, apps/server/accounts, apps/web/src/setup, apps/web/src/accounts, apps/web/src/agents, apps/web/src/chat, apps/server/titan, apps/server/connection/commands
import { beforeAll, beforeEach, expect, onTestFinished, test } from 'vitest'
import { existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'
import { editSettings, savedSettings } from '../setup/settings-file.ts'
import { restartUnsavedHomeWithOnly, writeAcpProgram, SIGNED_IN, SIGNED_OUT } from '../setup/agent-programs.ts'
import { openTitan } from '../setup/browser/page.ts'
import { loginClis } from '../setup/login-clis.ts'
import { WAIT_MS } from '../setup/until.ts'
import { shortHome } from '#store/paths.ts'
import { loadTitan } from '#store/store.ts'
import type { Found } from '#setup/found.ts'
import type { Locator, Page } from 'playwright-core'

let othrys: Othrys

function holdCodexLogin({
  bin,
  folder,
}: {
  bin: string
  folder: string
}) {
  const hold = join(
    folder,
    'hold',
  )
  const held = join(
    folder,
    'held',
  )
  writeFileSync(
    hold,
    '',
  )
  onTestFinished(() => rmSync(
    hold,
    { force: true },
  ))
  writeFileSync(
    join(
      bin,
      'codex',
    ),
    `#!${process.execPath}
const { existsSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const folder = process.env.CODEX_HOME
const hold = join(folder, 'hold')
const pause = new Int32Array(new SharedArrayBuffer(4))
const deadline = Date.now() + ${WAIT_MS}
const POLL_MS = 50
if (existsSync(hold)) writeFileSync(join(folder, 'held'), '')
while (existsSync(hold) && Date.now() < deadline) Atomics.wait(pause, 0, 0, POLL_MS)
if (existsSync(hold)) process.exit(2)
console.log('Not logged in')
process.exit(1)
`,
    { mode: 0o755 },
  )

  return {
    hold,
    held,
  }
}

async function openModelPicker({
  page,
  workspace,
}: {
  page: Page
  workspace: Locator
}) {
  const model = workspace.getByRole(
    'button',
    { name: /^(Model|Titan agent settings):/ },
  )
  await model.click()

  if ((await model.getAttribute('aria-label'))?.startsWith('Titan agent settings:')) {
    await page.getByRole(
      'option',
      { name: /^Model:/ },
    ).getByRole('button')
      .click()
  }
}

beforeAll(async () => {
  othrys = await startOthrys()
})
beforeEach(() => {
  const saved = savedSettings()
  const previousFailure = othrys.claude.models.failure
  othrys.claude.models.failure = 'native binary not found'
  onTestFinished(() => {
    othrys.claude.models.failure = previousFailure
  })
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
  let discoveryFailures = 0
  const brokenFile = join(
    process.env.CLAUDE_CONFIG_DIR!,
    '.claude.json',
  )

  if (failFirstDiscovery) {
    mkdirSync(
      process.env.CLAUDE_CONFIG_DIR!,
      { recursive: true },
    )
    symlinkSync(
      brokenFile,
      brokenFile,
    )
    onTestFinished(() => rmSync(
      brokenFile,
      { force: true },
    ))
  }

  const page = await openTitan({
    port: othrys.port(),
    titanId: titan.id,
    viewport: {
      width: 1280,
      height: 900,
    },
    beforeLoad: async ({ page }) => {
      page.on(
        'websocket',
        socket => socket.on(
          'framereceived',
          ({ payload }) => {
            const message = JSON.parse(String(payload)) as { type: string }

            if (message.type === 'error' && JSON.stringify(message).includes('ELOOP')) {
              discoveryFailures++
              rmSync(
                brokenFile,
                { force: true },
              )
            }
          },
        ),
      )
    },
  })
  onTestFinished(() => page.close())

  return {
    titan,
    page,
    workspace: page.locator(`[data-titan-workspace="${titan.id}"]`),
    discoveryFailures: () => discoveryFailures,
  }
}

test(
  'the first page connects a found agent in place without guessing sign-in or a model, and sends it the first message',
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
    expect(await row.getByText(
      'Sign-in unknown',
      { exact: true },
    ).count()).toBe(0)
    expect(await row.locator('code').count()).toBe(0)
    expect(await workspace.locator('.titan-agent-pickers').count()).toBe(0)
    expect(await firstPage.getByText(/Messages wait for the turn to finish/).count()).toBe(0)
    expect(await workspace.getByRole('alert').count()).toBe(0)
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
    await workspace.getByRole(
      'button',
      { name: /^(Titan agent settings|Model):.*OpenCode/ },
    ).waitFor()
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
      discoveryFailures,
    } = await open({ failFirstDiscovery: true })
    await workspace.getByRole(
      'region',
      { name: 'This computer' },
    ).getByRole(
      'button',
      { name: 'Connect: OpenCode' },
    )
      .waitFor()
    expect(discoveryFailures()).toBeGreaterThan(0)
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
    const loginBin = loginClis()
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
    const {
      hold,
      held,
    } = holdCodexLogin({
      bin: loginBin,
      folder: nextFolder,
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
      check: () => existsSync(held),
    })
    await row.getByText(
      nextFolder,
      { exact: true },
    ).or(row.getByText(
      shortHome({ path: nextFolder }),
      { exact: true },
    ))
      .waitFor()
    expect(await row.locator('code').filter({ hasText: oldCommand! })
      .count()).toBe(0)
    expect(await original!.evaluate(element => element.isConnected)).toBe(true)
    rmSync(
      hold,
      { force: true },
    )
    await row.locator('code').filter({ hasText: nextFolder })
      .waitFor()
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
    writeAcpProgram({
      command: 'opencode',
      flags: ['--long-model'],
    })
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
    expect(await connected.getByText(
      'Sign-in unknown',
      { exact: true },
    ).count()).toBe(0)
    expect(await accounts.getByText(/Messages wait for the turn to finish/).count()).toBe(0)
    expect(await accounts.getByText(/Protecting other poleis/).count()).toBe(0)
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
    await openModelPicker({
      page,
      workspace,
    })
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
        name: 'DeepSeek V4.1 Flash 1214 Free',
        exact: true,
      },
    ).waitFor()
    expect(await page.locator('.account-model-menu').getByText(
      'Messages wait for the turn to finish; resume and usage depend on the agent.',
      { exact: true },
    )
      .count()).toBe(0)
    expect(await page.locator('.account-model-menu').getByText('Protecting other poleis’ files relies on the agent following its instructions.')
      .count()).toBe(0)
    await models.getByRole(
      'option',
      {
        name: 'DeepSeek V4.1 Flash 1214 Free',
        exact: true,
      },
    ).getByRole(
      'button',
      {
        name: 'DeepSeek V4.1 Flash 1214 Free',
        exact: true,
      },
    )
      .click()
    await workspace.getByRole(
      'button',
      { name: /^(Model|Titan agent settings):.*OpenCode.*DeepSeek V4.1 Flash 1214 Free/ },
    ).waitFor()

    const message = workspace.getByRole(
      'textbox',
      {
        name: 'Reply to Titan',
        exact: true,
      },
    )
    await message.fill('[hold:phone-controls]')
    await message.press('Enter')
    await workspace.locator('.composer-stop').waitFor()

    for (const width of [
      390,
      320,
    ]) {
      await page.setViewportSize({
        width,
        height: 844,
      })
      const controls = workspace.locator('.composer .titan-agent-pickers[data-folded]')
      await controls.waitFor()
      const picker = controls.getByRole(
        'button',
        { name: /^Titan agent settings:.*OpenCode.*DeepSeek V4.1 Flash 1214 Free/ },
      )
      const attachment = workspace.getByRole(
        'button',
        {
          name: 'Add to message',
          exact: true,
        },
      )
      const send = workspace.locator('.composer-send')
      const stop = workspace.locator('.composer-stop')
      const dictate = workspace.getByRole(
        'button',
        {
          name: 'Dictate reply',
          exact: true,
        },
      )
      const boxes = await Promise.all([
        attachment,
        picker,
        stop,
        dictate,
        send,
      ].map(button => button.boundingBox()))

      for (const box of boxes) {
        expect(box).not.toBeNull()
        expect(box!.x).toBeGreaterThanOrEqual(0)
        expect(box!.x + box!.width).toBeLessThanOrEqual(width)
      }

      for (let index = 1; index < boxes.length; index++) {
        expect(boxes[index - 1]!.x + boxes[index - 1]!.width).toBeLessThanOrEqual(boxes[index]!.x)
      }

      expect(await picker.locator('.agent-settings-model').evaluate(element => ({
        overflow: getComputedStyle(element).textOverflow,
        nowrap: getComputedStyle(element).whiteSpace,
        clipped: element.scrollWidth > element.clientWidth,
      }))).toEqual({
        overflow: 'ellipsis',
        nowrap: 'nowrap',
        clipped: true,
      })
      await attachment.click()
      await page.getByRole(
        'button',
        {
          name: 'Insert files or images',
          exact: true,
        },
      ).waitFor()
      await page.keyboard.press('Escape')
      await picker.click()
      await page.getByRole(
        'option',
        {
          name: 'Model: DeepSeek V4.1 Flash 1214 Free · OpenCode',
          exact: true,
        },
      ).getByText(
        'DeepSeek V4.1 Flash 1214 Free · OpenCode',
        { exact: true },
      )
        .waitFor()
      await page.keyboard.press('Escape')
    }

    await workspace.locator('.composer-stop').click()
    await workspace.locator('.composer-stop').waitFor({ state: 'detached' })

    editSettings({
      change: ({ document }) => {
        document.poleis = {
          personal: {
            folders: [],
            accounts: ['agent:opencode'],
          },
          other: {
            folders: [],
            accounts: ['agent:opencode'],
          },
        }
      },
    })
    await page.setViewportSize({
      width: 1280,
      height: 900,
    })
    await page.reload()
    await openModelPicker({
      page,
      workspace,
    })

    await page.getByRole(
      'listbox',
      { name: 'Providers' },
    ).getByRole(
      'button',
      {
        name: 'OpenCode',
        exact: true,
      },
    )
      .click()
    await page.locator('.account-model-menu').getByText(
      'Protecting other poleis’ files relies on the agent following its instructions.',
      { exact: true },
    )
      .waitFor()
  },
)

test(
  'an installed native agent keeps its model choice when sign-in is needed',
  async () => {
    await restartUnsavedHomeWithOnly({
      othrys,
      agents: { codex: SIGNED_OUT.codex },
    })
    const titan = await othrys.titan()
    const client = await titan.page()
    onTestFinished(() => client.close())
    const found = await client.send({
      name: 'setup',
      args: ['found'],
    }) as unknown as Found
    const codex = found.agents.find(agent => agent.id === 'codex')
    expect(codex).toMatchObject({
      auth: 'needs-sign-in',
      account: expect.any(String),
    })
    expect(await client.send({
      name: 'titan-agent',
      args: [
        JSON.stringify({
          harness: 'codex',
          account: codex!.account,
        }),
      ],
    })).toMatchObject({ type: 'receipt' })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    onTestFinished(() => page.close())
    const workspace = page.locator(`[data-titan-workspace="${titan.id}"]`)
    await workspace.getByRole(
      'region',
      { name: 'This computer' },
    ).getByRole('listitem')
      .filter({ hasText: 'Codex' })
      .getByText(
        'Sign-in needed',
        { exact: true },
      )
      .waitFor()
    await workspace.getByRole(
      'button',
      { name: /^(Model|Titan agent settings):.*Codex/ },
    ).waitFor()
  },
)

test(
  'a connected agent’s first authentication refusal names its actual sign-in command',
  async () => {
    const { workspace } = await open()
    await workspace.getByRole(
      'button',
      { name: 'Connect: OpenCode' },
    ).click()
    await until({
      what: 'the account to be connected',
      check: () => savedSettings().global.agents.opencode?.transport === 'acp',
    })
    const composer = workspace.getByRole(
      'textbox',
      {
        name: 'Reply to Titan',
        exact: true,
      },
    )
    await composer.fill('[auth-error]')
    await composer.press('Enter')
    await workspace.getByText(
      'OpenCode is signed out. Run opencode auth login in a terminal',
      { exact: true },
    ).waitFor()
    await workspace.getByRole('alert').filter({ hasText: /Authentication required:.*opencode auth login/ })
      .waitFor()
    expect(await workspace.getByText(/OTHRYS_AGENT_HOME=.*opencode auth login/).count()).toBe(0)
  },
)

async function workedCodexTitan() {
  await restartUnsavedHomeWithOnly({
    othrys,
    agents: { codex: SIGNED_IN.codex },
  })
  const titan = await othrys.titan()
  const folder = join(
    process.env.HOME!,
    `paint-login-${titan.id}`,
  )
  mkdirSync(folder)
  await titan.owner({
    args: [
      'account',
      'set',
      'codex:paint',
      '--provider',
      'codex',
      '--folder',
      folder,
    ],
  })
  const client = await titan.page()
  onTestFinished(() => client.close())
  await client.send({
    name: 'titan-agent',
    args: [
      JSON.stringify({
        harness: 'codex',
        account: 'codex:paint',
        model: 'gpt-6.1-sol',
        effort: 'medium',
      }),
    ],
  })
  const session = await titan.chat({ text: 'Keep this agent' })
  await until({
    what: 'the saved Titan agent to finish a turn',
    check: () => session.answered > 0,
  })
  expect(loadTitan({ titanId: titan.id }).state.titanAgent).toMatchObject({
    harness: 'codex',
    model: 'gpt-6.1-sol',
  })

  return {
    titan,
    folder,
  }
}

test(
  'a Titan that has worked keeps its picker from the first paint while discovery waits, fails or finds no connected installation',
  async () => {
    const {
      titan,
      folder,
    } = await workedCodexTitan()
    const bin = join(
      process.env.HOME!,
      'agents',
    )
    const {
      hold,
      held,
    } = holdCodexLogin({
      bin,
      folder,
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport: {
        width: 390,
        height: 844,
      },
      beforeLoad: async ({ page }) => {
        await page.addInitScript(() => {
          const observer = new MutationObserver(() => {
            const composer = document.querySelector('[data-titan-workspace][data-active=true] .composer')

            if (!composer) {
              return
            }

            observer.disconnect()
            requestAnimationFrame(() => sessionStorage.setItem(
              'first-picker',
              String(composer.querySelectorAll('.titan-agent-pickers').length),
            ))
          })
          observer.observe(
            document,
            {
              childList: true,
              subtree: true,
            },
          )
        })
      },
    })
    onTestFinished(() => page.close())
    await until({
      what: 'discovery to wait for the outside sign-in command',
      check: () => existsSync(held),
    })
    await until({
      what: 'the composer first paint to be observed',
      check: async () => await page.evaluate(() => sessionStorage.getItem('first-picker')) !== null,
    })
    expect(await page.evaluate(() => sessionStorage.getItem('first-picker'))).toBe('1')
    const workspace = page.locator(`[data-titan-workspace="${titan.id}"]`)
    const picker = workspace.getByRole(
      'button',
      { name: /^(Model|Titan agent settings):.*Codex.*(GPT-6.1-Sol|gpt-6.1-sol)/ },
    )
    await picker.waitFor()

    const brokenFile = join(
      process.env.CLAUDE_CONFIG_DIR!,
      '.claude.json',
    )
    mkdirSync(
      process.env.CLAUDE_CONFIG_DIR!,
      { recursive: true },
    )
    symlinkSync(
      brokenFile,
      brokenFile,
    )
    onTestFinished(() => rmSync(
      brokenFile,
      { force: true },
    ))
    rmSync(
      hold,
      { force: true },
    )
    let failed = false
    page.on(
      'websocket',
      socket => socket.on(
        'framereceived',
        ({ payload }) => {
          if (String(payload).includes('ELOOP')) {
            failed = true
          }
        },
      ),
    )
    await page.reload()
    await until({
      what: 'discovery to fail at the broken login file',
      check: () => failed,
    })
    await picker.waitFor()
    rmSync(
      brokenFile,
      { force: true },
    )
    rmSync(
      join(
        bin,
        'codex',
      ),
      { force: true },
    )
    let noConnectedAgent = false
    page.on(
      'websocket',
      socket => socket.on(
        'framereceived',
        ({ payload }) => {
          const message = JSON.parse(String(payload)) as Partial<Found> & { type?: string }

          if (message.type === 'receipt' && message.agents) {
            noConnectedAgent = !message.agents.some(agent => agent.installation === 'found' && agent.connection === 'connected')
          }
        },
      ),
    )
    await page.reload()
    await until({
      what: 'discovery to report no connected installation',
      check: () => noConnectedAgent,
    })
    await picker.waitFor()
  },
)

test(
  'a usual model keeps the effort word and every busy composer control at 390 and 360 pixels',
  async () => {
    const { titan } = await workedCodexTitan()
    const busy = othrys.codex.plan({
      titan: titan.id,
      hold: true,
    })
    onTestFinished(busy.release)
    await titan.chat({ text: 'Keep the composer controls visible' })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport: {
        width: 390,
        height: 844,
      },
    })
    onTestFinished(() => page.close())
    const workspace = page.locator(`[data-titan-workspace="${titan.id}"]`)
    await workspace.locator('.composer-stop').waitFor()
    const picker = workspace.locator('.titan-agent-pickers[data-folded]').getByRole(
      'button',
      { name: /^Titan agent settings:.*Codex.*(GPT-6.1-Sol|gpt-6.1-sol)/ },
    )
    await picker.waitFor()

    for (const width of [
      390,
      360,
      320,
    ]) {
      await page.setViewportSize({
        width,
        height: 844,
      })
      const folded = await workspace.locator('.titan-agent-pickers').getAttribute('data-folded')
      const effort = folded ? picker.locator('.agent-settings-effort') : workspace.getByRole(
        'combobox',
        {
          name: 'Effort',
          exact: true,
        },
      )

      if (width >= 360) {
        expect(await effort.isVisible()).toBe(true)
        expect(await effort.innerText()).toMatch(/medium/i)
      }

      const model = picker.locator('.agent-settings-model').or(picker.locator('.account-model-label > span'))
      expect(await model.evaluate(element => getComputedStyle(element).textOverflow)).toBe('ellipsis')
      const attachment = workspace.getByRole(
        'button',
        {
          name: 'Add to message',
          exact: true,
        },
      )
      const send = workspace.locator('.composer-send')
      const boxes = await Promise.all([
        attachment,
        picker,
        workspace.locator('.composer-stop'),
        workspace.getByRole(
          'button',
          {
            name: 'Dictate reply',
            exact: true,
          },
        ),
        send,
      ].map(button => button.boundingBox()))

      for (const box of boxes) {
        expect(box).not.toBeNull()
        expect(box!.x).toBeGreaterThanOrEqual(0)
        expect(box!.x + box!.width).toBeLessThanOrEqual(width)
      }

      for (let index = 1; index < boxes.length; index++) {
        expect(boxes[index - 1]!.x + boxes[index - 1]!.width).toBeLessThanOrEqual(boxes[index]!.x)
      }
    }
  },
)
