// Runs for: apps/server/accounts, apps/web/src/accounts, apps/web/src/machines
import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Locator } from 'playwright-core'
import { beforeAll, expect, onTestFinished, test } from 'vitest'
import { useFakeClock } from '../setup/clock.ts'
import { editSettings, savedSettings } from '../setup/settings-file.ts'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'
import { answerQuota, forgetQuota, missingQuotaTool, oldQuotaTool } from '../setup/quota.ts'
import { nextFrames, openTitan } from '../setup/browser/page.ts'

let app: Othrys
beforeAll(async () => {
  app = await startOthrys()
})

test(
  'the usage window adds, renames and removes an account in place',
  async () => {
    const titan = await app.titan()
    const folder = mkdtempSync(join(
      tmpdir(),
      'usage-window-',
    ))
    onTestFinished(() => rmSync(
      folder,
      {
        recursive: true,
        force: true,
      },
    ))
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
      viewport: {
        width: 1280,
        height: 900,
      },
      reducedMotion: true,
    })
    const labels = async () => Object.values((await titan.owner({
      args: [
        'account',
        'list',
      ],
    })).accounts as Record<string, { label?: string }>).map(account => account.label)

    await page.getByRole(
      'button',
      { name: 'Usage' },
    ).click()
    const usage = page.getByRole(
      'dialog',
      { name: 'Usage' },
    )
    await usage.getByRole(
      'button',
      { name: 'Add account' },
    ).click()
    const row = usage.getByRole(
      'group',
      { name: 'New account' },
    )
    await row.getByLabel('Account name').fill('Spare')
    await row.getByLabel('Home folder').fill(folder)
    await row.getByText(`CLAUDE_CONFIG_DIR=${folder} claude auth login`).waitFor()
    await row.getByLabel('Home folder').fill(`${folder}/other`)
    await row.getByText(`CLAUDE_CONFIG_DIR=${folder} claude auth login`).waitFor({ state: 'detached' })
    await row.getByLabel('Home folder').fill(folder)
    await row.getByLabel('Home folder').press('Enter')

    await usage.getByRole(
      'button',
      { name: 'Edit Spare' },
    ).click()
    const name = usage.getByLabel('Account name')
    await name.fill('Backup')
    await name.press('Enter')
    await usage.getByRole(
      'button',
      { name: 'Edit Backup' },
    ).waitFor()
    expect(await labels()).toContain('Backup')

    await usage.getByRole(
      'button',
      { name: 'Edit Backup' },
    ).click()
    await usage.getByLabel('Account name').fill('Discarded')
    await usage.getByLabel('Account name').press('Escape')
    await usage.getByRole(
      'button',
      { name: 'Edit Backup' },
    ).waitFor()

    await usage.getByRole(
      'button',
      { name: 'Remove Backup' },
    ).click()
    await usage.getByRole(
      'group',
      { name: 'Remove Backup' },
    ).getByRole(
      'button',
      { name: 'Remove' },
    )
      .click()
    await usage.getByRole(
      'button',
      { name: 'Edit Backup' },
    ).waitFor({ state: 'detached' })
    expect(await labels()).not.toContain('Backup')
  },
)

test(
  'a new name for an account keeps the login folder that changed while the name was typed',
  async () => {
    const titan = await app.titan()
    const key = 'claude:renamed'
    const { accounts } = savedSettings()
    onTestFinished(() => editSettings({
      change: ({ document }) => {
        document.accounts = accounts
      },
    }))
    const saveAccount = ({
      name,
      label,
      folder,
    }: {
      name: string
      label: string
      folder: string
    }) => editSettings({
      change: ({ document }) => {
        document.accounts[name] = {
          provider: 'claude',
          folder,
          label,
        }
      },
    })
    saveAccount({
      name: key,
      label: 'Travel',
      folder: titan.folder({ name: 'first-login' }),
    })
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
      reducedMotion: true,
    })
    await page.getByRole(
      'button',
      { name: 'Usage' },
    ).click()
    const usage = page.getByRole(
      'dialog',
      { name: 'Usage' },
    )
    await usage.getByRole(
      'button',
      { name: 'Edit Travel' },
    ).click()
    const name = usage.getByLabel('Account name')
    await name.fill('Trips')

    const moved = titan.folder({ name: 'moved-login' })
    saveAccount({
      name: key,
      label: 'Travel',
      folder: moved,
    })
    saveAccount({
      name: 'claude:later',
      label: 'Added after the move',
      folder: titan.folder({ name: 'later-login' }),
    })
    await usage.getByRole(
      'button',
      { name: 'Edit Added after the move' },
    ).waitFor()
    await name.press('Enter')
    await usage.getByRole(
      'button',
      { name: 'Edit Trips' },
    ).waitFor()
    expect(savedSettings().accounts[key]).toMatchObject({
      label: 'Trips',
      folder: moved,
    })
  },
)

