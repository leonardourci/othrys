// Runs for: apps/web/src/chat
import { beforeAll, expect, test, vi } from 'vitest'
import type { Route } from 'playwright-core'
import { closeNativeHomes } from '#store/native-home.ts'
import { startOthrys, until } from '../setup/othrys.ts'
import { nextFrames, openTitan } from '../setup/browser/page.ts'

const gate = await vi.hoisted(async () => {
  const { AsyncLocalStorage } = await import('node:async_hooks')

  return {
    armed: false,
    insideStart: new AsyncLocalStorage<boolean>(),
    entered: () => {},
    wait: Promise.resolve(),
  }
})
vi.mock(
  'node:timers/promises',
  async () => {
    const timers = await vi.importActual<typeof import('node:timers/promises')>('node:timers/promises')

    return {
      ...timers,
      // eslint-disable-next-line othrys/object-params -- Node owns the timer signature.
      setImmediate: async (...args: Parameters<typeof timers.setImmediate>) => {
        if (gate.armed && gate.insideStart.getStore()) {
          gate.armed = false
          gate.entered()
          await gate.wait
        }

        return timers.setImmediate(...args)
      },
    }
  },
)

// The loader steps aside only after some milliseconds of work, and a test's home loads faster than that.
const STEP_ASIDE_MS = 10
const now = performance.now.bind(performance)
let ahead = 0

beforeAll(() => {
  vi.spyOn(
    performance,
    'now',
  ).mockImplementation(() => {
    if (gate.armed) {
      ahead += STEP_ASIDE_MS
    }

    return now() + ahead
  })
})

let app: Awaited<ReturnType<typeof startOthrys>>
beforeAll(async () => {
  app = await startOthrys()
})

async function pausedStart() {
  const port = app.port()
  await app.stop()
  await closeNativeHomes()
  const loading = Promise.withResolvers<void>()
  const paused = Promise.withResolvers<boolean>()
  gate.wait = loading.promise
  gate.entered = () => paused.resolve(true)
  gate.armed = true
  const starting = gate.insideStart.run(
    true,
    () => app.start(),
  )

  const finish = async () => {
    gate.armed = false
    loading.resolve()
    await starting
  }

  try {
    expect(await Promise.race([
      paused.promise,
      starting.then(() => false),
    ])).toBe(true)
  } catch (error) {
    await finish()
    throw error
  }

  return {
    port,
    finish,
  }
}

test(
  'a page opened during recovery shows saved cards and chat read-only, then becomes live',
  async () => {
    const titan = await app.titan()
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Saved startup card',
      ],
    })
    await titan.owner({
      args: [
        'titan',
        'send',
        '--text',
        'Saved startup conversation',
      ],
    })
    const {
      port,
      finish,
    } = await pausedStart()

    try {
      const page = await openTitan({
        port,
        titanId: titan.id,
        engine: 'chromium',
      })
      const workspace = page.locator('[data-titan-workspace][data-active=true]')
      await until({
        what: 'saved board',
        check: async () => await workspace.getAttribute('data-starting') === 'true',
      })
      expect(await workspace.getByText(
        'Saved startup card',
        { exact: true },
      ).isVisible()).toBe(true)
      expect(await page.getByText(
        'Starting… Showing last saved data (read-only).',
        { exact: true },
      ).isVisible()).toBe(true)
      await until({
        what: 'saved chat',
        check: () => workspace.getByText(
          'Saved startup conversation',
          { exact: true },
        ).first()
          .isVisible(),
      })
      const reply = workspace.getByRole(
        'textbox',
        {
          name: 'Reply to Titan',
          exact: true,
        },
      )
      const fold = workspace.getByRole(
        'button',
        {
          name: 'Fold chat',
          exact: true,
        },
      )
      expect(await fold.isEnabled()).toBe(true)
      await fold.click()
      await workspace.getByRole(
        'button',
        {
          name: 'Unfold chat',
          exact: true,
        },
      ).click()
      expect(await page.getByText(
        'Starting… Showing last saved data (read-only).',
        { exact: true },
      ).isVisible()).toBe(true)
      expect(await workspace.getByText(
        /Othrys is starting|still connecting/,
        { exact: true },
      ).count()).toBe(0)
      const status = await page.getByText(
        'Starting… Showing last saved data (read-only).',
        { exact: true },
      ).boundingBox()
      expect(status?.x).toBeGreaterThanOrEqual(0)
      expect(status!.x + status!.width).toBeLessThanOrEqual(page.viewportSize()!.width)
      expect(await reply.isEditable()).toBe(false)
      const dictate = workspace.getByRole(
        'button',
        {
          name: 'Dictate reply',
          exact: true,
        },
      )
      const attachments = workspace.getByRole(
        'button',
        {
          name: 'Add to message',
          exact: true,
        },
      )
      expect(await dictate.isDisabled()).toBe(true)
      expect(await attachments.isDisabled()).toBe(true)
      const form = workspace.locator('form').filter({
        has: page.getByRole(
          'textbox',
          {
            name: 'Reply to Titan',
            exact: true,
          },
        ),
      })
      await form.evaluate(element => {
        element.setAttribute(
          'tabindex',
          '-1',
        )

        if (element instanceof HTMLElement) {
          element.focus()
        }
      })
      await page.keyboard.press('Alt+t')
      await nextFrames({
        page,
        count: 2,
      })
      expect(await form.locator('[data-voice]').getAttribute('data-voice')).toBe('idle')

      const startupRefresh = Promise.withResolvers<Route>()
      await page.route(
        '**/api/startup?*',
        startupRefresh.resolve,
        { times: 1 },
      )
      await fold.click()
      const refreshRoute = await startupRefresh.promise
      await refreshRoute.abort()
      await workspace.getByRole(
        'button',
        {
          name: 'Unfold chat',
          exact: true,
        },
      ).click()
      await nextFrames({
        page,
        count: 2,
      })
      expect(await workspace.getAttribute('data-starting')).toBe('true')
      expect(await reply.isEditable()).toBe(false)

      await finish()
      await until({
        what: 'live connection',
        check: async () => await workspace.getAttribute('data-connected') === 'true',
      })
      expect(await workspace.getAttribute('data-starting')).toBe(null)
      expect(await reply.isEditable()).toBe(true)
      expect(await dictate.isEnabled()).toBe(true)
      expect(await attachments.isEnabled()).toBe(true)
      expect(await workspace.getByText(
        'Saved startup card',
        { exact: true },
      ).isVisible()).toBe(true)
    } finally {
      await finish()
    }
  },
)

