// Runs for: apps/server/hypnos, apps/server/app, apps/server/connection, apps/server/cli/commands/hypnos.ts, apps/web/src/hypnos, apps/web/src/chat, apps/web/src/app, apps/web/src/connection, apps/web/src/preferences, apps/web/src/titan, apps/web/src/drawings, apps/web/src/shared, apps/web/src/tasks
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { saveNotificationDevice, removeNotificationDevice, testNotification } from '#notifications/notifications.service.ts'
import { beforeAll, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import { createECDH, randomUUID } from 'node:crypto'
import { useFakeClock } from '../setup/clock.ts'
import { fakeInhibitor } from '../setup/fake-inhibitor.ts'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'
import { nextFrames, openShadows, openTitan, placeWindow, pressInFrame } from '../setup/browser/page.ts'
import type { FrameLocator, Locator, Page } from 'playwright-core'

vi.mock(
  'web-push',
  async () => ({
    ...await vi.importActual<typeof import('web-push')>('web-push'),
    sendNotification: vi.fn(async () => ({
      statusCode: 201,
      headers: {},
      body: '',
    })),
  }),
)

const OVERFLOW_TITANS = 12
const PREFERENCE_TIMEOUT_MS = 60_000
const HEARTBEAT_MS = 3_000
const SAVED_TURNS = 8
const READ_BACK_PX = 1500
const SETTLING_FRAMES = 10

let app: Othrys
let control: Awaited<ReturnType<Othrys['titan']>>
beforeAll(async () => {
  app = await startOthrys({ hypnosKeepAwake: fakeInhibitor().options })
  control = await app.titan()
})
// KEEP: Away wakes every Titan of the server and the page draws them all, so those of earlier tests must be gone.
beforeEach(async () => {
  await app.restart({ restored: control })
  await control.owner({
    args: [
      'hypnos',
      '--end',
    ],
  })
})

interface HeldWrite {
  release?(): void
}

interface PageRequest {
  name?: string
  args?: string[]
}

const EXPECTED_RULES = '--expected-rules='

const writesPreferences = ({ request }: { request: PageRequest }) =>
  request.name === 'hypnos' && !!request.args?.some(arg => arg.startsWith('--rules='))

const holdFirstPreferenceWrite = ({
  page,
  held,
}: {
  page: Page
  held: HeldWrite
}) => page.routeWebSocket(
  /\/ws(\?|$)/,
  socket => {
    const server = socket.connectToServer()
    socket.onMessage(message => {
      const request = JSON.parse(String(message)) as PageRequest

      if (!held.release && writesPreferences({ request })) {
        held.release = () => server.send(message)
      } else {
        server.send(message)
      }
    })
  },
)

const moon = ({ page }: { page: Page }) => page.getByRole(
  'button',
  {
    name: 'Hypnos',
    exact: true,
  },
)

const startButton = ({ page }: { page: Page }) => page.getByRole('dialog').getByRole(
  'button',
  {
    name: 'Start Hypnos',
    exact: true,
  },
)

const addPreference = async ({ page }: { page: Page }) => {
  const dialog = page.getByRole('dialog')
  await dialog.getByRole(
    'button',
    {
      name: 'Add preference',
      exact: true,
    },
  ).click()

  return dialog.getByRole(
    'textbox',
    {
      name: 'Preference',
      exact: true,
    },
  )
}

const startHypnos = async ({ page }: { page: Page }) => {
  await moon({ page }).click()
  await startButton({ page }).click()
}

const openPreferences = async ({ page }: { page: Page }) => {
  await page.getByRole(
    'navigation',
    { name: 'Titan navigation' },
  )
    .locator('[aria-current="page"]')
    .click({ button: 'right' })
  await page.getByRole(
    'menuitem',
    { name: 'Hypnos preferences' },
  ).click()
}

test(
  'preference chips update immediately, keep their controls and belong only to their Titan',
  async () => {
    const titan = await app.titan()
    const other = await app.titan()
    const bulletedRule = '- Atlas: keep the current search results'
    await titan.owner({
      args: [
        'hypnos',
        `--rules=${bulletedRule}\n`,
      ],
    })
    const held: HeldWrite = {}
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
      beforeLoad: ({ page }) => holdFirstPreferenceWrite({
        page,
        held,
      }),
    })

    await openPreferences({ page })
    const dialog = page.getByRole('dialog')
    const fixed = dialog.getByRole(
      'group',
      { name: 'Fixed rules' },
    )
    await fixed.getByText(
      'Never spend real money',
      { exact: true },
    ).waitFor()
    await fixed.getByText(
      'Never delete real data',
      { exact: true },
    ).waitFor()
    expect(await fixed.getByRole('button').count()).toBe(0)
    const suggestionAfterFirst = dialog.getByRole(
      'button',
      {
        name: 'Release when checks pass',
        exact: true,
      },
    )
    const chips = dialog.getByRole(
      'group',
      {
        name: 'Preferences',
        exact: true,
      },
    ).getByRole('button')
    await until({
      what: 'preferences to load',
      check: () => suggestionAfterFirst.isEnabled(),
    })
    const control = await suggestionAfterFirst.elementHandle()
    const order = await chips.allTextContents()
    await suggestionAfterFirst.click()
    expect(await suggestionAfterFirst.getAttribute('aria-pressed')).toBe('true')
    expect(await chips.allTextContents()).toEqual(order)
    await until({
      what: 'the held preference write',
      check: () => held.release,
    })
    expect(await startButton({ page }).isEnabled()).toBe(false)
    expect((await titan.owner({ args: ['hypnos'] })).rules).not.toContain('Release when checks pass')
    held.release!()
    await until({
      what: 'the preference to be saved',
      check: async () => (await titan.owner({ args: ['hypnos'] })).rules.includes('Release when checks pass'),
    })
    expect(await chips.allTextContents()).toEqual(order)
    expect(await suggestionAfterFirst.evaluate(
      (
        element,
        before,
      ) => element === before,
      control,
    )).toBe(true)
    await dialog.getByRole(
      'button',
      {
        name: `Edit ${bulletedRule}`,
        exact: true,
      },
    ).click()
    const field = dialog.getByRole(
      'textbox',
      {
        name: 'Preference',
        exact: true,
      },
    )
    await field.fill('Atlas: ask before changing search')
    await field.press('Enter')
    await until({
      what: 'the inline edit',
      check: async () => (await titan.owner({ args: ['hypnos'] })).rules.includes('Atlas: ask before changing search'),
    })
    await dialog.getByRole(
      'button',
      {
        name: 'Remove Atlas: ask before changing search',
        exact: true,
      },
    ).click()
    await until({
      what: 'the removed preference',
      check: async () => !(await titan.owner({ args: ['hypnos'] })).rules.includes('Atlas:'),
    })
    await dialog.getByRole(
      'button',
      {
        name: 'Close',
        exact: true,
      },
    ).click()
    expect((await titan.owner({ args: ['hypnos'] })).active).toBe(false)
    await page.goto(`http://127.0.0.1:${app.port()}/titan/${other.id}/`)
    await openPreferences({ page })
    await until({
      what: 'the other Titan’s preferences to load',
      check: () => suggestionAfterFirst.isEnabled(),
    })
    expect(await suggestionAfterFirst.getAttribute('aria-pressed')).toBe('false')
    expect((await other.owner({ args: ['hypnos'] })).rules).toBe('')
  },
)

test(
  'a preference waits for its image to load before it is saved',
  async () => {
    const titan = await app.titan()
    const upload = Promise.withResolvers<void>()
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
      beforeLoad: async ({ page }) => {
        await page.route(
          '**/attachments',
          async route => {
            await upload.promise
            await route.fulfill({
              status: 507,
              json: { error: 'No space left for the image.' },
            })
          },
        )
      },
    })
    await openPreferences({ page })
    const dialog = page.getByRole('dialog')
    await dialog.getByRole(
      'button',
      {
        name: 'Add preference',
        exact: true,
      },
    ).click()
    const field = dialog.getByRole(
      'textbox',
      {
        name: 'Preference',
        exact: true,
      },
    )
    await field.fill('Match this chart ')
    await field.evaluate(element => {
      const clipboardData = new DataTransfer()
      clipboardData.items.add(new File(
        ['image'],
        'chart.png',
        { type: 'image/png' },
      ))
      element.dispatchEvent(new ClipboardEvent(
        'paste',
        {
          bubbles: true,
          cancelable: true,
          clipboardData,
        },
      ))
    })
    const waiting = field.locator('[data-source*="/pending-image/"]')
    await waiting.waitFor()
    await field.press('Enter')
    expect(await waiting.count()).toBe(1)
    expect(await startButton({ page }).isEnabled()).toBe(false)
    await dialog.getByRole(
      'combobox',
      { name: 'Search preferences' },
    ).fill('no matching preference')
    await dialog.getByRole(
      'button',
      {
        name: 'Merge when checks pass',
        exact: true,
      },
    ).waitFor({ state: 'detached' })
    expect(await waiting.count()).toBe(1)
    expect(await startButton({ page }).isEnabled()).toBe(false)
    upload.resolve()
    await waiting.waitFor({ state: 'detached' })
    await field.press('Enter')
    await until({
      what: 'the preference to be saved without a placeholder',
      check: async () => (await titan.owner({ args: ['hypnos'] })).rules === 'Match this chart\n',
    })
  },
)

test(
  'a refused preference returns into a blank field opened after it',
  async () => {
    const titan = await app.titan()
    const held: HeldWrite = {}
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
      beforeLoad: ({ page }) => holdFirstPreferenceWrite({
        page,
        held,
      }),
    })
    await openPreferences({ page })
    const dialog = page.getByRole('dialog')
    const add = dialog.getByRole(
      'button',
      {
        name: 'Add preference',
        exact: true,
      },
    )
    const field = dialog.getByRole(
      'textbox',
      {
        name: 'Preference',
        exact: true,
      },
    )
    await add.click()
    await field.fill('Keep an audit trail')
    await field.press('Enter')
    await until({
      what: 'the held preference write',
      check: () => held.release,
    })
    await add.click()
    await field.waitFor()
    await titan.owner({
      args: [
        'hypnos',
        '--rules',
        'Atlas: keep both export formats\n',
      ],
    })
    held.release!()
    await until({
      what: 'the refused text to return',
      check: async () => await field.textContent() === 'Keep an audit trail',
    })
  },
)

test(
  'a conflicting file edit survives and an unsaved preference returns when its window reopens',
  async () => {
    const titan = await app.titan()
    await titan.owner({
      args: [
        'hypnos',
        '--rules',
        'Keep the documentation current\n',
      ],
    })
    let release: (() => void) | undefined
    let observedOutside = false
    const sentBases: string[] = []
    const outside = 'Atlas: keep both export formats\n'
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
      beforeLoad: async ({ page }) => {
        await page.routeWebSocket(
          /\/ws(\?|$)/,
          socket => {
            const server = socket.connectToServer()
            server.onMessage(message => {
              const receipt = JSON.parse(String(message)) as { rules?: string }

              if (receipt.rules === outside) {
                observedOutside = true
              }

              socket.send(message)
            })
            socket.onMessage(message => {
              const request = JSON.parse(String(message)) as PageRequest
              const writes = writesPreferences({ request })

              if (writes) {
                const base = request.args!.find(arg => arg.startsWith(EXPECTED_RULES))!
                sentBases.push(base.slice(EXPECTED_RULES.length))
              }

              if (!release && writes) {
                release = () => server.send(message)
              } else {
                server.send(message)
              }
            })
          },
        )
      },
    })

    await openPreferences({ page })
    const dialog = page.getByRole('dialog')
    await dialog.getByRole(
      'button',
      {
        name: 'Add preference',
        exact: true,
      },
    ).click()
    const field = dialog.getByRole(
      'textbox',
      {
        name: 'Preference',
        exact: true,
      },
    )
    await field.fill('Keep an audit trail')
    await field.press('Enter')
    await until({
      what: 'the delayed preference write',
      check: () => release,
    })
    await dialog.getByRole(
      'button',
      {
        name: 'Merge when checks pass',
        exact: true,
      },
    ).click()
    await dialog.getByRole(
      'button',
      {
        name: 'Close',
        exact: true,
      },
    ).click()
    await titan.owner({
      args: [
        'hypnos',
        '--rules',
        outside,
      ],
    })
    await openPreferences({ page })
    await until({
      what: 'the external preference read before queued writes resume',
      check: () => observedOutside,
    })
    release!()
    await dialog.getByRole('alert').filter({ hasText: 'preferences changed' })
      .waitFor()
    await until({
      what: 'both queued preference attempts',
      check: () => sentBases.length === 2,
    })
    expect(sentBases).toEqual([
      'Keep the documentation current\n',
      'Keep the documentation current\nKeep an audit trail\n',
    ])
    expect((await titan.owner({ args: ['hypnos'] })).rules).toBe(outside)
    await until({
      what: 'the preserved preference draft',
      check: async () => await field.textContent() === 'Keep an audit trail',
    })
    await until({
      what: 'the refused queued preview to disappear',
      check: async () => await dialog.getByRole(
        'button',
        {
          name: 'Merge when checks pass',
          exact: true,
        },
      ).getAttribute('aria-pressed') === 'false',
    })
    await field.press('Enter')
    await until({
      what: 'both the file edit and the retried preference',
      check: async () => (await titan.owner({ args: ['hypnos'] })).rules === `${outside}Keep an audit trail\n`,
    })
  },
)