test(
  'a new account appears and closes its form immediately, and Enter pressed again while saving adds it once',
  async () => {
    const titan = await app.titan()
    const folder = titan.folder({ name: 'pressed-twice' })
    let saves = 0
    let holdsRow = true
    let holdsAnswer = true
    const saveIds: string[] = []
    const heldRow: (() => void)[] = []
    const heldAnswers: (() => void)[] = []
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
      reducedMotion: true,
      beforeLoad: async ({ page }) => {
        await page.routeWebSocket(
          /\/ws(\?|$)/,
          socket => {
            const server = socket.connectToServer()
            socket.onMessage(message => {
              const {
                id,
                name,
                args,
              } = JSON.parse(String(message)) as {
                id: string
                name?: string
                args?: string[]
              }

              if (name === 'rule' && args?.[0] === 'apply') {
                saves += 1
                saveIds.push(id)
              }

              server.send(message)
            })
            server.onMessage(message => {
              const text = String(message)
              const {
                id,
                type,
              } = JSON.parse(text) as {
                id?: string
                type: string
              }
              const bringsRow = type === 'home.delta' && (heldRow.length > 0 || text.includes('Pressed twice'))
              const answersSave = id !== undefined && saveIds.includes(id)
              const send = () => socket.send(message)

              if (holdsRow && bringsRow) {
                heldRow.push(send)
              } else if (holdsAnswer && answersSave) {
                heldAnswers.push(send)
              } else {
                send()
              }
            })
          },
        )
      },
    })
    const added = async () => Object.entries((await titan.owner({
      args: [
        'account',
        'list',
      ],
    })).accounts as Record<string, { label?: string }>).filter(([
      ,
      account,
    ]) => account.label === 'Pressed twice')
      .map(([key]) => key)
    onTestFinished(async () => {
      for (const key of await added()) {
        await titan.owner({
          args: [
            'account',
            'remove',
            key,
          ],
        })
      }
    })

    await page.getByRole(
      'button',
      { name: 'Usage' },
    ).click()
    const usage = page.getByRole(
      'dialog',
      { name: 'Usage' },
    )
    await usage.getByRole(
      'button',
      { name: 'Add account' },
    ).click()
    const row = usage.getByRole(
      'group',
      { name: 'New account' },
    )
    await row.getByLabel('Account name').fill('Pressed twice')
    await row.getByLabel('Home folder').fill(folder)
    await row.getByText(`CLAUDE_CONFIG_DIR=${folder} claude auth login`).waitFor()
    await row.getByLabel('Home folder').press('Enter')
    await until({
      what: 'the row and the answer to the save',
      check: () => heldRow.length > 0 && heldAnswers.length > 0,
    })
    const preview = usage.locator('.account-row').filter({
      has: page.getByRole(
        'button',
        {
          name: 'Edit Pressed twice',
          exact: true,
        },
      ),
    })
    await preview.waitFor()
    const original = await preview.elementHandle()
    expect(await row.count()).toBe(0)
    await page.keyboard.press('Enter')

    holdsRow = false

    for (const show of heldRow.splice(0)) {
      show()
    }

    await usage.getByRole(
      'button',
      { name: 'Edit Pressed twice' },
    ).waitFor()
    expect(await row.count()).toBe(0)
    expect(await original!.evaluate(element => element.isConnected)).toBe(true)

    await usage.getByRole(
      'button',
      { name: 'Add account' },
    ).click()
    holdsAnswer = false

    for (const answer of heldAnswers.splice(0)) {
      answer()
    }

    // KEEP: a second save would be sent only after the first is answered; the sign-in command of the next form is answered after anything already sent.
    await row.getByLabel('Home folder').fill(folder)
    await row.getByText(`CLAUDE_CONFIG_DIR=${folder} claude auth login`).waitFor()
    expect(saves).toBe(1)
    expect(await added()).toHaveLength(1)
  },
)

