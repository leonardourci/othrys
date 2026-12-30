// Runs for: apps/server/titan, apps/web/src/titan, apps/web/src/agents, apps/web/src/accounts, apps/web/src/chat/chat-line.tsx, apps/web/src/connection
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, beforeEach, expect, onTestFinished, test } from 'vitest'
import type { Locator, Page } from 'playwright-core'
import { startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'
import { answerQuota } from '../setup/quota.ts'
import { editSettings } from '../setup/settings-file.ts'
import { nextFrames, openTitan } from '../setup/browser/page.ts'

const OUTSIDE = 'claude:outside'
// The pickers can fold into one menu when the model list arrives, so a press waits for the model's name.
const PICKER = /^(Model|Worker model|Titan agent settings|Worker agent): .*· Claude (Opus|Sonnet|Haiku|Fable) \d/

let othrys: Othrys
let titan: Titan
let outsideLogin: string

beforeAll(async () => {
  othrys = await startOthrys()
})

beforeEach(async () => {
  titan = await othrys.titan()
  outsideLogin = join(
    process.env.TMPDIR!,
    'othrys-run',
    'claude-outside',
  )
  mkdirSync(
    outsideLogin,
    { recursive: true },
  )
  editSettings({
    change: ({ document }) => {
      document.accounts[OUTSIDE] = {
        provider: 'claude',
        folder: outsideLogin,
      }
    },
  })
  setAccounts({
    accounts: [
      'claude:test',
      'codex:test',
    ],
  })
})

const setAccounts = ({ accounts }: { accounts: string[] }) => editSettings({
  change: ({ document }) => {
    document.titans[titan.id]!.accounts = accounts
  },
})

const open = ({ beforeLoad }: Pick<Parameters<typeof openTitan>[0], 'beforeLoad'> = {}) => openTitan({
  port: othrys.port(),
  titanId: titan.id,
  engine: 'chromium',
  beforeLoad,
})

const picker = ({
  within,
  account,
}: {
  within: Locator
  account: string
}) => within.getByRole(
  'button',
  { name: new RegExp(`^(Model|Worker model|Titan agent settings|Worker agent): .*${account}`) },
)

async function openAccount({
  page,
  within,
  account,
}: {
  page: Page
  within: Locator
  account: string
}) {
  const settings = within.getByRole(
    'button',
    { name: PICKER },
  )
  await settings.waitFor()
  await nextFrames({
    page,
    count: 2,
  })
  await settings.click()
  const folded = !/^(Model|Worker model)/.test(await settings.getAttribute('aria-label') ?? '')

  if (folded) {
    await page.getByRole(
      'option',
      { name: /^Model:/ },
    ).getByRole('button')
      .click()
  }

  const choice = ({
    list,
    name,
  }: {
    list: string
    name: string
  }) => page.getByRole(
    'listbox',
    { name: list },
  ).getByRole(
    'button',
    {
      name,
      exact: true,
    },
  )
  await choice({
    list: 'Providers',
    name: 'Claude Code',
  }).click()
  await choice({
    list: 'Claude Code accounts',
    name: account,
  }).click()

  return ({ name }: { name: string }) => choice({
    list: 'Models',
    name,
  })
}

async function pick({
  model,
  ...where
}: Parameters<typeof openAccount>[0] & { model: string }) {
  const pickModel = await openAccount(where)
  await pickModel({ name: model }).click()
}

const composerOf = ({ page }: { page: Page }) => page
  .locator('[data-titan-workspace][data-active=true] .titan-chat')

test(
  'an account picked in the composer outside the Titan’s accounts takes the next message, and the composer follows when it is taken off the list',
  async () => {
    const page = await open()
    const chat = composerOf({ page })
    await pick({
      page,
      within: chat,
      account: OUTSIDE,
      model: 'Claude Sonnet 5.5',
    })
    await picker({
      within: chat,
      account: OUTSIDE,
    }).waitFor()
    expect((await titan.chat({ text: 'Who takes this' })).env.CLAUDE_CONFIG_DIR).toBe(outsideLogin)
    await picker({
      within: chat,
      account: OUTSIDE,
    }).waitFor()

    setAccounts({
      accounts: [
        'claude:test',
        OUTSIDE,
      ],
    })
    await titan.chat({ text: 'Now it is listed' })
    setAccounts({ accounts: ['claude:test'] })
    await picker({
      within: chat,
      account: 'claude:test',
    }).waitFor()
    await titan.chat({ text: 'Who takes this now' })
    await chat.getByText(`because ${OUTSIDE} was taken off its accounts`).waitFor()
  },
)

test(
  'a pick the server refuses leaves the composer on what runs and says why at once',
  async () => {
    const page = await open({
      beforeLoad: async ({ page }) => {
        await page.routeWebSocket(
          /\/ws(\?|$)/,
          socket => {
            const server = socket.connectToServer()
            socket.onMessage(message => {
              if (String(message).includes('"name":"titan-agent"')) {
                editSettings({
                  change: ({ document }) => {
                    delete document.accounts[OUTSIDE]
                  },
                })
              }

              server.send(message)
            })
          },
        )
      },
    })
    const chat = composerOf({ page })
    await pick({
      page,
      within: chat,
      account: OUTSIDE,
      model: 'Claude Sonnet 5.5',
    })
    await page.getByText(`account ${OUTSIDE} is not registered for claude`).first()
      .waitFor()
    await picker({
      within: chat,
      account: 'claude:test',
    }).waitFor()
  },
)

test(
  'a worker’s composer names the agent its waiting message is for, and lets go of a sent pick when someone else moves the worker',
  async () => {
    const { worker } = await titan.startTask({ key: 'shown-agent' })
    const { id } = await titan.task({ key: 'shown-agent' })
    const page = await open()
    await page.locator(`[data-column] [data-card="${id}"]`).click()
    const chat = page.locator(`[data-floating-card="${id}"]`)
    await picker({
      within: chat,
      account: 'claude:test',
    }).waitFor()
    await pick({
      page,
      within: chat,
      account: OUTSIDE,
      model: 'Claude Sonnet 5.5',
    })
    const field = chat.locator('.composer .composer-text')
    await field.fill('Go on over there')
    await field.press('Enter')
    await until({
      what: 'the picked account to take the worker',
      check: () => othrys.claude.sessions.some(session => session.cwd === worker.cwd
        && session.env.CLAUDE_CONFIG_DIR === outsideLogin
        && session.received.some(text => text.includes('Go on over there'))),
    })

    const running = othrys.codex.holdStart({ task: id })
    onTestFinished(() => running.release())
    await titan.owner({
      args: [
        'send',
        '--task',
        id,
        '--account',
        'codex:test',
        '--text',
        'Now as Codex',
      ],
    })
    await picker({
      within: chat,
      account: 'codex:test',
    }).waitFor()
  },
)

test(
  'a task that has not started names no account while its start may take several, and names the one it took afterwards',
  async () => {
    answerQuota({
      login: outsideLogin,
      answer: 'week-only',
    })
    const folder = titan.folder({ name: 'not-started' })
    const { card } = await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Not started',
        '--key',
        'not-started',
        '--folder',
        folder,
      ],
    })
    const id = card.id as string
    const page = await open()
    await page.locator(`[data-column] [data-card="${id}"]`).click()
    const chat = page.locator(`[data-floating-card="${id}"]`)
    await picker({
      within: chat,
      account: 'claude:test',
    }).waitFor()

    onTestFinished(() => setAccounts({ accounts: ['claude:test'] }))
    setAccounts({
      accounts: [
        'claude:test',
        OUTSIDE,
      ],
    })
    await picker({
      within: chat,
      account: 'Chosen at start',
    }).waitFor()

    const field = chat.locator('.composer .composer-text')
    await field.fill('Begin where there is room')
    await field.press('Enter')
    expect((await titan.agent({ cwd: folder })).env.CLAUDE_CONFIG_DIR).toBe(outsideLogin)
    await picker({
      within: chat,
      account: OUTSIDE,
    }).waitFor()
  },
)