test(
  'an uncertain preference holds dependent edits until its saved outcome arrives',
  async () => {
    const titan = await app.titan()
    let release: (() => void) | undefined
    let writes = 0
    let pongs = 0
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
      beforeLoad: async ({ page }) => {
        await page.clock.install()
        await page.routeWebSocket(
          /\/ws(\?|$)/,
          socket => {
            const server = socket.connectToServer()
            server.onMessage(message => {
              if (JSON.parse(String(message)).type === 'pong') {
                pongs++
              }

              socket.send(message)
            })
            socket.onMessage(message => {
              const request = JSON.parse(String(message)) as PageRequest

              if (writesPreferences({ request })) {
                writes++

                if (!release) {
                  release = () => server.send(message)

                  return
                }
              }

              server.send(message)
            })
          },
        )
      },
    })
    await openPreferences({ page })
    const dialog = page.getByRole('dialog')
    const merge = dialog.getByRole(
      'button',
      {
        name: 'Merge when checks pass',
        exact: true,
      },
    )
    const releaseChoice = dialog.getByRole(
      'button',
      {
        name: 'Release when checks pass',
        exact: true,
      },
    )
    await merge.click()
    await until({
      what: 'the held preference write',
      check: () => release,
    })
    await releaseChoice.click()

    for (let waited = 0; waited <= PREFERENCE_TIMEOUT_MS; waited += HEARTBEAT_MS) {
      const answered = pongs
      await page.clock.fastForward(HEARTBEAT_MS)
      await until({
        what: 'the heartbeat response during the preference delay',
        check: () => pongs > answered,
      })
    }

    await until({
      what: 'the uncertain preference controls to freeze',
      check: async () => !(await merge.isEnabled()),
    })
    expect(await releaseChoice.isEnabled()).toBe(false)
    expect(await startButton({ page }).isEnabled()).toBe(false)
    expect(await dialog.getByRole(
      'button',
      {
        name: 'Add preference',
        exact: true,
      },
    ).isEnabled()).toBe(false)
    expect(writes).toBe(1)
    expect((await titan.owner({ args: ['hypnos'] })).rules).toBe('')
    release!()
    await until({
      what: 'the late preference save to resolve uncertainty',
      check: () => merge.isEnabled(),
    })
    expect(await merge.getAttribute('aria-pressed')).toBe('true')
    expect(await releaseChoice.getAttribute('aria-pressed')).toBe('false')
    await merge.click()
    await until({
      what: 'the confirmed preference to be removed',
      check: async () => (await titan.owner({ args: ['hypnos'] })).rules === '',
    })
  },
)

test.each([
  { submit: 'Enter' },
  { submit: 'blur' },
])(
  'Start Hypnos stays disabled until a preference refused after $submit returns to the editor',
  async ({ submit }) => {
    const titan = await app.titan()
    const original = await titan.owner({
      args: [
        'hypnos',
        '--rules',
        'Keep the original rule\n',
      ],
    })
    let wrote = false
    const held: HeldWrite = {}
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
      beforeLoad: ({ page }) => page.routeWebSocket(
        /\/ws(\?|$)/,
        socket => {
          const server = socket.connectToServer()
          socket.onMessage(message => {
            const request = JSON.parse(String(message)) as PageRequest

            if (writesPreferences({ request })) {
              wrote = true
            }

            if (wrote && request.name === 'hypnos' && request.args?.length === 0 && !held.release) {
              held.release = () => server.send(message)
            } else {
              server.send(message)
            }
          })
        },
      ),
    })
    await moon({ page }).click()
    const dialog = page.getByRole('dialog')
    const field = await addPreference({ page })
    const start = startButton({ page })
    await field.fill('Keep the rejected draft')
    writeFileSync(
      original.rulesFile,
      'Keep the replacement rule\n',
    )

    if (submit === 'Enter') {
      await field.press('Enter')
    } else {
      await field.blur()
    }

    await until({
      what: 'the recovery read after a refused preference',
      check: () => held.release,
    })
    await dialog.getByRole('alert').filter({ hasText: 'preferences changed' })
      .waitFor()
    expect(await start.isEnabled()).toBe(false)
    expect((await titan.owner({ args: ['hypnos'] })).active).toBe(false)
    held.release!()
    await field.waitFor()
    expect(await field.innerText()).toBe('Keep the rejected draft')
    await dialog.getByRole(
      'button',
      { name: 'Edit Keep the replacement rule' },
    ).waitFor()
    await until({
      what: 'confirmation to be available after restoring the rejected preference',
      check: () => start.isEnabled(),
    })
    expect((await titan.owner({ args: ['hypnos'] })).active).toBe(false)
  },
)

test.each([
  {
    pushedBeforeStart: false,
    name: 'Start Hypnos waits for the visible preference and a conflict keeps Away off until the owner retries',
  },
  {
    pushedBeforeStart: true,
    name: 'Start Hypnos reveals a replacement pushed while editing the only filtered preference',
  },
])(
  '$name',
  async ({ pushedBeforeStart }) => {
    const titan = await app.titan()
    await titan.owner({
      args: [
        'hypnos',
        '--rules',
        'Publish the weekly digest\n',
      ],
    })
    const held: HeldWrite = {}
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
      beforeLoad: async ({ page }) => {
        if (!pushedBeforeStart) {
          await holdFirstPreferenceWrite({
            page,
            held,
          })
        }
      },
    })
    await moon({ page }).click()
    const dialog = page.getByRole('dialog')
    const start = startButton({ page })
    const search = dialog.getByRole(
      'combobox',
      { name: 'Search preferences' },
    )
    const original = dialog.getByRole(
      'button',
      { name: 'Edit Publish the weekly digest' },
    )
    await original.waitFor()
    await search.fill('weekly digest')
    await original.click()
    const field = dialog.getByRole(
      'textbox',
      {
        name: 'Preference',
        exact: true,
      },
    )
    await field.fill('Ask before publishing')

    if (!pushedBeforeStart) {
      await start.click()
      await until({
        what: 'the preference sent by Start Hypnos',
        check: () => held.release,
      })
      expect(await start.isEnabled()).toBe(false)
      expect((await titan.owner({ args: ['hypnos'] })).active).toBe(false)
    }

    await titan.owner({
      args: [
        'hypnos',
        '--rules',
        'Keep the changelog current\n',
      ],
    })

    if (pushedBeforeStart) {
      await original.waitFor({ state: 'detached' })
      expect(await search.inputValue()).toBe('weekly digest')
      await start.click()
    } else {
      held.release!()
    }

    const warning = pushedBeforeStart ? 'Review the latest preferences' : 'preferences changed'
    await dialog.getByRole('alert').filter({ hasText: warning })
      .waitFor()
    await field.waitFor()
    expect(await field.innerText()).toBe('Ask before publishing')
    await dialog.getByRole(
      'button',
      { name: 'Edit Keep the changelog current' },
    ).waitFor()
    expect(await titan.owner({ args: ['hypnos'] })).toMatchObject({
      active: false,
      rules: 'Keep the changelog current\n',
    })
    await start.click()
    await dialog.waitFor({ state: 'detached' })
    await until({
      what: 'the retried preference saved before Away starts',
      check: async () => {
        const saved = await titan.owner({ args: ['hypnos'] })

        return saved.active && saved.rules === 'Keep the changelog current\nAsk before publishing\n'
      },
    })
  },
)

test.each([
  { stage: 'a save' },
  { stage: 'verification' },
])(
  'closing preferences during $stage cancels the start and keeps the edit',
  async ({ stage }) => {
    const titan = await app.titan()
    const rule = 'Keep a local copy'
    const savedRules = `${rule}\n`

    if (stage === 'verification') {
      await titan.owner({
        args: [
          'hypnos',
          '--rules',
          savedRules,
        ],
      })
    }

    let releaseWrite: (() => void) | undefined
    let holdNextRead = false
    let readId: string | undefined
    let releaseVerification: (() => void) | undefined
    let starts = 0
    const nextRule = 'Keep the confirmation record'
    const nextRules = `${savedRules}${nextRule}\n`
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
      beforeLoad: ({ page }) => page.routeWebSocket(
        /\/ws(\?|$)/,
        socket => {
          const server = socket.connectToServer()
          socket.onMessage(message => {
            const request = JSON.parse(String(message)) as PageRequest & { id: string }

            if (request.name === 'hypnos' && request.args?.includes('--start')) {
              starts++
            }

            if (stage === 'a save' && !releaseWrite && writesPreferences({ request })) {
              releaseWrite = () => server.send(message)

              return
            }

            if (holdNextRead && request.name === 'hypnos' && request.args?.length === 0) {
              holdNextRead = false
              readId = request.id
            }

            server.send(message)
          })
          server.onMessage(message => {
            const receipt = JSON.parse(String(message)) as {
              type?: string
              id?: string
              rules?: string
            }

            if (receipt.type === 'receipt' && receipt.id === readId && receipt.rules === savedRules) {
              releaseVerification = () => socket.send(message)

              return
            }

            socket.send(message)
          })
        },
      ),
    })
    await openPreferences({ page })
    const dialog = page.getByRole('dialog')
    const savedChip = dialog.getByRole(
      'button',
      { name: `Edit ${rule}` },
    )
    const start = startButton({ page })

    if (stage === 'a save') {
      const field = await addPreference({ page })
      await field.fill(rule)
      await start.click()
      await until({
        what: 'the held preference write',
        check: () => releaseWrite,
      })
      await page.keyboard.press('Escape')
      await dialog.waitFor({ state: 'detached' })
      holdNextRead = true
      releaseWrite!()
    } else {
      await savedChip.waitFor()
      holdNextRead = true
      await start.click()
    }

    await until({
      what: 'a matching response to the abandoned confirmation read',
      check: () => releaseVerification,
    })

    if (stage === 'verification') {
      await page.keyboard.press('Escape')
      await dialog.waitFor({ state: 'detached' })
    }

    await moon({ page }).click()
    await savedChip.waitFor()
    releaseVerification!()
    await titan.owner({
      args: [
        'hypnos',
        '--rules',
        nextRules,
      ],
    })
    const refreshed = dialog.getByRole(
      'button',
      { name: `Edit ${nextRule}` },
    )
    await until({
      what: 'the reopened window to receive the next preferences read or send a late start',
      check: async () => starts > 0 || await refreshed.isVisible(),
    })
    expect(starts).toBe(0)
    expect((await titan.owner({ args: ['hypnos'] })).active).toBe(false)
  },
)

test(
  'a connection lost while checking preferences leaves Away off until the owner starts again',
  async () => {
    const titan = await app.titan()
    await titan.owner({
      args: [
        'hypnos',
        '--rules',
        'Publish the weekly digest\n',
      ],
    })
    let dropsNextRead = false
    let starts = 0
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
      beforeLoad: ({ page }) => page.routeWebSocket(
        /\/ws(\?|$)/,
        socket => {
          const server = socket.connectToServer()
          socket.onMessage(message => {
            const request = JSON.parse(String(message)) as PageRequest

            if (request.name === 'hypnos' && request.args?.includes('--start')) {
              starts++
            }

            if (dropsNextRead && request.name === 'hypnos' && request.args?.length === 0) {
              dropsNextRead = false
              void socket.close()

              return
            }

            server.send(message)
          })
        },
      ),
    })
    await moon({ page }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByRole(
      'button',
      { name: 'Edit Publish the weekly digest' },
    ).waitFor()
    const start = startButton({ page })
    dropsNextRead = true
    await start.click()
    await dialog.getByRole('alert').filter({ hasText: 'Send interrupted' })
      .waitFor()
    await until({
      what: 'Start Hypnos to be available after reconnecting',
      check: () => start.isEnabled(),
    })
    expect(starts).toBe(0)
    expect((await titan.owner({ args: ['hypnos'] })).active).toBe(false)
    await start.click()
    await until({
      what: 'the start confirmed after reconnecting',
      check: async () => (await titan.owner({ args: ['hypnos'] })).active,
    })
  },
)

test(
  'a check left behind by closing preferences keeps the search typed after reopening',
  async () => {
    const titan = await app.titan()
    const saved = await titan.owner({
      args: [
        'hypnos',
        '--rules',
        'Publish the weekly digest\n',
      ],
    })
    let holdsNextRead = false
    let release: (() => void) | undefined
    let readings = 0
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
      beforeLoad: ({ page }) => page.routeWebSocket(
        /\/ws(\?|$)/,
        socket => {
          const server = socket.connectToServer()
          server.onMessage(message => {
            const receipt = JSON.parse(String(message)) as { rules?: string }

            if (receipt.rules !== undefined) {
              readings++
            }

            socket.send(message)
          })
          socket.onMessage(message => {
            const request = JSON.parse(String(message)) as PageRequest

            if (holdsNextRead && request.name === 'hypnos' && request.args?.length === 0) {
              holdsNextRead = false
              release = () => server.send(message)
            } else {
              server.send(message)
            }
          })
        },
      ),
    })
    await moon({ page }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByRole(
      'button',
      { name: 'Edit Publish the weekly digest' },
    ).waitFor()
    holdsNextRead = true
    await startButton({ page }).click()
    await until({
      what: 'the held check of the saved preferences',
      check: () => release,
    })
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'detached' })
    const readBeforeReopening = readings
    await moon({ page }).click()
    await until({
      what: 'the reopened window to read the preferences',
      check: () => readings > readBeforeReopening,
    })
    const search = dialog.getByRole(
      'combobox',
      { name: 'Search preferences' },
    )
    await search.fill('changelog')
    writeFileSync(
      saved.rulesFile,
      'Keep the changelog current\n',
    )
    release!()
    await dialog.getByRole(
      'button',
      { name: 'Edit Keep the changelog current' },
    ).waitFor()
    await nextFrames({
      page,
      count: SETTLING_FRAMES,
    })
    expect(await search.inputValue()).toBe('changelog')
    expect(await dialog.getByRole('alert').count()).toBe(0)
    expect((await titan.owner({ args: ['hypnos'] })).active).toBe(false)
  },
)