test(
  'a refused new account restores its draft without replacing a newer form',
  async () => {
    const titan = await app.titan()
    const folder = titan.folder({ name: 'refused-account' })
    const previous = savedSettings()
    let holdSave = false
    let releaseSave: (() => void) | undefined
    const saveIds = new Set<string>()
    const refusalReasons: string[] = []
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
      beforeLoad: async ({ page }) => {
        await page.routeWebSocket(
          /\/ws(\?|$)/,
          socket => {
            const server = socket.connectToServer()
            socket.onMessage(message => {
              const request = JSON.parse(String(message)) as {
                id: string
                name?: string
                args?: string[]
              }

              if (holdSave && request.name === 'rule' && request.args?.[0] === 'apply') {
                holdSave = false
                saveIds.add(request.id)
                releaseSave = () => server.send(message)
              } else {
                server.send(message)
              }
            })
            server.onMessage(message => {
              const answer = JSON.parse(String(message)) as {
                id?: string
                type: string
                message?: string
              }

              if (answer.type === 'error' && answer.id && saveIds.has(answer.id)) {
                refusalReasons.push(answer.message ?? '')
              }

              socket.send(message)
            })
          },
        )
      },
    })
    onTestFinished(async () => {
      await page.close()
      editSettings({
        change: ({ document }) => {
          document.accounts = previous.accounts
          document.dispatch = previous.dispatch
        },
      })
    })
    await page.getByRole(
      'button',
      {
        name: 'Usage',
        exact: true,
      },
    ).click()
    const usage = page.getByRole(
      'dialog',
      {
        name: 'Usage',
        exact: true,
      },
    )
    const form = usage.getByRole(
      'group',
      {
        name: 'New account',
        exact: true,
      },
    )
    const preview = usage.locator('.account-row').filter({
      has: page.getByRole(
        'button',
        {
          name: 'Edit Restore me',
          exact: true,
        },
      ),
    })

    const conflict = async ({ label }: { label: string }) => {
      await until({
        what: 'the account save held before the server',
        check: () => releaseSave !== undefined,
      })
      await titan.owner({
        args: [
          'account',
          'set',
          'claude:concurrent',
          '--provider',
          'claude',
          '--folder',
          folder,
          '--label',
          label,
        ],
      })
      const release = releaseSave!
      releaseSave = undefined
      release()
    }

    await usage.getByRole(
      'button',
      {
        name: 'Add account',
        exact: true,
      },
    ).click()
    await form.getByLabel('Account name').fill('Restore me')
    await form.getByLabel('Home folder').fill(folder)
    holdSave = true
    await form.getByLabel('Home folder').press('Enter')
    await preview.waitFor()
    expect(await form.count()).toBe(0)
    await conflict({ label: 'Concurrent writer one' })
    await form.waitFor()
    const refusal = usage.getByRole('alert').filter({ hasText: 'Could not add Restore me' })
    await refusal.waitFor()
    expect(refusalReasons[0]).toBeTruthy()
    expect(await refusal.innerText()).toContain(refusalReasons[0])
    expect(await form.getByLabel('Account name').inputValue()).toBe('Restore me')
    expect(await form.getByLabel('Home folder').inputValue()).toBe(folder)
    await preview.waitFor({ state: 'hidden' })

    holdSave = true
    await form.getByLabel('Home folder').press('Enter')
    await preview.waitFor()
    await usage.getByRole(
      'button',
      {
        name: 'Add account',
        exact: true,
      },
    ).click()
    await form.getByLabel('Account name').fill('Newer draft')
    await form.getByLabel('Home folder').fill(folder)
    await conflict({ label: 'Concurrent writer two' })
    await preview.waitFor({ state: 'hidden' })
    expect(await form.getByLabel('Account name').inputValue()).toBe('Newer draft')
    expect(await form.getByLabel('Home folder').inputValue()).toBe(folder)
    expect(Object.values(savedSettings().accounts).some(account => account.label === 'Restore me')).toBe(false)
  },
)

const levelsDocument = async ({ titan }: { titan: Awaited<ReturnType<Othrys['titan']>> }) => (await titan.owner({
  args: [
    'rule',
    'show',
  ],
})) as {
  revision: number
  document: {
    levels: Record<string, {
      effort: string
      models: {
        harness: string
        account?: string
      }[]
    }>
  }
}

const applyLevels = async ({
  titan,
  levels,
}: {
  titan: Awaited<ReturnType<Othrys['titan']>>
  levels: Record<string, unknown>
}) => {
  const shown = await levelsDocument({ titan })
  await titan.owner({
    args: [
      'rule',
      'apply',
      '--json',
      JSON.stringify({
        version: 1,
        expected: { revision: shown.revision },
        patch: { levels },
      }),
    ],
  })
}

test(
  'the usage window checks the model each level starts now, says why a level cannot start, and edits a level in place without undoing another window',
  async () => {
    const titan = await app.titan()
    await applyLevels({
      titan,
      levels: {
        hard: {
          models: [
            {
              harness: 'claude',
              account: 'claude:test',
            },
            { harness: 'claude' },
          ],
        },
        simple: { models: [{ harness: 'codex' }] },
        medium: null,
      },
    })
    const { accounts } = await titan.owner({
      args: [
        'account',
        'list',
      ],
    }) as { accounts: Record<string, { folder: string }> }
    const codexFolder = accounts['codex:test']!.folder
    const away = `${codexFolder}-away`
    renameSync(
      codexFolder,
      away,
    )
    onTestFinished(() => renameSync(
      away,
      codexFolder,
    ))
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
      viewport: {
        width: 1280,
        height: 900,
      },
      reducedMotion: true,
    })

    await page.getByRole(
      'button',
      { name: 'Usage' },
    ).click()
    const usage = page.getByRole(
      'dialog',
      { name: 'Usage' },
    )
    const hard = usage.locator('[data-level="hard"]')
    await usage.locator('[data-account="codex:test"]').getByText(`CODEX_HOME=${codexFolder} codex login`)
      .waitFor()
    await hard.locator('.model-chip').first()
      .and(hard.locator('[data-now]'))
      .waitFor()
    await usage.locator('[data-level="simple"]').getByText(/^Can't start now: .*codex:test/)
      .waitFor()

    await applyLevels({
      titan,
      levels: { premium: { effort: 'high' } },
    })
    const blocked = usage.locator('[data-level="simple"] .level-blocked')
    await blocked.evaluate(element => element.setAttribute(
      'data-before-edit',
      '',
    ))
    await hard.getByRole(
      'button',
      { name: 'Remove default model on claude:test' },
    ).nth(1)
      .click()
    await until({
      what: 'hard saved with one model while premium kept the other window\'s effort',
      check: async () => {
        const { document } = await levelsDocument({ titan })

        return document.levels.hard!.models.length === 1 && document.levels.premium!.effort === 'high'
      },
    })
    await hard.locator('.model-chip').nth(1)
      .waitFor({ state: 'detached' })
    expect(await blocked.getAttribute('data-before-edit')).toBe('')
    const premium = usage.locator('.level-row[data-level="premium"]')
    await premium.getByText(
      'Effort: high',
      { exact: true },
    ).waitFor()
    expect(await premium.getByRole(
      'button',
      { name: /effort/i },
    ).count()).toBe(0)

    await hard.getByRole(
      'button',
      { name: /^default model on claude:test: account, levels and order/ },
    ).first()
      .click()
    await page.getByRole(
      'button',
      { name: /^Level simple/ },
    ).click()
    await until({
      what: 'the model added to simple from its menu',
      check: async () => (await levelsDocument({ titan })).document.levels.simple?.models.some(model => model.account === 'claude:test') === true,
    })

    const medium = usage.locator('[data-level="medium"]')
    await medium.getByText('Othrys defaults').waitFor()
    await medium.getByRole(
      'button',
      { name: /^Remove opus on claude:test/ },
    ).click()
    await until({
      what: 'medium written into settings without the removed default',
      check: async () => {
        const models = (await levelsDocument({ titan })).document.levels.medium!.models

        return models.length === 1 && models[0]!.harness === 'codex'
      },
    })
  },
)