test(
  'on a phone the chat stays where the saved one stood while its Titan gets ready',
  async () => {
    const titan = await app.titan()
    await titan.owner({
      args: [
        'titan',
        'send',
        '--text',
        'Saved phone conversation',
      ],
    })
    const {
      port,
      finish,
    } = await pausedStart()
    const titanReady = Promise.withResolvers<void>()

    try {
      const page = await openTitan({
        port,
        titanId: titan.id,
        engine: 'chromium',
        viewport: {
          width: 390,
          height: 844,
        },
        touch: true,
        beforeLoad: ({ page }) => page.routeWebSocket(
          /\/ws/,
          socket => {
            socket.connectToServer().onMessage(async message => {
              if (String(message).includes('"type":"latest"')) {
                await titanReady.promise
              }

              socket.send(message)
            })
          },
        ),
      })
      const workspace = page.locator('[data-titan-workspace][data-active=true]')
      const chat = workspace.locator('.titan-chat')
      await workspace.getByText(
        'Saved phone conversation',
        { exact: true },
      ).first()
        .waitFor()
      const { y: savedTop } = (await chat.boundingBox())!

      await finish()
      await until({
        what: 'the live board, before its Titan is ready',
        check: async () => await workspace.getAttribute('data-starting') === null,
      })
      expect(await workspace.getAttribute('data-connected')).toBe('false')
      expect((await chat.boundingBox())!.y).toBe(savedTop)

      titanReady.resolve()
      await until({
        what: 'live connection',
        check: async () => await workspace.getAttribute('data-connected') === 'true',
      })
    } finally {
      titanReady.resolve()
      await finish()
    }
  },
)

test(
  'the first picture holds the open Titan, and the other Titans follow by themselves',
  async () => {
    const other = await app.titan()
    const opened = await app.titan()

    for (const titan of [
      other,
      opened,
    ]) {
      await titan.owner({
        args: [
          'task',
          'create',
          '--no-start',
          '--title',
          `Card of ${titan.id}`,
        ],
      })
    }

    const page = await openTitan({
      port: app.port(),
      titanId: opened.id,
      engine: 'chromium',
      beforeLoad: async ({ page }) => {
        await page.addInitScript(() => {
          const drawn = ({ active }: { active: boolean }) =>
            document.querySelector(`[data-titan-workspace][data-active=${active}] [data-task]`) !== null
          const observer = new MutationObserver(() => {
            if (drawn({ active: true })) {
              document.documentElement.dataset.othersDrawn = String(drawn({ active: false }))
              observer.disconnect()
            }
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
    await page.locator(`[data-titan-workspace="${other.id}"] [data-task]`)
      .waitFor({ state: 'attached' })
    expect(await page.locator('html').getAttribute('data-others-drawn')).toBe('false')
  },
)

test(
  'the top bar has its gift from the first picture, and its + only with the Titans it stands behind',
  async () => {
    const titan = await app.titan()
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
      engine: 'chromium',
      beforeLoad: async ({ page }) => {
        await page.addInitScript(() => {
          const inBar = ({ selector }: { selector: string }) =>
            document.querySelector(`header ${selector}`) !== null
          const observer = new MutationObserver(() => {
            const { dataset } = document.documentElement

            if (inBar({ selector: '[aria-label="Usage"]' }) && !inBar({ selector: '.whats-new' })) {
              dataset.giftLate = 'true'
            }

            if (inBar({ selector: '[aria-label="New Titan or polis"]' }) && !inBar({ selector: '.polis-badge' })) {
              dataset.createEarly = 'true'
            }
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
    const bar = page.getByRole(
      'banner',
      { name: 'Othrys navigation' },
    )
    await page.locator('[data-titan-workspace][data-active=true][data-connected=true]').waitFor()

    for (const name of [
      /^What's new/,
      'New Titan or polis',
    ]) {
      await bar.getByRole(
        'button',
        { name },
      ).waitFor()
    }

    const root = page.locator('html')
    expect.soft(await root.getAttribute('data-gift-late')).toBe(null)
    expect.soft(await root.getAttribute('data-create-early')).toBe(null)
  },
)