test(
  'an open window follows Away started elsewhere and I’m back ends it while a preference is still saving',
  async () => {
    const titan = await app.titan()
    const saved = await titan.owner({
      args: [
        'hypnos',
        '--rules',
        'Publish the weekly digest\n',
      ],
    })
    const held: HeldWrite = {}
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
      beforeLoad: ({ page }) => holdFirstPreferenceWrite({
        page,
        held,
      }),
    })
    await moon({ page }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByRole(
      'button',
      { name: 'Edit Publish the weekly digest' },
    ).waitFor()
    writeFileSync(
      saved.rulesFile,
      'Keep the changelog current\n',
    )
    await startButton({ page }).click()
    const warning = dialog.getByRole('alert').filter({ hasText: 'before starting Hypnos' })
    await warning.waitFor()
    await titan.owner({
      args: [
        'hypnos',
        '--start',
      ],
    })
    const back = dialog.getByRole(
      'button',
      {
        name: 'I’m back',
        exact: true,
      },
    )
    await back.waitFor()
    await warning.waitFor({ state: 'detached' })
    const field = await addPreference({ page })
    await field.fill('Keep a local copy')
    await field.press('Enter')
    await until({
      what: 'the held preference write',
      check: () => held.release,
    })
    await back.click()
    await dialog.waitFor({ state: 'detached' })
    await until({
      what: 'Away to end before the preference is saved',
      check: async () => !(await titan.owner({ args: ['hypnos'] })).active,
    })
    expect((await titan.owner({ args: ['hypnos'] })).rules).toBe('Keep the changelog current\n')
    held.release!()
    await until({
      what: 'the preference saved after Away ended',
      check: async () => (await titan.owner({ args: ['hypnos'] })).rules === 'Keep the changelog current\nKeep a local copy\n',
    })
  },
)

test(
  'repeated confirmation sends one start and retry after refusal keeps its event through reconnect',
  async () => {
    const titan = await app.titan()
    let release: (() => void) | undefined
    const attempts: string[][] = []
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
      beforeLoad: ({ page }) => page.routeWebSocket(
        /\/ws(\?|$)/,
        socket => {
          const server = socket.connectToServer()
          socket.onMessage(message => {
            const request = JSON.parse(String(message)) as PageRequest

            if (request.name === 'hypnos' && request.args?.includes('--start')) {
              attempts.push(request.args)

              if (!release) {
                release = () => server.send(message)

                return
              }

              if (attempts.length === 2) {
                void socket.close()

                return
              }
            }

            server.send(message)
          })
        },
      ),
    })
    await moon({ page }).click()
    const start = startButton({ page })
    await start.dblclick()
    await until({
      what: 'the held start',
      check: () => release,
    })
    const sky = page.getByRole(
      'region',
      {
        name: 'Hypnos',
        exact: true,
      },
    )
    await sky.getByRole(
      'button',
      { name: 'Checking…' },
    ).waitFor()
    await titan.owner({
      args: [
        'hypnos',
        '--start',
      ],
    })
    await titan.owner({
      args: [
        'hypnos',
        '--end',
      ],
    })
    release!()
    await page.getByRole('alert').filter({ hasText: 'Hypnos changed before this action arrived' })
      .waitFor()
    await sky.waitFor({ state: 'hidden' })
    expect(attempts).toHaveLength(1)
    await startHypnos({ page })
    await sky.getByRole(
      'button',
      { name: 'I’m back' },
    ).waitFor()
    expect(attempts).toHaveLength(3)
    expect(attempts[2]).toEqual(attempts[1])
    expect((await titan.owner({ args: ['hypnos'] })).active).toBe(true)
  },
)

test(
  'the phone moon shows the selected rules and asks again if the file changes before confirmation',
  async () => {
    const titan = await app.titan()
    const saved = await titan.owner({
      args: [
        'hypnos',
        '--rules',
        'Ask before publishing\n',
      ],
    })
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
      viewport: {
        width: 390,
        height: 844,
      },
      touch: true,
    })
    await moon({ page }).tap()
    const dialog = page.getByRole('dialog')
    await dialog.getByText(
      'Never spend real money',
      { exact: true },
    ).waitFor()
    await dialog.getByText(
      'Never delete real data',
      { exact: true },
    ).waitFor()
    await dialog.getByRole(
      'button',
      { name: 'Edit Ask before publishing' },
    ).waitFor()
    expect((await titan.owner({ args: ['hypnos'] })).active).toBe(false)
    writeFileSync(
      saved.rulesFile,
      'Ask before merging\n',
    )
    const start = startButton({ page })
    await start.tap()
    await dialog.getByRole(
      'button',
      { name: 'Edit Ask before merging' },
    ).waitFor()
    await dialog.getByRole('alert').waitFor()
    expect((await titan.owner({ args: ['hypnos'] })).active).toBe(false)
    await start.tap()
    await dialog.waitFor({ state: 'detached' })
    await until({
      what: 'confirmed phone start',
      check: async () => (await titan.owner({ args: ['hypnos'] })).active,
    })
    const other = await app.titan()
    await page.goto(`http://127.0.0.1:${app.port()}/titan/${other.id}/`)
    await page.getByRole(
      'button',
      { name: 'Hypnos preferences' },
    ).tap()
    expect(await start.count()).toBe(0)
    await dialog.getByRole(
      'button',
      { name: 'I’m back' },
    ).tap()
    await dialog.waitFor({ state: 'detached' })
    await until({
      what: 'Away to end for the first Titan',
      check: async () => !(await titan.owner({ args: ['hypnos'] })).active,
    })
  },
)

test(
  'the moon opens preferences, Start Hypnos keeps the native composer and messages do not end Away',
  async () => {
    const titan = await app.titan()
    const work = app.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Keep the guide running'),
      reply: 'Guide checked.',
      hold: true,
    })

    try {
      await titan.owner({
        args: [
          'task',
          'create',
          '--no-start',
          '--title',
          'Task guide',
          '--key',
          'guide',
          '--brief',
          'Keep the guide running',
          '--folder',
          titan.folder({ name: 'guide' }),
        ],
      })
      await titan.owner({
        args: [
          'task',
          'create',
          '--no-start',
          '--title',
          'Quiet waiting task',
          '--key',
          'quiet',
        ],
      })
      await titan.owner({
        args: [
          'task',
          'start',
          'guide',
          '--harness',
          'claude',
        ],
      })
      const page = await openTitan({
        port: app.port(),
        titanId: titan.id,
        reducedMotion: true,
      })
      const editor = page.locator('[data-titan-workspace][data-active=true] .titan-chat .composer-text')
      await editor.fill('A thought while away')
      const original = await editor.elementHandle()
      await moon({ page }).click()
      const dialog = page.getByRole('dialog')
      const search = dialog.getByRole(
        'combobox',
        { name: 'Search preferences' },
      )
      await search.fill('Merge')
      await search.press('Enter')
      await search.press('Escape')
      await page.keyboard.press('Escape')
      await dialog.waitFor({ state: 'detached' })
      expect((await titan.owner({ args: ['hypnos'] })).active).toBe(false)
      expect(await editor.innerText()).toBe('A thought while away')
      await startHypnos({ page })
      const sky = page.getByRole(
        'region',
        {
          name: 'Hypnos',
          exact: true,
        },
      )
      await sky.waitFor()
      await sky.getByRole(
        'button',
        { name: /Open task Task guide/ },
      ).waitFor()
      expect(await sky.getByRole(
        'button',
        { name: /Quiet waiting task/ },
      ).count()).toBe(0)
      const active = await titan.owner({ args: ['hypnos'] })
      expect(active.active).toBe(true)
      await page.locator('[data-hypnos-composer] .hypnos-composer-trigger').click()
      const field = page.locator('[data-hypnos-composer] .composer-text')
      expect(await field.innerText()).toBe('A thought while away')
      const closeComposer = page.getByRole(
        'button',
        {
          name: 'Close composer',
          exact: true,
        },
      )
      await closeComposer.click()
      await field.waitFor({ state: 'hidden' })
      await page.keyboard.press('ControlOrMeta+l')
      await field.waitFor()
      expect(await original!.evaluate(element => document.activeElement === element)).toBe(true)
      expect(await field.innerText()).toBe('A thought while away')
      await closeComposer.click()
      await sky.getByRole(
        'button',
        { name: /Open task Task guide/ },
      ).click()
      await sky.waitFor({ state: 'hidden' })
      expect(await original!.evaluate(element => element.isConnected)).toBe(true)
      expect((await titan.owner({ args: ['hypnos'] })).active).toBe(true)
      await page.getByRole(
        'button',
        {
          name: 'Open Hypnos',
          exact: true,
        },
      ).click()
      await sky.waitFor()
      await page.locator('[data-hypnos-composer] .hypnos-composer-trigger').click()
      expect(await field.evaluate(
        (
          element,
          before,
        ) => element === before,
        original,
      )).toBe(true)
      expect(await field.innerText()).toBe('A thought while away')
      await field.press('Enter')
      await until({
        what: 'the normal Titan delivery',
        check: () => app.claude.sessions.some(session => session.env.OTHRYS_ACTOR === 'titan'
          && session.env.OTHRYS_TITAN === titan.id && session.received.some(text => text.includes('A thought while away'))),
      })
      expect((await titan.owner({ args: ['hypnos'] })).period.id).toBe(active.period.id)
      await page.getByRole(
        'button',
        {
          name: 'I’m back',
          exact: true,
        },
      ).click()
      await sky.waitFor({ state: 'hidden' })
      await until({
        what: 'the confirmed global end',
        check: async () => !(await titan.owner({ args: ['hypnos'] })).active,
      })
      expect(await original!.evaluate(element => element.isConnected)).toBe(true)
      expect(await page.locator('html').getAttribute('data-hypnos-sky')).toBe(null)
    } finally {
      work.release()
      await until({
        what: 'the held guide turn to finish',
        check: async () => {
          const card = await titan.task({ key: 'guide' })

          return (card.sessionActivity ?? card.activity) !== 'working'
        },
      })
      await titan.owner({
        args: [
          'hypnos',
          '--end',
        ],
      })
    }
  },
)

test(
  'a reader scrolled back in the chat returns from the sky to the same message at the same place',
  async () => {
    const titan = await app.titan()

    for (let turn = 1; turn <= SAVED_TURNS; turn++) {
      const question = `Release question ${turn}`
      app.claude.plan({
        titan: titan.id,
        match: ({ text }) => text.includes(question),
        reply: `Answer ${turn}. ${'The release notes are drafted and the migration ran without errors. '.repeat(40)}`,
      })
      const session = await titan.chat({ text: question })
      await until({
        what: `Titan to finish answer ${turn}`,
        check: () => session.answered === session.received.length,
      })
    }

    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
      reducedMotion: true,
    })
    const workspace = page.locator('[data-titan-workspace][data-active=true]')
    const chat = workspace.getByRole(
      'region',
      {
        name: 'Titan conversation',
        exact: true,
      },
    )
    await chat.getByText(`Answer ${SAVED_TURNS}.`).waitFor()
    await nextFrames({
      page,
      count: SETTLING_FRAMES,
    })
    const editor = await workspace.locator('.titan-chat .composer-text').elementHandle()

    const firstRowInView = () => chat.evaluate(element => {
      const top = element.getBoundingClientRect().top
      const rows = [...element.querySelectorAll<HTMLElement>('[data-entry-id]')]
      const index = rows.findIndex(row => row.getBoundingClientRect().bottom > top)

      return {
        index,
        id: rows[index]?.dataset.entryId,
        top: rows[index]?.getBoundingClientRect().top ?? NaN,
      }
    })

    await chat.hover()
    await page.mouse.wheel(
      0,
      -READ_BACK_PX,
    )
    await workspace.getByRole(
      'button',
      { name: 'Jump to latest' },
    ).waitFor()
    await nextFrames({
      page,
      count: SETTLING_FRAMES,
    })
    const reading = await firstRowInView()
    expect(reading.index).toBeGreaterThan(0)
    expect(reading.id).toBeTruthy()

    await startHypnos({ page })
    const sky = page.getByRole(
      'region',
      {
        name: 'Hypnos',
        exact: true,
      },
    )
    await sky.waitFor()
    await chat.waitFor({ state: 'hidden' })
    await nextFrames({
      page,
      count: SETTLING_FRAMES,
    })
    await sky.getByRole(
      'button',
      {
        name: 'I’m back',
        exact: true,
      },
    ).click()
    await sky.waitFor({ state: 'hidden' })
    await page.getByRole(
      'button',
      {
        name: 'Titan chat',
        exact: true,
      },
    ).click()
    await chat.waitFor()
    await nextFrames({
      page,
      count: SETTLING_FRAMES,
    })

    const returned = await firstRowInView()
    expect(returned.id).toBe(reading.id)
    expect(Math.abs(returned.top - reading.top)).toBeLessThanOrEqual(1)
    expect(await workspace.locator('.titan-chat .composer-text').evaluate(
      (
        element,
        before,
      ) => element === before,
      editor,
    )).toBe(true)
    await until({
      what: 'the confirmed global end',
      check: async () => !(await titan.owner({ args: ['hypnos'] })).active,
    })
  },
)

