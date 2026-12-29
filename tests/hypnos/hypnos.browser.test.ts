// Runs for: apps/server/hypnos, apps/server/app, apps/server/connection, apps/server/cli/commands/hypnos.ts, apps/web/src/hypnos, apps/web/src/chat, apps/web/src/app, apps/web/src/connection, apps/web/src/preferences
import { saveNotificationDevice, removeNotificationDevice, testNotification } from '#notifications/notifications.service.ts'
import { beforeAll, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import { createECDH, randomUUID } from 'node:crypto'
import { useFakeClock } from '../setup/clock.ts'
import { fakeInhibitor } from '../setup/fake-inhibitor.ts'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'
import { nextFrames, openTitan, placeWindow } from '../setup/browser/page.ts'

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

const SAVED_TURNS = 8
const READ_BACK_PX = 1500
const SETTLING_FRAMES = 10

let app: Othrys
let control: Awaited<ReturnType<Othrys['titan']>>
beforeAll(async () => {
  app = await startOthrys({ hypnosKeepAwake: fakeInhibitor().options })
  control = await app.titan()
})
beforeEach(async () => {
  await control.owner({
    args: [
      'hypnos',
      '--end',
    ],
  })
})

test(
  'the moon starts global Away, the native composer keeps its editor and messages do not end it',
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
      await page.getByRole(
        'button',
        {
          name: 'Hypnos',
          exact: true,
        },
      ).click()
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
      await field.fill('A thought while away')
      const original = await field.elementHandle()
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

    await page.getByRole(
      'button',
      {
        name: 'Hypnos',
        exact: true,
      },
    ).click()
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

    await page.getByRole(
      'button',
      {
        name: 'Hypnos',
        exact: true,
      },
    ).click()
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
            socket.onMessage(message => {
              const request = JSON.parse(String(message))

              if (clockFails && request.name === 'hypnos' && request.args?.includes('--clock')) {
                server.send(JSON.stringify({
                  ...request,
                  args: ['--invalid-clock-read'],
                }))
              } else {
                server.send(message)
              }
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
    const synced = await body.getAttribute('style')
    clockFails = true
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
  'the moon returns from Settings to the sky without ending Away',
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
    await sky.waitFor()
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
    await page.getByRole(
      'region',
      {
        name: 'Titan conversation',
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