test(
  'a model of a level keeps its mode, effort and fast mode when its account changes and when another level gets it',
  async () => {
    const titan = await app.titan()
    const model = {
      harness: 'claude' as const,
      model: 'opus',
      mode: 'plan',
      effort: 'high',
      fast: true,
    }
    await applyLevels({
      titan,
      levels: {
        hard: {
          models: [
            {
              ...model,
              account: 'claude:test',
            },
          ],
        },
        simple: { models: [{ harness: 'codex' }] },
      },
    })
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
      reducedMotion: true,
    })
    onTestFinished(() => page.close())
    await page.getByRole(
      'button',
      { name: 'Usage' },
    ).click()
    const chip = page.getByRole(
      'dialog',
      { name: 'Usage' },
    ).locator('[data-level="hard"]')
      .getByRole(
        'button',
        { name: /^opus on claude:test: account, levels and order/ },
      )
    const models = async ({ level }: { level: 'hard' | 'simple' }) =>
      (await levelsDocument({ titan })).document.levels[level]!.models

    await chip.click()
    await page.getByRole(
      'button',
      { name: 'First free in the polis' },
    ).click()
    await until({
      what: 'the model without a fixed account',
      check: async () => (await models({ level: 'hard' })).every(entry => entry.account === undefined),
    })
    expect(await models({ level: 'hard' })).toEqual([model])

    await chip.click()
    await page.getByRole(
      'button',
      { name: /^Level simple/ },
    ).click()
    await until({
      what: 'the model in the other level',
      check: async () => (await models({ level: 'simple' })).length === 2,
    })
    expect((await models({ level: 'simple' }))[1]).toEqual(model)
  },
)

test(
  'Models opens again as it was without asking the server anything, and a new limit shows in every open window',
  async () => {
    const titan = await app.titan()
    const { accounts } = await titan.owner({
      args: [
        'account',
        'list',
      ],
    }) as { accounts: Record<string, { folder: string }> }
    const percent = join(
      accounts['claude:test']!.folder,
      'percent',
    )
    onTestFinished(() => rmSync(
      percent,
      { force: true },
    ))

    const readAccounts = ({ left }: { left: number }) => {
      writeFileSync(
        percent,
        String(left),
      )

      return titan.owner({
        args: [
          'usage',
          '--refresh',
        ],
      })
    }

    await applyLevels({
      titan,
      levels: { hard: { models: [{ harness: 'claude' }] } },
    })
    await readAccounts({ left: 63 })
    let asked: string[] = []
    const open = ({ beforeLoad }: Pick<Parameters<typeof openTitan>[0], 'beforeLoad'>) => openTitan({
      port: app.port(),
      titanId: titan.id,
      reducedMotion: true,
      beforeLoad,
    })
    const page = await open({
      beforeLoad: async ({ page }) => {
        page.on(
          'websocket',
          socket => {
            const askedHere: string[] = []
            asked = askedHere
            socket.on(
              'framesent',
              ({ payload }) => {
                const message = JSON.parse(String(payload)) as {
                  type: string
                  name?: string
                  args?: string[]
                }

                if (message.type === 'command' && /^(usage|rule|account|models)$/.test(message.name ?? '')) {
                  askedHere.push([
                    message.name,
                    ...message.args ?? [],
                  ].join(' '))
                }
              },
            )
          },
        )
      },
    })
    const windows = [
      page,
      await open({}),
    ]
    onTestFinished(async () => {
      await Promise.all(windows.map(page => page.close()))
    })
    const section = ({
      page,
      name,
    }: {
      page: typeof windows[number]
      name: string
    }) => page.getByRole(
      'navigation',
      { name: 'Settings sections' },
    ).getByRole(
      'button',
      {
        name,
        exact: true,
      },
    )
      .click()
    const status = ({ page }: { page: typeof windows[number] }) => page.locator('[data-account="claude:test"] .account-status')

    for (const page of windows) {
      await page.goto(`http://127.0.0.1:${app.port()}/settings/models/`)
      await status({ page }).getByText('63% left')
        .waitFor()
      await page.locator('[data-level="hard"] [data-now]').waitFor()
    }

    await until({
      what: 'the page to ask for the models of its chat, as every fresh page does',
      check: () => asked.includes('models claude claude:test'),
    })
    await section({
      page,
      name: 'Layout',
    })
    await status({ page }).waitFor({ state: 'detached' })
    asked.length = 0
    await section({
      page,
      name: 'Models',
    })
    expect(await status({ page }).innerText()).toBe('63% left')
    expect(await page.locator('[data-level="hard"] [data-now]').count()).toBe(1)
    await nextFrames({
      page,
      count: 60,
    })
    expect(asked).toEqual([])

    const row = page.locator('[data-account="claude:test"]')
    await row.evaluate(element => element.setAttribute(
      'data-before-reading',
      '',
    ))
    await readAccounts({ left: 41 })

    for (const shown of windows) {
      await status({ page: shown }).getByText('41% left')
        .waitFor()
    }

    expect(await row.getAttribute('data-before-reading')).toBe('')
    expect(asked).toEqual([])
  },
)