test(
  'the chat composer lines up with the messages on its own background before and after the sky',
  async () => {
    const titan = await app.titan()
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
      reducedMotion: true,
    })
    const chat = page.locator('[data-titan-workspace][data-active=true]').getByRole(
      'complementary',
      { name: 'Titan’s chat' },
    )

    const composerPlace = () => chat.evaluate(element => {
      const messages = element.querySelector('.chat-stream')!.getBoundingClientRect()
      const composer = element.querySelector('.composer')!
      const box = composer.getBoundingClientRect()
      const sample = document.createElement('span')
      sample.style.backgroundColor = 'var(--color-composer)'
      document.body.appendChild(sample)
      const themeBackground = getComputedStyle(sample).backgroundColor
      sample.remove()

      return {
        leftOfMessages: Math.abs(Math.round(box.left - messages.left)),
        rightOfMessages: Math.abs(Math.round(box.right - messages.right)),
        gapBelow: Math.round(element.getBoundingClientRect().bottom - box.bottom),
        ownBackground: getComputedStyle(composer).backgroundColor === themeBackground,
      }
    })

    const inOrdinaryChat = {
      leftOfMessages: 0,
      rightOfMessages: 0,
      gapBelow: 12,
      ownBackground: true,
    }
    await chat.waitFor()
    await expect.poll(composerPlace).toEqual(inOrdinaryChat)

    await startHypnos({ page })
    const sky = page.getByRole(
      'region',
      {
        name: 'Hypnos',
        exact: true,
      },
    )
    await sky.waitFor()
    await sky.getByRole(
      'button',
      {
        name: 'I’m back',
        exact: true,
      },
    ).click()
    await sky.waitFor({ state: 'hidden' })
    await page.getByRole(
      'button',
      {
        name: 'Titan chat',
        exact: true,
      },
    ).click()
    await expect.poll(composerPlace).toEqual(inOrdinaryChat)
    await until({
      what: 'the confirmed global end',
      check: async () => !(await titan.owner({ args: ['hypnos'] })).active,
    })
  },
)

test(
  'the sky fits phone and desktop, follows local solar time and stops its minute clock while hidden',
  async () => {
    vi.stubEnv(
      'TZ',
      'UTC',
    )
    onTestFinished(() => {
      vi.unstubAllEnvs()
    })
    let clockFails = false
    let unansweredClockReads = new Set<string>()
    const noon = new Date(
      2030,
      5,
      21,
      12,
    ).toISOString()
    const serverClock = useFakeClock({
      now: noon,
      dateOnly: true,
    })
    const titan = await app.titan()
    await titan.owner({
      args: [
        'hypnos',
        '--start',
      ],
    })
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
      viewport: {
        width: 390,
        height: 844,
      },
      touch: true,
      beforeLoad: async ({ page }) => {
        await page.addInitScript(() => {
          Object.defineProperty(
            navigator,
            'windowControlsOverlay',
            {
              value: Object.assign(
                new EventTarget(),
                { visible: true },
              ),
            },
          )
        })
        await page.clock.install({ time: new Date(Date.parse(noon) - 12 * 60 * 60_000) })
        await page.routeWebSocket(
          /\/ws(\?|$)/,
          socket => {
            const server = socket.connectToServer()
            const unanswered = new Set<string>()
            unansweredClockReads = unanswered
            server.onMessage(message => {
              unanswered.delete(JSON.parse(String(message)).id)
              socket.send(message)
            })
            socket.onMessage(message => {
              const request = JSON.parse(String(message))
              const readsClock = request.name === 'hypnos' && request.args?.includes('--clock')

              if (readsClock && clockFails) {
                server.send(JSON.stringify({
                  ...request,
                  args: ['--invalid-clock-read'],
                }))

                return
              }

              if (readsClock) {
                unanswered.add(request.id)
              }

              server.send(message)
            })
          },
        )
      },
    })
    const sky = page.getByRole(
      'region',
      {
        name: 'Hypnos',
        exact: true,
      },
    )
    await sky.waitFor()
    const windowColor = () => page.evaluate(() => ({
      chrome: document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')?.content,
      page: getComputedStyle(document.documentElement).getPropertyValue('--color-background')
        .trim(),
    }))

    const expectWindowColor = async () => {
      const color = await windowColor()
      expect(color.chrome).toBe(color.page)

      return color.page
    }

    await until({
      what: 'the sky to show the host daylight',
      check: async () => await sky.getAttribute('data-sky') === 'day',
    })
    const daylightColor = await expectWindowColor()

    for (const width of [
      390,
      1440,
    ]) {
      await page.setViewportSize({
        width,
        height: 900,
      })

      for (const colorScheme of [
        'light',
        'dark',
      ] as const) {
        await page.emulateMedia({ colorScheme })
        const fits = await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)
        expect(fits).toBe(true)
        const empty = sky.getByText(
          'Nothing is running',
          { exact: true },
        )
        expect(await empty.isVisible()).toBe(true)
      }
    }

    const body = sky.locator('.hypnos-celestial')
    expect(await sky.getAttribute('data-sky')).toBe('day')
    const first = await body.getAttribute('style')
    await placeWindow({
      page,
      visible: false,
      front: false,
    })
    serverClock.set({ at: new Date(Date.parse(noon) + 120_000).toISOString() })
    await page.clock.fastForward(120_000)
    expect(await body.getAttribute('style')).toBe(first)
    await placeWindow({
      page,
      visible: true,
      front: true,
    })
    await until({
      what: 'the sky to catch up on return',
      check: async () => await body.getAttribute('style') !== first,
    })
    clockFails = true
    // A page that heard nothing since the jump reconnects on return, and its clock read can follow the change seen above.
    await until({
      what: 'the clock reads already sent to be answered',
      check: () => unansweredClockReads.size === 0,
    })
    const synced = await body.getAttribute('style')
    serverClock.set({ at: new Date(Date.parse(noon) - 12 * 60 * 60_000).toISOString() })
    await page.clock.fastForward(60_000)
    await until({
      what: 'failed clock reads to retain the host phase and advance monotonically',
      check: async () => await body.getAttribute('style') !== synced,
    })
    expect(await sky.getAttribute('data-sky')).toBe('day')
    const clockNotice = page.getByRole('alert').filter({ hasText: 'The computer clock could not be read' })
    await clockNotice.getByRole(
      'button',
      {
        name: 'Dismiss',
        exact: true,
      },
    ).click()
    await clockNotice.waitFor({ state: 'detached' })
    const dismissed = await body.getAttribute('style')
    await page.clock.fastForward(60_000)
    await until({
      what: 'another failed clock read after the notice was dismissed',
      check: async () => await body.getAttribute('style') !== dismissed,
    })
    expect(await clockNotice.count()).toBe(0)
    expect(await sky.getAttribute('data-sky')).toBe('day')
    expect(await page.locator('[data-hypnos-composer] .hypnos-composer-trigger').isVisible()).toBe(true)
    const failed = await body.getAttribute('style')
    clockFails = false
    serverClock.set({ at: new Date(Date.parse(noon) + 60 * 60_000).toISOString() })
    await page.clock.fastForward(60_000)
    await until({
      what: 'a good clock read to clear the error',
      check: async () => await body.getAttribute('style') !== failed,
    })
    clockFails = true
    await page.clock.fastForward(60_000)
    await clockNotice.waitFor()
    clockFails = false
    serverClock.set({ at: new Date(Date.parse(noon) + 12 * 60 * 60_000).toISOString() })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await until({
      what: 'the reduced-motion picture to use the real current night',
      check: async () => await sky.getAttribute('data-sky') === 'night',
    })
    const nightColor = await expectWindowColor()
    expect(nightColor).not.toBe(daylightColor)
    const still = await body.getAttribute('style')
    serverClock.set({ at: new Date(Date.parse(noon) + 18 * 60 * 60_000).toISOString() })
    await page.clock.fastForward(120_000)
    expect(await body.getAttribute('style')).toBe(still)
    expect(await sky.evaluate(element => element.getAnimations({ subtree: true }).filter(animation => animation.playState === 'running').length)).toBe(0)
    await titan.owner({
      args: [
        'hypnos',
        '--end',
      ],
    })
    await sky.waitFor({ state: 'hidden' })
    expect(await expectWindowColor()).not.toBe(nightColor)
  },
)

test(
  'an end delayed before delivery cannot turn off the next period',
  async () => {
    const titan = await app.titan()
    const first = await titan.owner({
      args: [
        'hypnos',
        '--start',
      ],
    })
    let held: {
      args: string[]
      release(): void
    } | undefined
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
                name?: string
                args?: string[]
              }

              if (!held && request.name === 'hypnos' && request.args?.includes('--end')) {
                held = {
                  args: request.args,
                  release: () => server.send(message),
                }
              } else {
                server.send(message)
              }
            })
          },
        )
      },
    })
    await page.getByRole(
      'button',
      {
        name: 'I’m back',
        exact: true,
      },
    ).click()
    await until({
      what: 'the delayed mode action',
      check: () => held,
    })
    expect(held!.args).toContain(first.period.id)
    await titan.owner({
      args: [
        'hypnos',
        '--end',
      ],
    })
    const next = await titan.owner({
      args: [
        'hypnos',
        '--start',
      ],
    })
    held!.release()
    const refusal = page.getByRole('alert').filter({ hasText: 'Hypnos changed before this action arrived' })
    await refusal.waitFor()
    await refusal.getByRole(
      'button',
      {
        name: 'Dismiss',
        exact: true,
      },
    ).click()
    await refusal.waitFor({ state: 'detached' })
    const saved = await titan.owner({ args: ['hypnos'] })
    expect(saved.active).toBe(true)
    expect(saved.period.id).toBe(next.period.id)
    await titan.owner({
      args: [
        'hypnos',
        '--end',
      ],
    })
  },
)

test(
  'project actions in the Titan menu open the workspace from the sky without ending Away',
  async () => {
    const titan = await app.titan()
    await titan.owner({
      args: [
        'hypnos',
        '--start',
      ],
    })
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
    })
    const sky = page.getByRole(
      'region',
      {
        name: 'Hypnos',
        exact: true,
      },
    )

    const choose = async ({ name }: { name: string | RegExp }) => {
      await sky.waitFor()
      await page.getByRole(
        'navigation',
        { name: 'Titan navigation' },
      ).locator('[aria-current="page"]')
        .click({ button: 'right' })
      await page.getByRole(
        'menuitem',
        { name },
      ).click()
      await sky.waitFor({ state: 'hidden' })
    }

    await choose({ name: /^Ideas\b/ })
    await page.getByRole(
      'button',
      {
        name: 'Open Hypnos',
        exact: true,
      },
    ).click()
    await choose({ name: 'Add project' })
    expect((await titan.owner({ args: ['hypnos'] })).active).toBe(true)
    await titan.owner({
      args: [
        'hypnos',
        '--end',
      ],
    })
  },
)

test(
  'the moon opens preferences from Settings when off and returns to the sky when on',
  async () => {
    const titan = await app.titan()
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
    })
    const sky = page.getByRole(
      'region',
      {
        name: 'Hypnos',
        exact: true,
      },
    )
    await page.getByRole(
      'button',
      {
        name: 'Settings',
        exact: true,
      },
    ).click()
    const sections = page.getByRole(
      'navigation',
      { name: 'Settings sections' },
    )
    await sections.waitFor()
    await moon({ page }).click()
    const field = await addPreference({ page })
    await field.fill('Keep the guide current')
    await field.press('Enter')
    await until({
      what: 'Enter to save the preference',
      check: async () => (await titan.owner({ args: ['hypnos'] })).rules === 'Keep the guide current\n',
    })
    expect((await titan.owner({ args: ['hypnos'] })).active).toBe(false)
    const start = startButton({ page })
    await until({
      what: 'Start available after saving',
      check: () => start.isEnabled(),
    })
    await start.press('Enter')
    await sky.waitFor()
    await page.getByRole(
      'button',
      {
        name: 'Settings',
        exact: true,
      },
    ).click()
    await sections.waitFor()
    await page.getByRole(
      'button',
      {
        name: 'Open Hypnos',
        exact: true,
      },
    ).click()
    await sections.waitFor({ state: 'detached' })
    await sky.waitFor()
    expect((await titan.owner({ args: ['hypnos'] })).active).toBe(true)
    await titan.owner({
      args: [
        'hypnos',
        '--end',
      ],
    })
  },
)