test(
  'the usage window shows both limits of an account, how fast each empties, when one is empty before its reset, and the last numbers when a read fails',
  async () => {
    const titan = await app.titan()
    const { accounts } = await titan.owner({
      args: [
        'account',
        'list',
      ],
    }) as { accounts: Record<string, { folder: string }> }
    const claudeLogin = accounts['claude:test']!.folder
    const codexLogin = accounts['codex:test']!.folder
    onTestFinished(async () => {
      for (const login of [
        claudeLogin,
        codexLogin,
      ]) {
        for (const file of [
          'answer.json',
          'unreadable',
        ]) {
          rmSync(
            join(
              login,
              file,
            ),
            { force: true },
          )
        }
      }

      await forgetQuota()
    })
    answerQuota({
      login: claudeLogin,
      answer: 'five-hours-going',
    })
    answerQuota({
      login: codexLogin,
      answer: 'codex-week',
    })
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
      reducedMotion: true,
    })
    onTestFinished(() => page.close())

    await page.getByRole(
      'button',
      { name: 'Usage' },
    ).click()
    const usage = page.getByRole(
      'dialog',
      { name: 'Usage' },
    )
    await usage.getByRole(
      'button',
      { name: 'Read accounts again' },
    ).click()

    const limitOf = ({
      account,
      limit,
    }: {
      account: string
      limit: string
    }) => usage.locator(`[data-account="${account}"] [data-limit="${limit}"]`)
    const fiveHours = limitOf({
      account: 'claude:test',
      limit: 'session',
    })
    const week = limitOf({
      account: 'claude:test',
      limit: 'week',
    })
    await fiveHours.getByText(/^empty /).waitFor()
    expect(await fiveHours.innerText()).toMatch(/^5 hours\s+46% left · empty .+ · resets /)
    expect(await week.innerText()).toMatch(/^Week\s+92% left · 2% a day · resets /)
    expect(await limitOf({
      account: 'codex:test',
      limit: 'week',
    }).innerText()).toMatch(/^Week\s+90% left · 3% a day · resets /)
    expect(await usage.locator('[data-account="claude:test"] [data-limit]').count()).toBe(2)

    writeFileSync(
      join(
        claudeLogin,
        'unreadable',
      ),
      '',
    )
    await usage.getByRole(
      'button',
      { name: 'Read accounts again' },
    ).click()
    await usage.locator('[data-account="claude:test"] .account-status').getByText(/^46% left · read /)
      .waitFor()
    expect(await fiveHours.innerText()).toContain('46% left')
    expect(await week.innerText()).toContain('92% left')
  },
)

test(
  'Settings Models gives an account the reset of the limit its percent comes from, not of a limit for one model',
  async () => {
    const titan = await app.titan()
    const login = savedSettings().accounts['claude:test']!.folder
    const answers = {
      percent: '60',
      windows: JSON.stringify([
        {
          label: 'session',
          percentRemaining: 60,
          resetsAt: '2099-01-01T21:00:00Z',
        },
        {
          label: 'Fable week',
          kind: 'model',
          percentRemaining: 5,
          resetsAt: '2099-01-03T21:00:00Z',
        },
      ]),
    }

    for (const [
      name,
      text,
    ] of Object.entries(answers)) {
      const file = join(
        login,
        name,
      )
      writeFileSync(
        file,
        text,
      )
      onTestFinished(() => rmSync(
        file,
        { force: true },
      ))
    }

    onTestFinished(forgetQuota)
    await titan.owner({
      args: [
        'usage',
        '--refresh',
      ],
    })
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
      timezone: 'UTC',
    })
    onTestFinished(() => page.close())
    await page.goto(`http://127.0.0.1:${app.port()}/settings/models/`)
    const status = page.locator('#settings-models [data-account="claude:test"] .account-status')
    await expect.poll(() => status.textContent()).toMatch(/^60% left · resets Thu/)
  },
)

test(
  'an account names itself in full beside a long folder, writes its times as the chat does, and says that it is signed in when no limit is known',
  async () => {
    const titan = await app.titan()
    const { accounts } = await titan.owner({
      args: [
        'account',
        'list',
      ],
    }) as { accounts: Record<string, { folder: string }> }
    const windows = join(
      accounts['claude:test']!.folder,
      'windows',
    )
    writeFileSync(
      windows,
      JSON.stringify([
        {
          label: 'week',
          percentRemaining: 40,
          resetsAt: '2099-01-04T09:05:00Z',
        },
      ]),
    )
    editSettings({
      change: ({ document }) => {
        document.accounts['claude:far-away'] = {
          provider: 'claude',
          folder: `/${'a-long-folder-name/'.repeat(9)}claude`,
        }
      },
    })
    onTestFinished(async () => {
      rmSync(
        windows,
        { force: true },
      )
      editSettings({
        change: ({ document }) => {
          delete document.accounts['claude:far-away']
        },
      })
      await forgetQuota()
    })
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
      reducedMotion: true,
      timezone: 'UTC',
    })
    onTestFinished(() => page.close())
    await page.getByRole(
      'button',
      { name: 'Usage' },
    ).click()
    const usage = page.getByRole(
      'dialog',
      { name: 'Usage' },
    )
    await usage.getByRole(
      'button',
      { name: 'Read accounts again' },
    ).click()
    await usage.locator('[data-account="claude:test"]').getByText('resets Sun 9:05 AM')
      .waitFor()
    await usage.locator('[data-account="codex:test"]').getByText('Signed in')
      .waitFor()
    const name = usage.locator('[data-account="claude:far-away"]').getByText(
      'claude:far-away',
      { exact: true },
    )
    expect(await name.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
  },
)

test(
  'the usage window scrolls only its body: its title stays in view at the end of the list, on a computer and a phone',
  async () => {
    const titan = await app.titan()

    for (const screen of [
      {
        viewport: {
          width: 1200,
          height: 420,
        },
        touch: false,
      },
      {
        viewport: {
          width: 390,
          height: 600,
        },
        touch: true,
      },
    ]) {
      const page = await openTitan({
        port: app.port(),
        titanId: titan.id,
        reducedMotion: true,
        ...screen,
      })
      await page.getByRole(
        'button',
        { name: 'Usage' },
      ).click()
      const usage = page.getByRole(
        'dialog',
        { name: 'Usage' },
      )
      await usage.locator('.level-row[data-level="simple"]').waitFor()
      const body = usage.getByRole('tabpanel')

      for (const area of [
        body,
        usage,
      ]) {
        await area.evaluate(element => {
          element.scrollTop = element.scrollHeight
        })
      }

      expect(await body.evaluate(element => element.scrollTop)).toBeGreaterThan(0)
      expect(await usage.evaluate(element => element.scrollHeight - element.clientHeight)).toBe(0)
      const frame = await usage.boundingBox()
      const title = await usage.getByRole(
        'heading',
        { name: 'Usage' },
      ).boundingBox()
      expect(title!.y).toBeGreaterThanOrEqual(frame!.y)
    }
  },
)

test(
  'a newer quota-axi is offered under the accounts, and one click updates it',
  async () => {
    const titan = await app.titan()
    oldQuotaTool()
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
      reducedMotion: true,
    })
    onTestFinished(() => page.close())
    await page.getByRole(
      'button',
      { name: 'Usage' },
    ).click()
    const usage = page.getByRole(
      'dialog',
      { name: 'Usage' },
    )
    const socket = await titan.page()
    const check = () => socket.send({
      name: 'setup',
      args: ['check'],
    })
    await check()
    const offer = usage.getByText('quota-axi 0.1.75 is out')
    await offer.waitFor()
    await usage.getByRole(
      'button',
      {
        name: 'Update',
        exact: true,
      },
    ).click()
    await offer.waitFor({ state: 'detached' })

    const updatedInTerminal = oldQuotaTool()
    await check()
    await offer.waitFor()
    updatedInTerminal()
    await usage.getByRole(
      'button',
      { name: 'Read accounts again' },
    ).click()
    await offer.waitFor({ state: 'detached' })

    oldQuotaTool({ stuck: true })
    await check()
    await offer.waitFor()
    await usage.getByRole(
      'button',
      {
        name: 'Update',
        exact: true,
      },
    ).click()
    await usage.getByRole('alert').filter({ hasText: 'Failed to upgrade quota-axi' })
      .waitFor()
    await offer.waitFor()
  },
)

test(
  'a missing quota-axi is offered under the accounts, and one click installs it and reads the accounts',
  async () => {
    const titan = await app.titan()
    const { accounts } = await titan.owner({
      args: [
        'account',
        'list',
      ],
    }) as { accounts: Record<string, { folder: string }> }
    const login = accounts['claude:test']!.folder
    onTestFinished(async () => {
      rmSync(
        join(
          login,
          'answer.json',
        ),
        { force: true },
      )
      await forgetQuota()
    })
    answerQuota({
      login,
      answer: 'five-hours-going',
    })
    await forgetQuota()
    missingQuotaTool({ stuck: true })
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
      reducedMotion: true,
    })
    onTestFinished(() => page.close())
    await page.getByRole(
      'button',
      { name: 'Usage' },
    ).click()
    const usage = page.getByRole(
      'dialog',
      { name: 'Usage' },
    )
    const socket = await titan.page()
    onTestFinished(() => socket.close())
    await socket.send({
      name: 'setup',
      args: ['check'],
    })
    const offer = usage.getByText('quota-axi is not installed')
    await offer.waitFor()
    const limit = usage.locator('[data-account="claude:test"] [data-limit="session"]')
    expect(await limit.count()).toBe(0)
    const install = usage.getByRole(
      'button',
      {
        name: 'Install',
        exact: true,
      },
    )
    await install.click()
    await usage.getByRole('alert').filter({ hasText: 'npm could not install quota-axi (EACCES)' })
      .waitFor()

    missingQuotaTool()
    await install.click()
    await offer.waitFor({ state: 'detached' })
    await limit.getByText(/46% left/).waitFor()
  },
)