test(
  'browser Back closes preferences, cancels a pending start and keeps an unfinished edit',
  async () => {
    const titan = await app.titan()
    const rule = 'Keep a local copy'
    const savedRules = `${rule}\n`
    const nextRule = 'Keep the confirmation record'
    const nextRules = `${savedRules}${nextRule}\n`
    await titan.owner({
      args: [
        'hypnos',
        '--rules',
        savedRules,
      ],
    })
    let holdNextRead = false
    let readId: string | undefined
    let releaseVerification: (() => void) | undefined
    let starts = 0
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
      beforeLoad: ({ page }) => page.routeWebSocket(
        /\/ws(\?|$)/,
        socket => {
          const server = socket.connectToServer()
          socket.onMessage(message => {
            const request = JSON.parse(String(message)) as PageRequest & { id: string }

            if (request.name === 'hypnos' && request.args?.includes('--start')) {
              starts++
            }

            if (holdNextRead && request.name === 'hypnos' && request.args?.length === 0) {
              holdNextRead = false
              readId = request.id
            }

            server.send(message)
          })
          server.onMessage(message => {
            const receipt = JSON.parse(String(message)) as {
              type?: string
              id?: string
            }

            if (receipt.type === 'receipt' && receipt.id === readId && !releaseVerification) {
              releaseVerification = () => socket.send(message)
            } else {
              socket.send(message)
            }
          })
        },
      ),
    })
    await page.getByRole(
      'button',
      {
        name: 'Settings',
        exact: true,
      },
    ).click()
    const sections = page.getByRole(
      'navigation',
      { name: 'Settings sections' },
    )
    await sections.waitFor()
    await moon({ page }).click()
    const dialog = page.getByRole('dialog')
    const savedChip = dialog.getByRole(
      'button',
      { name: `Edit ${rule}` },
    )
    await savedChip.waitFor()
    holdNextRead = true
    await startButton({ page }).click()
    await until({
      what: 'the held response to the confirmation read',
      check: () => releaseVerification,
    })
    await page.goBack()
    await dialog.waitFor({ state: 'detached' })
    await sections.waitFor()

    await moon({ page }).click()
    await savedChip.waitFor()
    releaseVerification!()
    await titan.owner({
      args: [
        'hypnos',
        '--rules',
        nextRules,
      ],
    })
    const refreshed = dialog.getByRole(
      'button',
      { name: `Edit ${nextRule}` },
    )
    await until({
      what: 'the reopened window to receive the next preferences read or send a late start',
      check: async () => starts > 0 || await refreshed.isVisible(),
    })
    expect(starts).toBe(0)

    const field = await addPreference({ page })
    await field.fill('Keep the unfinished edit')
    await page.goBack()
    await dialog.waitFor({ state: 'detached' })
    await sections.waitFor()
    await moon({ page }).click()
    await field.waitFor()
    expect(await field.innerText()).toBe('Keep the unfinished edit')
    expect(starts).toBe(0)
    expect(await titan.owner({ args: ['hypnos'] })).toMatchObject({
      active: false,
      rules: nextRules,
    })
  },
)

test(
  'the sky heading opens this Titan’s preferences without ending Away',
  async () => {
    const titan = await app.titan()
    await titan.owner({
      args: [
        'hypnos',
        '--rules',
        'Keep the documentation current\n',
      ],
    })
    await titan.owner({
      args: [
        'hypnos',
        '--start',
      ],
    })
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
    })
    await page.getByRole(
      'region',
      {
        name: 'Hypnos',
        exact: true,
      },
    ).getByRole(
      'button',
      {
        name: 'Hypnos preferences',
        exact: true,
      },
    )
      .click()
    await page.getByRole('dialog').getByRole(
      'button',
      {
        name: 'Edit Keep the documentation current',
        exact: true,
      },
    )
      .waitFor()
    expect((await titan.owner({ args: ['hypnos'] })).active).toBe(true)
    await titan.owner({
      args: [
        'hypnos',
        '--end',
      ],
    })
  },
)

test(
  'a native task-notification target opens above the sky without ending Away',
  async () => {
    const titan = await app.titan()
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Notification target',
        '--key',
        'target',
      ],
    })
    const card = await titan.task({ key: 'target' })
    const id = randomUUID()
    await titan.owner({
      args: [
        'notify',
        '--id',
        id,
        '--title',
        'Synthetic task update',
        '--body',
        'Open the task',
        '--task',
        card.id,
      ],
    })
    await titan.owner({
      args: [
        'hypnos',
        '--start',
      ],
    })
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
    })
    await page.getByRole(
      'region',
      {
        name: 'Hypnos',
        exact: true,
      },
    ).waitFor()
    await page.goto(`http://127.0.0.1:${app.port()}/titan/${titan.id}/?notification=${id}`)
    await page.getByRole(
      'dialog',
      {
        name: 'Notification target',
        exact: true,
      },
    ).waitFor()
    expect(await page.getByRole(
      'region',
      {
        name: 'Hypnos',
        exact: true,
      },
    ).count()).toBe(0)
    expect((await titan.owner({ args: ['hypnos'] })).active).toBe(true)
    const titanNotice = randomUUID()
    const deviceId = randomUUID()
    const receiver = createECDH('prime256v1')
    receiver.generateKeys()
    saveNotificationDevice({
      titanId: titan.id,
      id: deviceId,
      origin: 'https://othrys.example',
      subscription: {
        endpoint: `https://fcm.googleapis.com/wp/${deviceId}`,
        keys: {
          p256dh: receiver.getPublicKey().toString('base64url'),
          auth: 'nYnLFqhbGgGvQAYJ3iAKxQ',
        },
      },
    })
    onTestFinished(() => removeNotificationDevice({
      titanId: titan.id,
      id: deviceId,
    }))
    testNotification({
      titanId: titan.id,
      id: titanNotice,
      deviceId,
    })
    removeNotificationDevice({
      titanId: titan.id,
      id: deviceId,
    })
    await page.getByRole(
      'button',
      {
        name: 'Open Hypnos',
        exact: true,
      },
    ).click()
    await page.getByRole(
      'region',
      {
        name: 'Hypnos',
        exact: true,
      },
    ).waitFor()
    await page.goto(`http://127.0.0.1:${app.port()}/titan/${titan.id}/?notification=${titanNotice}`)
    await page.locator('[data-titan-workspace][data-active=true]').getByRole(
      'region',
      {
        name: 'Titan conversation',
        exact: true,
      },
    )
      .waitFor()
    expect(await page.getByRole(
      'region',
      {
        name: 'Hypnos',
        exact: true,
      },
    ).count()).toBe(0)
    await titan.owner({
      args: [
        'hypnos',
        '--end',
      ],
    })
  },
)

test(
  'links and status text stay readable in every sky with either owner theme',
  async () => {
    vi.stubEnv(
      'TZ',
      'UTC',
    )
    onTestFinished(() => {
      vi.unstubAllEnvs()
    })
    const serverClock = useFakeClock({
      now: '2030-06-21T12:00:00Z',
      dateOnly: true,
    })
    const titan = await app.titan()
    await titan.owner({
      args: [
        'hypnos',
        '--start',
      ],
    })
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
    })
    const sky = page.getByRole(
      'region',
      {
        name: 'Hypnos',
        exact: true,
      },
    )

    for (const theme of [
      'light',
      'dark',
    ] as const) {
      await page.emulateMedia({ colorScheme: theme })

      for (const [
        phase,
        time,
        scheme,
      ] of [
          [
            'sunrise',
            '05:45',
            'light',
          ],
          [
            'day',
            '12:00',
            'light',
          ],
          [
            'sunset',
            '18:15',
            'dark',
          ],
          [
            'night',
            '00:00',
            'dark',
          ],
        ]) {
        await placeWindow({
          page,
          visible: false,
          front: false,
        })
        serverClock.set({ at: `2030-06-21T${time}:00Z` })
        await placeWindow({
          page,
          visible: true,
          front: true,
        })
        await until({
          what: `${phase} sky in ${theme} theme`,
          check: async () => await sky.getAttribute('data-sky') === phase,
        })
        const reading = await page.evaluate(() => {
          const root = document.documentElement
          const sample = document.createElement('span')
          document.body.appendChild(sample)

          const luminance = ({ color }: { color: string }) => {
            const channels = color.match(/[\d.]+/g)!.slice(
              0,
              3,
            ).map(Number)
            const scale = color.startsWith('color(') ? 1 : 255
            const linear = channels.map(channel => {
              const value = channel / scale

              return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
            })

            return linear[0]! * 0.2126 + linear[1]! * 0.7152 + linear[2]! * 0.0722
          }

          const background = luminance({ color: getComputedStyle(root).backgroundColor })
          const contrast = Object.fromEntries([
            'blue',
            'green',
            'red',
            'purple',
            'rose',
            'teal',
            'coral',
            'gold',
            'column-needs-you',
          ].map(name => {
            sample.style.color = `var(--color-${name})`
            const foreground = luminance({ color: getComputedStyle(sample).color })

            return [
              name,
              (Math.max(
                background,
                foreground,
              ) + 0.05) / (Math.min(
                background,
                foreground,
              ) + 0.05),
            ]
          }))
          sample.remove()

          return {
            contrast,
            scheme: getComputedStyle(root).colorScheme,
          }
        })
        expect(reading.scheme).toBe(scheme)
        expect(await sky.evaluate(scene => getComputedStyle(scene).colorScheme)).toBe(scheme)

        for (const [
          name,
          ratio,
        ] of Object.entries(reading.contrast)) {
          expect(
            ratio,
            `${name} on ${phase} in ${theme}`,
          ).toBeGreaterThanOrEqual(4.5)
        }
      }
    }

    await titan.owner({
      args: [
        'hypnos',
        '--end',
      ],
    })
  },
)

type TestTitan = Awaited<ReturnType<Othrys['titan']>>

async function writeSummary({
  titan,
  body,
}: {
  titan: TestTitan
  body: string
}) {
  const current = await titan.owner({
    args: [
      'hypnos',
      '--summary',
    ],
  })
  await titan.owner({
    args: [
      'hypnos',
      '--write-summary',
      body,
      '--period',
      current.period.id,
      '--source',
      current.source,
      '--expected-revision',
      String(current.summary?.revision ?? 0),
      '--event-id',
      randomUUID(),
      '--actor',
      'titan',
    ],
  })
}

const summaryView = ({ page }: { page: Page }) => page.getByRole(
  'region',
  { name: 'Hypnos summary conversation' },
)

async function chooseTitanMenu({
  page,
  name = 'Hypnos summary',
}: {
  page: Page
  name?: string
}) {
  const selected = page.getByRole(
    'navigation',
    { name: 'Titan navigation' },
  ).locator('[aria-current="page"]')
  await selected.press('Shift+F10')
  await page.getByRole(
    'menuitem',
    { name },
  ).press('Enter')
}

test(
  'the saved message follows activity in place until I’m back opens that period',
  async () => {
    const titan = await app.titan()
    await titan.owner({ args: ['pause'] })
    const { card } = await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Native export',
      ],
    })
    const { period } = await titan.owner({
      args: [
        'hypnos',
        '--start',
      ],
    })
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
    })
    await page.getByRole(
      'button',
      {
        name: 'Summary',
        exact: true,
      },
    ).press('Enter')
    const summary = summaryView({ page })
    await summary.getByText('No saved summary yet.').waitFor()
    expect(await summary.getByRole('article').count()).toBe(0)
    await writeSummary({
      titan,
      body: `Still checking [@Native export](othrys-task:${card.id}).`,
    })
    const reply = summary.getByRole('article')
    const chip = reply.getByRole(
      'button',
      { name: /Open task Native export/ },
    )
    await chip.waitFor()
    const original = await reply.elementHandle()
    await titan.owner({
      args: [
        'outcome',
        card.id,
        'done',
        '--note',
        'Delivered to the owner',
      ],
    })
    await summary.getByText('Activity is ahead of the summary.').waitFor()
    const delivered = await summary.getByText(/Delivered to the owner/).elementHandle()
    await reply.getByText(/Still checking/).waitFor()
    await titan.owner({
      args: [
        'hypnos',
        '--decision',
        'Kept one layout',
        '--why',
        'The existing examples fit',
      ],
    })
    await summary.getByText('Kept one layout').waitFor()
    expect(await delivered!.evaluate(element => element.isConnected)).toBe(true)
    await summary.getByText(/Missing .*basis/).waitFor()
    await summary.getByText('Decision details').click()
    await summary.getByText('The existing examples fit').waitFor()
    await writeSummary({
      titan,
      body: 'The export is ready.',
    })
    await reply.getByText('The export is ready.').waitFor()
    await summary.getByText(/^Updated /).waitFor()
    expect(await summary.getByText(/Revision|Source/).count()).toBe(0)
    await summary.getByRole(
      'heading',
      { name: 'While you’re away' },
    ).waitFor()
    expect(await summary.getByText('Activity is ahead of the summary.').count()).toBe(0)
    expect(await original!.evaluate(element => element.isConnected)).toBe(true)
    expect((await titan.owner({ args: ['hypnos'] })).active).toBe(true)
    await page.getByRole(
      'button',
      { name: 'Open Hypnos' },
    ).click()
    await page.getByRole(
      'button',
      { name: 'I’m back' },
    ).click()
    await summary.getByText('The export is ready.').waitFor()
    await summary.getByRole(
      'heading',
      { name: 'While you were away' },
    ).waitFor()
    expect(new URL(page.url()).searchParams.get('hypnos')).toBe(period.id)
    expect((await titan.owner({ args: ['hypnos'] })).active).toBe(false)
    expect(app.claude.sessions.some(session => session.env.OTHRYS_TITAN === titan.id)).toBe(false)
  },
)

test(
  'touch comments keep the existing Titan draft and send the saved quote and period link through ordinary chat',
  async () => {
    const titan = await app.titan()
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
      viewport: {
        width: 390,
        height: 844,
      },
      touch: true,
    })
    const workspace = page.locator('[data-titan-workspace][data-active=true]')
    const composer = workspace.locator('.titan-chat .composer .composer-text')
    const draft = 'Use the original names.'
    await composer.fill(draft)
    const original = await composer.elementHandle()
    const { period } = await titan.owner({
      args: [
        'hypnos',
        '--start',
      ],
    })
    const quote = 'Keep the published order'
    await writeSummary({
      titan,
      body: quote,
    })
    await page.getByRole(
      'button',
      {
        name: 'Summary',
        exact: true,
      },
    ).tap()
    const summary = summaryView({ page })
    const editor = summary.getByRole(
      'textbox',
      { name: 'Comment on selected text' },
    )

    const startComment = async ({ text }: { text: string }) => {
      const paragraph = summary.getByText(
        text,
        { exact: true },
      )
      await paragraph.tap()
      await paragraph.evaluate(element => getSelection()?.selectAllChildren(element))
      await page.getByRole(
        'group',
        {
          name: 'Selected text',
          exact: true,
        },
      )
        .getByRole(
          'button',
          {
            name: 'Comment',
            exact: true,
          },
        )
        .tap()
      await expect.poll(() => isFocused({ field: editor })).toBe(true)
    }

    await startComment({ text: quote })
    expect(await composer.getAttribute('aria-placeholder')).toBe('Message Titan…')
    const comment = 'Please keep it.'
    await editor.fill(comment)
    expect(await composer.innerText()).toBe(draft)
    expect(await original!.evaluate(element => element.isConnected)).toBe(true)
    await page.getByRole(
      'button',
      {
        name: 'Titan chat',
        exact: true,
      },
    ).tap()
    await workspace.getByRole(
      'button',
      { name: 'Comments · 1' },
    ).tap()
    const dialog = page.getByRole('dialog')
    await dialog.getByText(comment).waitFor()
    await dialog.getByRole(
      'button',
      {
        name: `Show ${quote} in the chat`,
        exact: true,
      },
    ).tap()
    await summary.getByText(
      quote,
      { exact: true },
    ).first()
      .waitFor()
    await expect.poll(() => isFocused({ field: editor })).toBe(true)
    await page.keyboard.press('ArrowLeft')
    const next = 'The summary has moved on.'
    const pending = summary.getByText('A newer summary will appear when you leave this comment.')
    await writeSummary({
      titan,
      body: next,
    })
    await pending.waitFor()
    const decision = 'Retained the archive order'
    await titan.owner({
      args: [
        'hypnos',
        '--decision',
        decision,
      ],
    })
    await summary.getByText(decision).waitFor()
    await page.keyboard.type(' for the archive too')
    const completed = 'Please keep it for the archive too.'
    expect(await editor.innerText()).toBe(completed)
    expect(await summary.getByText(next).count()).toBe(0)
    expect(await composer.innerText()).toBe(draft)
    await workspace.getByRole(
      'button',
      { name: 'Comments · 1' },
    ).tap()
    await dialog.getByText(completed).waitFor()
    await dialog.getByRole(
      'button',
      {
        name: `Show ${quote} in the chat`,
        exact: true,
      },
    ).tap()
    const changed = page.getByRole('status').filter({ hasText: 'Your original quote is saved in Comments.' })
    await changed.waitFor()
    await changed.getByRole(
      'button',
      { name: 'Dismiss notification' },
    ).tap()
    await summary.getByText(next).waitFor()
    expect(await editor.count()).toBe(0)
    await startComment({ text: next })
    const latest = 'The archive is ready.'
    await writeSummary({
      titan,
      body: latest,
    })
    await pending.waitFor()
    const followUp = 'Tell me what changed.'
    await page.keyboard.type(followUp)
    expect(await editor.innerText()).toBe(followUp)
    await page.keyboard.press('ControlOrMeta+Enter')
    await summary.getByText(latest).waitFor()
    expect(await editor.count()).toBe(0)
    expect(await composer.innerText()).toBe(draft)
    await workspace.getByRole(
      'button',
      {
        name: 'Send reply',
        exact: true,
      },
    ).tap()
    const chat = workspace.getByRole(
      'region',
      { name: 'Titan conversation' },
    )
    const link = chat.getByRole(
      'link',
      { name: 'Hypnos summary' },
    )
    await link.waitFor()
    const path = `/titan/${titan.id}/?hypnos=${period.id}`
    expect(await link.getAttribute('href')).toBe(path)
    const received = await until({
      what: 'the selected Titan to receive the quote, note and ordinary draft',
      check: () => app.claude.sessions.filter(session => session.env.OTHRYS_TITAN === titan.id && session.env.OTHRYS_ACTOR === 'titan')
        .flatMap(session => session.received)
        .find(text => text.includes(completed)),
    })
    const [
      first,
      second,
    ] = received.split(`Hypnos reference: hypnos:${period.id}:2`)
    expect(first).toContain(`Hypnos reference: hypnos:${period.id}:1`)
    expect(first).toContain(`> ${quote}\n\n${completed}`)
    expect(second).toContain(`> ${next}\n\n${followUp}`)
    expect(received).toContain(draft)
    expect(received).toContain(path)
    expect(received).toContain(`othrys hypnos --summary --period ${period.id}`)
    expect(received).not.toContain('othrys titan message --id')
    await link.tap()
    await summary.getByText(latest).waitFor()
    expect(await original!.evaluate(element => element.isConnected)).toBe(true)
    expect((await titan.owner({ args: ['hypnos'] })).active).toBe(true)
  },
)

test(
  'pressing Remove comment keeps the note focused and its wording in place until the click completes',
  async () => {
    const titan = await app.titan()
    await titan.owner({
      args: [
        'hypnos',
        '--start',
      ],
    })
    const quote = 'Keep the published order'
    await writeSummary({
      titan,
      body: quote,
    })
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
    })
    await page.getByRole(
      'button',
      {
        name: 'Summary',
        exact: true,
      },
    ).click()
    const summary = summaryView({ page })
    const paragraph = summary.getByText(
      quote,
      { exact: true },
    )
    await paragraph.click()
    await paragraph.evaluate(element => getSelection()?.selectAllChildren(element))
    await page.getByRole(
      'button',
      {
        name: 'Comment on selection',
        exact: true,
      },
    ).click()
    const editor = summary.getByRole(
      'textbox',
      { name: 'Comment on selected text' },
    )
    await expect.poll(() => isFocused({ field: editor })).toBe(true)
    await page.keyboard.type('Please keep it.')
    const next = 'The summary has moved on.'
    await writeSummary({
      titan,
      body: next,
    })
    const pending = summary.getByText('A newer summary will appear when you leave this comment.')
    await pending.waitFor()

    await summary.getByRole(
      'button',
      { name: 'Remove comment' },
    ).hover()
    await page.mouse.down()
    await nextFrames({
      page,
      count: SETTLING_FRAMES,
    })
    expect(await isFocused({ field: editor })).toBe(true)
    expect(await pending.isVisible()).toBe(true)
    expect(await summary.getByText(next).count()).toBe(0)

    await page.mouse.up()
    await editor.waitFor({ state: 'detached' })
    await summary.getByText(next).waitFor()
    expect(await pending.count()).toBe(0)
  },
)

test(
  'Show in chat opens an ordinary chat comment from the sky without ending Away',
  async () => {
    const titan = await app.titan()
    const question = 'Which format?'
    const answer = 'Use the CSV export.'
    app.claude.plan({
      titan: titan.id,
      text: question,
      reply: answer,
    })
    await titan.chat({ text: question })
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
    })
    const chat = page.locator('[data-titan-workspace][data-active=true]').getByRole(
      'region',
      { name: 'Titan conversation' },
    )
    const paragraph = chat.getByText(
      answer,
      { exact: true },
    )
    await paragraph.click()
    await paragraph.evaluate(element => getSelection()?.selectAllChildren(element))
    await page.getByRole(
      'button',
      {
        name: 'Comment on selection',
        exact: true,
      },
    ).click()
    const editor = chat.getByRole(
      'textbox',
      { name: 'Comment on selected text' },
    )
    await editor.fill('Include the header row.')
    await titan.owner({
      args: [
        'hypnos',
        '--start',
      ],
    })
    const sky = page.locator('[data-hypnos-composer]')
    await sky.locator('.hypnos-composer-trigger').click()
    await chat.waitFor({ state: 'hidden' })
    await sky.getByRole(
      'button',
      {
        name: 'Comments · 1',
        exact: true,
      },
    ).click()
    await page.getByRole('dialog').getByRole(
      'button',
      {
        name: `Show ${answer} in the chat`,
        exact: true,
      },
    )
      .click()
    await chat.waitFor()
    await expect.poll(() => isFocused({ field: editor })).toBe(true)
    expect((await titan.owner({ args: ['hypnos'] })).active).toBe(true)
  },
)

test(
  'Earlier searches only this Titan’s saved summaries after restart and accepts the keyboard selection',
  async () => {
    const titan = await app.titan()
    const other = await app.titan()
    await titan.owner({
      args: [
        'titan',
        'set',
        '--name',
        'First archive',
      ],
    })
    await other.owner({
      args: [
        'titan',
        'set',
        '--name',
        'Second archive',
      ],
    })
    await titan.owner({ args: ['pause'] })
    await other.owner({ args: ['pause'] })
    const { period } = await titan.owner({
      args: [
        'hypnos',
        '--start',
      ],
    })
    await writeSummary({
      titan,
      body: 'First saved layout.',
    })
    await writeSummary({
      titan: other,
      body: 'Another Titan’s layout.',
    })
    await titan.owner({
      args: [
        'hypnos',
        '--end',
      ],
    })
    await titan.owner({
      args: [
        'hypnos',
        '--start',
      ],
    })
    await writeSummary({
      titan: other,
      body: 'Only the other Titan wrote here.',
    })
    await titan.owner({
      args: [
        'hypnos',
        '--end',
      ],
    })
    await titan.owner({
      args: [
        'hypnos',
        '--start',
      ],
    })
    await writeSummary({
      titan,
      body: 'Latest saved layout.',
    })
    await writeSummary({
      titan: other,
      body: 'Latest from the other Titan.',
    })
    await titan.owner({
      args: [
        'hypnos',
        '--end',
      ],
    })
    await app.restart({ restored: titan })
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
    })
    await chooseTitanMenu({ page })
    const summary = summaryView({ page })
    await summary.getByText('Latest saved layout.').waitFor()
    const navigation = page.getByRole(
      'navigation',
      { name: 'Titan navigation' },
    )
    const draft = page.locator('[data-titan-workspace][data-active=true]').getByRole(
      'textbox',
      { name: 'Reply to Titan' },
    )
    await draft.fill('Only for the first Titan')
    await navigation.getByRole(
      'button',
      { name: 'Second archive' },
    ).click()
    await summary.getByText('Latest from the other Titan.').waitFor()
    expect(await draft.innerText()).not.toContain('Only for the first Titan')
    await draft.fill('Only for the second Titan')
    await navigation.getByRole(
      'button',
      { name: 'First archive' },
    ).click()
    await summary.getByText('Latest saved layout.').waitFor()
    expect(await draft.innerText()).toBe('Only for the first Titan')
    await page.getByRole(
      'button',
      {
        name: 'Earlier',
        exact: true,
      },
    ).press('Enter')
    const dialog = page.getByRole(
      'dialog',
      { name: 'Past summaries' },
    )
    const search = dialog.getByRole(
      'combobox',
      { name: 'Search summaries' },
    )
    const saved = dialog.getByRole(
      'button',
      { name: /Updated/ },
    )
    await expect.poll(() => saved.count()).toBe(2)
    expect(await dialog.getByText(/Revision|Source/).count()).toBe(0)
    await search.fill('no matching period')
    await dialog.getByText('Nothing found.').waitFor()
    await search.fill(period.id)
    await expect.poll(() => saved.count()).toBe(1)
    await search.press('Enter')
    await summary.getByText('First saved layout.').waitFor()
    expect(new URL(page.url()).searchParams.get('hypnos')).toBe(period.id)
    await page.setViewportSize({
      width: 390,
      height: 844,
    })
    await navigation.getByRole(
      'button',
      { name: /open navigation/ },
    ).click()
    await page.locator('[aria-label="Navigation"]').getByRole(
      'button',
      { name: 'Second archive' },
    )
      .click()
    await summary.getByText('Another Titan’s layout.').waitFor()
    expect(new URL(page.url()).searchParams.get('hypnos')).toBe(period.id)
    expect(await draft.innerText()).toBe('Only for the second Titan')
    expect((await titan.owner({ args: ['hypnos'] })).active).toBe(false)
    expect(app.claude.sessions.some(session => session.env.OTHRYS_TITAN === titan.id)).toBe(false)
  },
)