test(
  'a rate-limited account says when Othrys checks it again, with the day only when it is not today',
  async () => {
    const now = '2026-12-23T15:00:00Z'
    const clock = useFakeClock({
      now,
      dateOnly: true,
    })
    const titan = await app.titan()
    const { accounts } = await titan.owner({
      args: [
        'account',
        'list',
      ],
    }) as { accounts: Record<string, { folder: string }> }
    const limited = join(
      accounts['claude:test']!.folder,
      'rate-limited',
    )
    const limitUntil = ({ minutes }: { minutes: number }) => writeFileSync(
      limited,
      new Date(new Date(now).getTime() + minutes * 60_000).toISOString(),
    )
    onTestFinished(async () => {
      rmSync(
        limited,
        { force: true },
      )
      await forgetQuota()
    })
    limitUntil({ minutes: 1 })
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
      reducedMotion: true,
    })
    onTestFinished(() => page.close())
    await page.clock.setFixedTime(new Date(now))

    await page.getByRole(
      'button',
      { name: 'Usage' },
    ).click()
    const usage = page.getByRole(
      'dialog',
      { name: 'Usage' },
    )
    const claude = usage.locator('[data-account="claude:test"]')
    await usage.getByRole(
      'button',
      { name: 'Read accounts again' },
    ).click()
    await claude.getByText(/^Checks again at \d/).waitFor()

    clock.set({ at: '2026-12-23T15:02:00Z' })
    limitUntil({ minutes: 2 * 24 * 60 })
    await usage.getByRole(
      'button',
      { name: 'Read accounts again' },
    ).click()
    await claude.getByText(/^Checks again \S+ at \d/).waitFor()
  },
)

test(
  'a model chip with no fixed account names the account its level starts on now, and every account it may take',
  async () => {
    const titan = await app.titan()
    const previous = savedSettings()
    onTestFinished(() => editSettings({
      change: ({ document }) => {
        document.accounts = previous.accounts
        document.dispatch = previous.dispatch
        document.poleis = previous.poleis
        document.titans = previous.titans
      },
    }))
    const workLogin = mkdtempSync(join(
      tmpdir(),
      'usage-window-work-',
    ))
    onTestFinished(() => rmSync(
      workLogin,
      {
        recursive: true,
        force: true,
      },
    ))
    editSettings({
      change: ({ document }) => {
        document.accounts['claude:work'] = {
          provider: 'claude',
          folder: workLogin,
        }
        document.poleis = {
          personal: {
            folders: [titan.folder({ name: 'personal' })],
            accounts: [
              'claude:work',
              'claude:test',
              'codex:test',
            ],
          },
        }
        document.titans[titan.id]!.polis = 'personal'
        document.dispatch.levels = {
          ...document.dispatch.levels,
          hard: {
            effort: 'medium',
            models: [{ harness: 'claude' }],
          },
        }
      },
    })
    const listed = await titan.owner({
      args: [
        'rule',
        'list',
      ],
    }) as {
      accounts: Record<string, {
        provider: string
        folder: string
      }>
      polis?: { accounts?: string[] }
    }
    const claudes = (listed.polis?.accounts ?? []).filter(name => listed.accounts[name]?.provider === 'claude')
    expect(claudes).toEqual([
      'claude:test',
      'claude:work',
    ])
    const testLogin = listed.accounts['claude:test']!.folder
    onTestFinished(async () => {
      rmSync(
        join(
          testLogin,
          'answer.json',
        ),
        { force: true },
      )
      await forgetQuota()
    })
    answerQuota({
      login: testLogin,
      answer: 'spent',
    })
    answerQuota({
      login: workLogin,
      answer: 'one-hour-in',
    })
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
      reducedMotion: true,
    })
    onTestFinished(() => page.close())

    await page.getByRole(
      'button',
      { name: 'Usage' },
    ).click()
    const usage = page.getByRole(
      'dialog',
      { name: 'Usage' },
    )
    await usage.getByRole(
      'button',
      { name: 'Read accounts again' },
    ).click()
    await usage.locator('[data-level="hard"]').getByRole(
      'button',
      { name: /^default model on claude:work: .* Each start takes the one with the most quota: claude:\w+, claude:\w+$/ },
    )
      .waitFor()
  },
)

test(
  'in the usage window a model drags inside its level and to another one, an account drags to a level scrolled into view, and no drag closes the window',
  async () => {
    const titan = await app.titan()
    const previous = savedSettings()
    onTestFinished(() => editSettings({
      change: ({ document }) => {
        document.dispatch = previous.dispatch
      },
    }))
    const claude = {
      harness: 'claude' as const,
      account: 'claude:test',
    }
    editSettings({
      change: ({ document }) => {
        document.dispatch.levels = {
          premium: {
            effort: 'medium',
            models: [claude],
          },
          hard: {
            effort: 'medium',
            models: [
              claude,
              { harness: 'codex' },
            ],
          },
          medium: {
            effort: 'medium',
            models: [claude],
          },
          simple: {
            effort: 'medium',
            models: [claude],
          },
        }
      },
    })
    const harnesses = ({ level }: { level: 'premium' | 'hard' | 'medium' | 'simple' }) =>
      savedSettings().dispatch.levels?.[level]?.models.map(model => model.harness)
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
      viewport: {
        width: 1280,
        height: 620,
      },
      reducedMotion: true,
    })
    onTestFinished(() => page.close())
    await page.getByRole(
      'button',
      { name: 'Usage' },
    ).click()
    const usage = page.getByRole(
      'dialog',
      { name: 'Usage' },
    )
    const level = ({ name }: { name: string }) => usage.locator(`.level-row[data-level="${name}"]`)
    const chips = ({ name }: { name: string }) => level({ name }).locator('[data-drag-chip]')
    const body = usage.locator('.usage-body')

    const boxOf = async ({ target }: { target: Locator }) => {
      const box = await target.boundingBox()

      if (!box) {
        throw new Error('The dragged chip and its target must be laid out')
      }

      return box
    }

    const lift = async ({ chip }: { chip: Locator }) => {
      const box = await boxOf({ target: chip })
      const x = box.x + 8
      const y = box.y + box.height / 2
      await page.mouse.move(
        x,
        y,
      )
      await page.mouse.down()
      await page.mouse.move(
        x + 12,
        y,
        { steps: 3 },
      )
    }

    const hover = async ({ target }: { target: Locator }) => {
      const box = await boxOf({ target })
      await page.mouse.move(
        box.x + 8,
        box.y + box.height / 2,
        { steps: 5 },
      )
    }

    const showHard = () => level({ name: 'hard' }).evaluate(element => element.scrollIntoView({ block: 'center' }))
    await chips({ name: 'hard' }).nth(1)
      .waitFor()

    await showHard()
    await lift({ chip: chips({ name: 'hard' }).nth(1) })
    await hover({ target: chips({ name: 'hard' }).first() })
    await usage.locator('[data-drop-before]').waitFor()
    await page.mouse.up()
    await until({
      what: 'codex saved first in hard',
      check: () => harnesses({ level: 'hard' })?.join() === 'codex,claude',
    })
    await chips({ name: 'hard' }).first()
      .getByRole(
        'button',
        { name: /^Remove .*codex/ },
      )
      .waitFor()

    await showHard()
    await lift({ chip: chips({ name: 'hard' }).first() })
    await page.keyboard.press('Escape')
    await page.locator('[data-drop]').waitFor({ state: 'detached' })
    await page.mouse.up()
    expect(await usage.isVisible()).toBe(true)

    await lift({ chip: chips({ name: 'hard' }).first() })
    const frame = await boxOf({ target: usage })
    await page.mouse.move(
      frame.x + 40,
      frame.y + frame.height + 20,
      { steps: 5 },
    )
    await page.locator('[data-drop]').waitFor({ state: 'detached' })
    await page.mouse.up()
    expect(await usage.isVisible()).toBe(true)
    expect(harnesses({ level: 'hard' })).toEqual([
      'codex',
      'claude',
    ])

    await level({ name: 'premium' }).evaluate(element => element.scrollIntoView({ block: 'start' }))
    await lift({ chip: chips({ name: 'hard' }).first() })
    await hover({ target: chips({ name: 'premium' }).first() })
    await usage.locator('[data-drop-before]').waitFor()
    await page.mouse.up()
    await until({
      what: 'codex moved from hard to the start of premium',
      check: () => harnesses({ level: 'premium' })?.join() === 'codex,claude' && harnesses({ level: 'hard' })?.join() === 'claude',
    })

    await body.evaluate(element => element.scrollTo({ top: 0 }))
    await lift({ chip: usage.locator('[data-account="codex:test"] [data-drag-chip]') })
    const view = await boxOf({ target: body })
    await page.mouse.move(
      view.x + view.width / 2,
      view.y + view.height - 6,
      { steps: 5 },
    )
    await until({
      what: 'the held chip to scroll the window to its end',
      check: () => body.evaluate(element => (
        element.scrollTop > 0 &&
        element.scrollTop + element.clientHeight >= element.scrollHeight - 1
      )),
    })
    await hover({ target: level({ name: 'simple' }).locator('.level-description') })
    await usage.locator('[data-drop]').filter({ has: page.locator('.level-row[data-level="simple"]') })
      .waitFor()
    await page.mouse.up()
    const choices = usage.getByRole(
      'group',
      { name: 'Which model on codex:test?' },
    )
    await until({
      what: 'the page to take clicks again after the drop',
      check: () => choices.evaluate(menu => {
        let arrived = false
        menu.addEventListener(
          'click',
          () => {
            arrived = true
          },
          { once: true },
        )
        menu.dispatchEvent(new MouseEvent(
          'click',
          { bubbles: true },
        ))

        return arrived
      }),
    })
    await choices.getByRole(
      'button',
      { name: /gpt/ },
    ).first()
      .click()
    await until({
      what: 'the codex account saved at the end of simple',
      check: () => savedSettings().dispatch.levels?.simple?.models.at(-1)?.account === 'codex:test',
    })
    expect(await usage.isVisible()).toBe(true)
  },
)