async function saveProposal({
  key = 'saved-proposal',
  below = '',
  variant,
  variantMadeFor = [],
}: {
  key?: string
  below?: string
  variant?: string
  variantMadeFor?: string[]
} = {}) {
  const titan = await app.titan()
  const {
    worker,
    folder,
  } = await titan.startTask({ key })
  const { id: task } = await titan.task({ key })

  const draw = ({
    owner,
    words,
    title = 'Proposal',
    content = below,
    madeFor = [],
  }: {
    owner: TestTitan
    words: string
    title?: string
    content?: string
    madeFor?: string[]
  }) => {
    const file = join(
      folder,
      `${title.toLowerCase()}.html`,
    )
    writeFileSync(
      file,
      `<!doctype html><title>${title}</title><h1>${words}</h1>${content}`,
    )

    return owner.owner({
      args: [
        'drawing',
        '--task',
        task,
        '--page',
        file,
        ...madeFor,
      ],
    })
  }

  const { period } = await titan.owner({
    args: [
      'hypnos',
      '--start',
    ],
  })
  await draw({
    owner: titan,
    words: 'First proposal',
  })

  if (variant) {
    await draw({
      owner: titan,
      title: 'Variant',
      words: 'Which variant?',
      content: variant,
      madeFor: variantMadeFor,
    })
  }

  await writeSummary({
    titan,
    body: `See [@Task ${key}](othrys-task:${task}).`,
  })

  return {
    titan,
    worker,
    task,
    period,
    draw,
  }
}

const proposal = ({ page }: { page: Page }) => summaryView({ page }).getByRole(
  'region',
  { name: 'Drawing Proposal' },
)

async function annotateProposal({
  page,
  note,
}: {
  page: Page
  note: string
}) {
  const drawing = proposal({ page })
  const inside = drawing.locator('iframe[aria-label]').contentFrame()
  const original = inside.getByText('First proposal')
  await original.waitFor()
  await drawing.getByRole(
    'radio',
    { name: 'Comment' },
  ).click()
  await expect.poll(() => inside.locator('html').evaluate(root => root.style.cursor)).toBe('crosshair')
  await pressInFrame({ target: original })
  await page.getByRole(
    'textbox',
    { name: 'Comment on selected text' },
  ).fill(note)
}

test(
  'a moved task opens on its current Titan while the historical drawing note goes to the original Titan',
  async () => {
    const {
      titan,
      worker,
      task,
      period,
      draw,
    } = await saveProposal()
    const other = await app.titan()
    await titan.owner({
      args: [
        'hypnos',
        '--end',
      ],
    })
    await titan.owner({
      args: [
        'task',
        'move',
        task,
        '--to-titan',
        other.id,
      ],
    })
    expect((await draw({
      owner: other,
      words: 'Second proposal',
    })).version).toBe(2)
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
    })
    await chooseTitanMenu({ page })
    const summary = summaryView({ page })
    const drawing = proposal({ page })
    const frame = drawing.locator('iframe[aria-label]')
    const phone = drawing.getByRole(
      'radio',
      { name: 'Phone' },
    )
    const computer = drawing.getByRole(
      'radio',
      { name: 'Computer' },
    )
    const narrow = {
      width: 390,
      height: 844,
    }

    const fitsPhone = async () => {
      await frame.contentFrame().getByText('First proposal')
        .waitFor()
      await expect.poll(() => phone.getAttribute('aria-checked')).toBe('true')
      const sizes = await frame.evaluate(element => ({
        viewport: innerWidth,
        breakpoint: parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--breakpoint-phone')),
        frame: element.clientWidth,
        available: element.parentElement!.clientWidth,
      }))
      expect(sizes.viewport).toBe(narrow.width)
      expect(sizes.breakpoint).toBeGreaterThan(sizes.viewport)
      expect(sizes.frame).toBeGreaterThan(0)
      expect(sizes.frame).toBeLessThanOrEqual(sizes.available)
      const fitsSummary = await summary.evaluate(box => box.scrollWidth <= box.clientWidth)
      const fitsPage = await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)
      expect(fitsSummary).toBe(true)
      expect(fitsPage).toBe(true)
    }

    await frame.contentFrame().getByText('First proposal')
      .waitFor()
    expect(await computer.getAttribute('aria-checked')).toBe('true')
    await page.setViewportSize(narrow)
    await fitsPhone()
    await computer.click()
    await page.setViewportSize({
      width: 1440,
      height: 900,
    })
    await page.setViewportSize(narrow)
    expect(await computer.getAttribute('aria-checked')).toBe('true')
    await page.reload()
    await fitsPhone()
    const note = 'Keep the earlier headline.'
    await annotateProposal({
      page,
      note,
    })
    await page.getByRole(
      'button',
      {
        name: 'Send reply',
        exact: true,
      },
    ).click()
    const received = await until({
      what: 'the normal Titan to receive the saved drawing comment',
      check: () => app.claude.sessions.filter(session => session.env.OTHRYS_TITAN === titan.id && session.env.OTHRYS_ACTOR === 'titan')
        .flatMap(session => session.received)
        .find(text => text.includes(note)),
    })
    expect(received).toContain('Comments on your drawing "Proposal", version 1')
    expect(received).toContain('> First proposal')
    expect(received).toContain(`/titan/${titan.id}/?hypnos=${period.id}`)
    expect(received).toContain(`othrys hypnos --summary --period ${period.id} --titan '${titan.id}'`)
    expect(received).toContain(task)
    expect(app.claude.sessions.filter(session => session.env.OTHRYS_TITAN === other.id)
      .flatMap(session => session.received)
      .some(text => text.includes(note))).toBe(false)
    expect(worker.received.some(text => text.includes(note))).toBe(false)
    await page.getByRole(
      'link',
      { name: 'Hypnos summary' },
    ).click()
    await drawing.getByRole(
      'button',
      { name: /Open task/ },
    ).click()
    await page.getByRole(
      'dialog',
      { name: 'Task saved-proposal' },
    ).waitFor()
    expect(new URL(page.url()).pathname).toBe(`/titan/${other.id}/`)
  },
)

test(
  'a drawing in the summary counts what looks broken, shows its place and makes a ticked one a comment',
  async () => {
    const { titan } = await saveProposal({ below: '<div style="height: 1500px"></div><progress value=".7" style="width: 600px"></progress>' })
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
    })
    await page.getByRole(
      'button',
      {
        name: 'Summary',
        exact: true,
      },
    ).click()
    const drawing = proposal({ page })
    await drawing.getByRole(
      'button',
      { name: '1 thing looks broken' },
    ).click()
    const list = page.getByRole(
      'dialog',
      { name: '1 thing looks broken' },
    )
    await list.getByText('A part of the page is wider than the screen').click()
    await expect.poll(() => drawing.locator('iframe[aria-label]').contentFrame()
      .getByRole('progressbar')
      .evaluate(element => element.getBoundingClientRect().top < innerHeight)).toBe(true)
    await list.getByRole('checkbox').click()
    const note = page.getByRole(
      'group',
      { name: 'Comments on the drawing' },
    ).locator('.comment-card .composer-text')
    await expect.poll(() => note.allTextContents()).toEqual(['A part of the page is wider than the screen (Phone, 390 px)'])
    await list.getByRole('checkbox').click()
    await expect.poll(() => note.count()).toBe(0)
  },
)

test(
  'a drawing note remains visible and removable before sending an unrelated message from the sky',
  async () => {
    const {
      titan,
      period,
      draw,
    } = await saveProposal()
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
    })
    await page.getByRole(
      'button',
      {
        name: 'Summary',
        exact: true,
      },
    ).click()
    const note = 'Draft headline feedback'
    await annotateProposal({
      page,
      note,
    })
    const pinned = await proposal({ page }).locator('iframe[aria-label]')
      .elementHandle()
    await draw({
      owner: titan,
      words: 'Second proposal',
    })
    await summaryView({ page }).getByText('Proposal · version 2')
      .waitFor()
    expect(await pinned!.evaluate(element => element.isConnected)).toBe(true)
    await page.getByRole(
      'button',
      { name: 'Open Hypnos' },
    ).click()
    const sky = page.locator('[data-hypnos-composer]')
    await sky.locator('.hypnos-composer-trigger').click()
    const notes = sky.getByRole(
      'group',
      { name: 'Comments on the drawing' },
    )
    await notes.getByText('First proposal').waitFor()
    expect(await notes.getByRole(
      'textbox',
      { name: 'Comment on selected text' },
    ).innerText()).toBe(note)
    await notes.getByRole(
      'button',
      { name: 'Remove comment' },
    ).click()
    await notes.waitFor({ state: 'detached' })
    const field = sky.getByRole(
      'textbox',
      { name: 'Reply to Titan' },
    )
    const message = 'Check the separate schedule.'
    await field.fill(message)
    await field.press('Enter')
    const received = await until({
      what: 'the original Titan to receive the ordinary sky message',
      check: () => app.claude.sessions.filter(session => session.env.OTHRYS_TITAN === titan.id && session.env.OTHRYS_ACTOR === 'titan')
        .flatMap(session => session.received)
        .find(text => text.includes(message)),
    })
    expect(received).not.toContain(note)
    expect(received).not.toContain('First proposal')
    expect(received).not.toContain(`?hypnos=${period.id}`)
    expect((await titan.owner({ args: ['hypnos'] })).active).toBe(true)
  },
)

const isFocused = ({ field }: { field: Locator }) =>
  field.evaluate(element => element === document.activeElement)

test(
  'notes and choices stay on the same saved drawing when Titan rewrites the summary',
  async () => {
    const option = ({ text }: { text: string }) =>
      `<button onclick="window.othrys.queueChoice({ key: 'layout', text: '${text}' })">${text}</button>`
    const {
      titan,
      task,
      period,
      draw,
    } = await saveProposal({
      below: `<p>Which layout?</p>${option({ text: 'Grid' })}${option({ text: 'Rows' })}<p>Closing words</p>`,
      variant: `${option({ text: 'Compact' })}${option({ text: 'Full' })}`,
      variantMadeFor: [
        '--only-on',
        'phone',
        '--only-in',
        'light',
      ],
    })
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
      beforeLoad: openShadows,
    })
    await page.getByRole(
      'button',
      {
        name: 'Summary',
        exact: true,
      },
    ).click()
    const drawing = proposal({ page })
    const inside = drawing.locator('iframe[aria-label]').contentFrame()
    const variant = summaryView({ page }).getByRole(
      'region',
      { name: 'Drawing Variant' },
    )
    const other = variant.locator('iframe[aria-label]').contentFrame()
    const notes = page.getByRole(
      'group',
      { name: 'Comments on the drawing' },
    ).locator('.comment-card')
    const written = () => notes.locator('.composer-text').allTextContents()
    const marks = () => inside.locator('[popover=manual] b').allTextContents()

    const switchTo = async ({
      mode,
      fromNote = false,
    }: {
      mode: 'Play' | 'Comment'
      fromNote?: boolean
    }) => {
      const control = drawing.getByRole(
        'radio',
        { name: mode },
      )

      if (fromNote) {
        await page.keyboard.press('Alt+KeyC')
      } else {
        await control.press('Alt+KeyC')
      }

      await expect.poll(() => control.getAttribute('aria-checked')).toBe('true')
      await expect.poll(() => inside.locator('html').evaluate(root => root.style.cursor))
        .toBe(mode === 'Comment' ? 'crosshair' : '')
      expect(await variant.getByRole(
        'radio',
        { name: 'Play' },
      ).getAttribute('aria-checked')).toBe('true')
      expect(await other.locator('html').evaluate(root => root.style.cursor)).toBe('')
    }

    const choose = ({
      text,
      from = inside,
    }: {
      text: string
      from?: FrameLocator
    }) => pressInFrame({
      target: from.getByRole(
        'button',
        {
          name: text,
          exact: true,
        },
      ),
    })

    await other.getByText('Which variant?').waitFor()
    const off = ({ shown }: { shown: Locator }) => shown.locator('[role=radio][aria-disabled=true]').allTextContents()
    expect(await off({ shown: drawing })).toEqual([])
    expect(await off({ shown: variant })).toEqual([
      'Computer',
      'Dark',
    ])
    expect(await variant.locator('iframe[aria-label]').evaluate(frame => (frame as HTMLIFrameElement).offsetWidth)).toBe(390)
    await expect.poll(() => other.locator('html').evaluate(root => getComputedStyle(root).colorScheme)).toBe('light')
    const headline = 'Keep this headline.'
    await annotateProposal({
      page,
      note: headline,
    })
    const field = notes.first().locator('.composer-text')
    await expect.poll(() => isFocused({ field })).toBe(true)
    await page.keyboard.press('ArrowLeft')
    await switchTo({
      mode: 'Play',
      fromNote: true,
    })
    expect(await isFocused({ field })).toBe(true)
    expect(await field.innerText()).toBe(headline)
    await page.keyboard.type(' exactly')
    const note = 'Keep this headline exactly.'
    await choose({ text: 'Grid' })
    const drawingsMovedForGridNote = () => expect.poll(written).toEqual([
      note,
      'Grid',
    ])
    await drawingsMovedForGridNote()
    await choose({
      text: 'Compact',
      from: other,
    })
    await expect.poll(written).toEqual([
      note,
      'Grid',
      'Compact',
    ])
    await writeSummary({
      titan,
      body: 'The wording has changed.',
    })
    await summaryView({ page }).getByText('The wording has changed.')
      .waitFor()
    await expect.poll(marks).toEqual([
      '1',
      '2',
    ])

    await choose({ text: 'Rows' })
    await choose({
      text: 'Full',
      from: other,
    })
    await expect.poll(written).toEqual([
      note,
      'Rows',
      'Full',
    ])
    await switchTo({ mode: 'Comment' })
    await pressInFrame({ target: inside.getByText('First proposal') })
    await expect.poll(() => isFocused({ field: notes.first().locator('.composer-text') })).toBe(true)
    expect(await written()).toEqual([
      note,
      'Rows',
      'Full',
    ])

    const later = 'Shorten the ending.'
    await pressInFrame({ target: inside.getByText('Closing words') })
    await notes.filter({ hasText: 'Closing words' }).locator('.composer-text')
      .fill(later)
    await expect.poll(marks).toEqual([
      '1',
      '2',
      '3',
    ])

    const setting = ({ name }: { name: string }) => drawing.getByRole(
      'radio',
      { name },
    )
    const dark = await setting({ name: 'Dark' }).getAttribute('aria-checked')
    const scheme = dark === 'true' ? 'Light' : 'Dark'
    await setting({ name: 'Phone' }).click()
    await setting({ name: scheme }).click()
    await inside.getByText('First proposal').evaluate(heading => {
      heading.textContent = 'Changed by a press'
    })
    await drawing.getByRole(
      'button',
      { name: 'Start drawing over' },
    ).click()
    await inside.getByText('First proposal').waitFor()
    await expect.poll(marks).toEqual([
      '1',
      '2',
      '3',
    ])
    await notes.filter({ hasText: 'Which layout?' }).locator('.composer-text')
      .fill('Rows, with labels.')
    expect((await draw({
      owner: titan,
      words: 'Second proposal',
    })).version).toBe(2)
    await writeSummary({
      titan,
      body: 'Review the second proposal.',
    })
    await inside.getByText('Second proposal').waitFor()

    for (const name of [
      'Phone',
      scheme,
      'Comment',
    ]) {
      expect(await setting({ name }).getAttribute('aria-checked')).toBe('true')
    }

    await expect.poll(() => inside.locator('html').evaluate(root => [
      root.style.colorScheme,
      root.style.cursor,
    ])).toEqual([
      scheme.toLowerCase(),
      'crosshair',
    ])
    expect(await marks()).toEqual([])
    await pressInFrame({ target: inside.getByText('Second proposal') })
    await expect.poll(marks).toEqual(['4'])
    await expect.poll(() => isFocused({
      field: notes.filter({ hasText: 'Second proposal' }).locator('.composer-text'),
    })).toBe(true)
    await switchTo({
      mode: 'Play',
      fromNote: true,
    })
    await choose({ text: 'Grid' })
    await expect.poll(written).toEqual([
      note,
      later,
      'Grid, with labels.',
      'Full',
    ])
    await expect.poll(marks).toEqual(['3'])
    await page.getByRole(
      'button',
      {
        name: 'Send reply',
        exact: true,
      },
    ).click()
    const received = await until({
      what: 'Titan to receive the pinned notes and the revised drawing choices',
      check: () => app.claude.sessions.filter(session => session.env.OTHRYS_TITAN === titan.id && session.env.OTHRYS_ACTOR === 'titan')
        .flatMap(session => session.received)
        .find(text => text.includes(later)),
    })
    const sections = received.split('## Comments on your drawing ').slice(1)
    expect(sections).toHaveLength(4)
    const [
      original,
      rewritten,
      moved,
      unchanged,
    ] = sections
    expect(original).toMatch(/^"Proposal", version 1\n/)
    expect(original).toContain(`Hypnos reference: hypnos:${period.id}:1:${task}`)
    expect(original).toContain(`> First proposal\n\n${note}`)
    expect(rewritten).toMatch(/^"Proposal", version 1\n/)
    expect(rewritten).toContain(`Hypnos reference: hypnos:${period.id}:2:${task}`)
    expect(rewritten).toContain(`> Closing words\n\n${later}`)
    expect(moved).toMatch(/^"Proposal", version 2\n/)
    expect(moved).toContain(`Hypnos reference: hypnos:${period.id}:3:${task}`)
    expect(moved).toContain('> Which layout?\n\nGrid, with labels.')
    expect(unchanged).toMatch(/^"Variant", version 1\n/)
    expect(unchanged).toContain(`Hypnos reference: hypnos:${period.id}:1:${task}`)
    expect(unchanged).toContain('> Which variant?\n\nFull')
    expect(received.split(note)).toHaveLength(2)
    expect(received.split('> Which layout?')).toHaveLength(2)
    expect(received).not.toContain('> Which layout?\n\nRows')
  },
)

test(
  'discussing a task and switching Titans keep typing in the message field and leave a drawing note alone when the header overflows',
  async () => {
    await Promise.all(Array.from(
      { length: OVERFLOW_TITANS },
      () => app.titan(),
    ))
    const searches: string[] = []
    const key = 'discussed-proposal'
    const { titan } = await saveProposal({ key })
    const other = await app.titan()
    await titan.owner({
      args: [
        'titan',
        'set',
        '--name',
        'Proposal owner',
      ],
    })
    await other.owner({
      args: [
        'titan',
        'set',
        '--name',
        'Other Titan',
      ],
    })
    await titan.owner({
      args: [
        'hypnos',
        '--end',
      ],
    })
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
      beforeLoad: ({ page }) => page.routeWebSocket(
        /\/ws(\?|$)/,
        socket => {
          const server = socket.connectToServer()
          socket.onMessage(message => {
            const request = JSON.parse(String(message)) as PageRequest

            if (request.name === 'oracle' && request.args?.[0]) {
              searches.push(request.args[0])
            }

            server.send(message)
          })
        },
      ),
      viewport: {
        width: 900,
        height: 900,
      },
    })
    await chooseTitanMenu({ page })
    const note = 'Keep the drawing note.'
    await annotateProposal({
      page,
      note,
    })
    await page.getByRole(
      'button',
      {
        name: 'Titan chat',
        exact: true,
      },
    ).click()
    await expect.poll(() => new URL(page.url()).searchParams.has('hypnos')).toBe(false)

    const chat = page.locator(`[data-titan-workspace="${titan.id}"] .titan-chat`)
    const composer = chat.locator('.composer .composer-text')
    const waiting = chat.locator('.comment-card .composer-text')
    await page.locator('.oracle-trigger').click()
    const oracle = page.getByRole(
      'dialog',
      { name: 'Oracle' },
    )
    const search = oracle.getByRole(
      'combobox',
      { name: 'Oracle' },
    )
    await search.fill('titan:Proposal')
    await oracle.getByRole('option').filter({ hasText: 'Proposal owner' })
      .click()
    await oracle.getByRole('option').first()
      .filter({ hasText: `Task ${key}` })
      .waitFor()
    await search.press('ControlOrMeta+Enter')
    await expect.poll(() => composer.innerText()).toContain(`Task ${key}`)
    await nextFrames({
      page,
      count: 1,
    })
    await expect.poll(() => isFocused({ field: composer })).toBe(true)
    const discussed = 'Which part comes first?'
    await page.keyboard.type(discussed)
    await expect.poll(() => composer.innerText()).toContain(discussed)
    expect(await waiting.innerText()).toBe(note)
    expect(searches).toEqual([])

    const navigation = page.getByRole(
      'navigation',
      { name: 'Titan navigation' },
    )
    await navigation.getByRole(
      'button',
      { name: /more Titans/ },
    ).waitFor()
    const otherChip = navigation.getByRole(
      'button',
      {
        name: 'Other Titan',
        exact: true,
      },
    )
    expect(await otherChip.count()).toBe(0)
    const openNavigation = navigation.locator('[aria-current="page"]')
    const sheet = page.getByRole(
      'dialog',
      { name: 'Navigation' },
    )
    await openNavigation.click()
    await sheet.getByRole(
      'button',
      {
        name: 'Other Titan',
        exact: true,
      },
    ).click()
    await page.locator(`[data-titan-workspace="${other.id}"][data-active=true]`).waitFor()
    await openNavigation.click()
    await sheet.getByRole(
      'button',
      {
        name: 'Proposal owner',
        exact: true,
      },
    ).click()
    await page.locator(`[data-titan-workspace="${titan.id}"][data-active=true]`).waitFor()
    await expect.poll(() => isFocused({ field: composer })).toBe(true)
    const followUp = 'How should I review it?'
    await page.keyboard.type(followUp)
    await expect.poll(() => composer.innerText()).toContain(followUp)
    expect(await composer.innerText()).toContain(discussed)
    expect(await waiting.innerText()).toBe(note)
  },
)

test(
  'returning from a summary unfolds chat and sending from a folded Titan keeps the conversation mounted',
  async () => {
    const titan = await app.titan()
    await titan.owner({
      args: [
        'hypnos',
        '--start',
      ],
    })
    await writeSummary({
      titan,
      body: 'Review the latest export.',
    })
    await titan.owner({
      args: [
        'hypnos',
        '--end',
      ],
    })
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
    })
    const workspace = page.locator('[data-titan-workspace][data-active=true]')
    const draft = workspace.getByRole(
      'textbox',
      { name: 'Reply to Titan' },
    )
    const chat = workspace.getByRole(
      'region',
      { name: 'Titan conversation' },
    )
    const message = 'Keep the columns as saved.'
    await workspace.getByRole(
      'button',
      {
        name: 'Fold chat',
        exact: true,
      },
    ).click()
    await draft.waitFor({ state: 'hidden' })
    await chooseTitanMenu({ page })
    await summaryView({ page }).getByText('Review the latest export.')
      .waitFor()
    await draft.fill(message)
    const first = await draft.elementHandle()
    await page.getByRole(
      'button',
      {
        name: 'Titan chat',
        exact: true,
      },
    ).click()
    await chat.waitFor()
    expect(await first!.evaluate(element => element.isConnected)).toBe(true)
    expect(await draft.innerText()).toBe(message)
    await chooseTitanMenu({
      page,
      name: 'Fold Titan',
    })
    await draft.waitFor({ state: 'hidden' })
    await chooseTitanMenu({ page })
    await summaryView({ page }).getByText('Review the latest export.')
      .waitFor()
    const original = await draft.elementHandle()
    const conversation = await workspace.locator('[aria-label="Titan conversation"]').elementHandle()
    expect(await draft.innerText()).toBe(message)
    await draft.press('Enter')
    await chat.getByText(
      message,
      { exact: true },
    ).waitFor()
    expect(await original!.evaluate(element => element.isConnected)).toBe(true)
    expect(await conversation!.evaluate(element => element.isConnected)).toBe(true)
    await until({
      what: 'the normal Titan to receive the visible message',
      check: () => app.claude.sessions.some(session => session.env.OTHRYS_TITAN === titan.id
        && session.env.OTHRYS_ACTOR === 'titan' && session.received.some(text => text.includes(message))),
    })
    expect(await chat.isVisible()).toBe(true)
    expect(await draft.isVisible()).toBe(true)
  },
)

test.each([
  { destination: 'Settings' },
  { destination: 'a newer Away period' },
])(
  'a delayed return receipt cannot take the owner away from $destination',
  async ({ destination }) => {
    const titan = await app.titan()
    await titan.owner({
      args: [
        'hypnos',
        '--start',
      ],
    })
    const held: HeldWrite = {}
    const updates: string[] = []
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
      beforeLoad: ({ page }) => page.routeWebSocket(
        /\/ws(\?|$)/,
        socket => {
          const server = socket.connectToServer()
          let ending: string | undefined
          socket.onMessage(message => {
            const request = JSON.parse(String(message)) as PageRequest & { id: string }

            if (request.name === 'hypnos' && request.args?.includes('--end')) {
              ending = request.id
            }

            server.send(message)
          })
          server.onMessage(message => {
            const response = JSON.parse(String(message)) as {
              type: string
              id?: string
            }

            if (held.release && response.type.startsWith('home.')) {
              updates.push(String(message))
            }

            if (ending && response.type === 'receipt' && response.id === ending) {
              held.release = () => socket.send(message)

              return
            }

            socket.send(message)
          })
        },
      ),
    })
    await page.getByRole(
      'button',
      { name: 'I’m back' },
    ).click()
    const release = await until({
      what: 'the successful end receipt',
      check: () => held.release,
    })

    if (destination === 'a newer Away period') {
      const next = await titan.owner({
        args: [
          'hypnos',
          '--start',
        ],
      })
      await until({
        what: 'the newer period to reach the page before the old end receipt',
        check: () => updates.some(update => update.includes(next.period.id)),
      })
      release()
      await page.getByRole(
        'button',
        { name: 'I’m back' },
      ).waitFor()
      expect(new URL(page.url()).searchParams.has('hypnos')).toBe(false)
      expect((await titan.owner({ args: ['hypnos'] })).period.id).toBe(next.period.id)

      return
    }

    const sections = page.getByRole(
      'navigation',
      { name: 'Settings sections' },
    )
    await page.getByRole(
      'button',
      {
        name: 'Settings',
        exact: true,
      },
    ).click()
    await sections.waitFor()
    const settings = page.url()
    release()
    await nextFrames({
      page,
      count: SETTLING_FRAMES,
    })
    expect((await titan.owner({ args: ['hypnos'] })).active).toBe(false)
    expect(page.url()).toBe(settings)
    expect(await sections.isVisible()).toBe(true)
    expect(await summaryView({ page }).count()).toBe(0)
  },
)
