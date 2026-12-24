import { beforeAll, expect, test, vi } from 'vitest'
import type { Route } from 'playwright-core'
import { startOthrys, until } from '../setup/othrys.ts'
import { nextFrames, openTitan } from './page.ts'

const gate = vi.hoisted(() => ({
  armed: false,
  entered: () => {},
  wait: Promise.resolve(),
}))
vi.mock(
  'node:timers/promises',
  async () => {
    const timers = await vi.importActual<typeof import('node:timers/promises')>('node:timers/promises')

    return {
      ...timers,
      // eslint-disable-next-line othrys/object-params -- Node owns the timer signature.
      setImmediate: async (...args: Parameters<typeof timers.setImmediate>) => {
        if (gate.armed) {
          gate.armed = false
          gate.entered()
          await gate.wait
        }

        return timers.setImmediate(...args)
      },
    }
  },
)

let app: Awaited<ReturnType<typeof startOthrys>>
beforeAll(async () => {
  app = await startOthrys()
})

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
    const port = app.port()
    await app.stop()
    let release = () => {}
    gate.wait = new Promise<void>(resolve => {
      release = resolve
    })
    const paused = new Promise<boolean>(resolve => {
      gate.entered = () => resolve(true)
    })
    gate.armed = true
    const ready = Promise.withResolvers<void>()
    const starting = app.start()

    try {
      expect(await Promise.race([
        paused,
        starting.then(() => false),
      ])).toBe(true)
      const page = await openTitan({
        port,
        titanId: titan.id,
        engine: 'chromium',
        beforeLoad: ({ page }) => page.routeWebSocket(
          /\/ws/,
          socket => {
            const server = socket.connectToServer()
            server.onMessage(async message => {
              if (String(message).includes('"type":"latest"')) {
                await ready.promise
              }

              socket.send(message)
            })
          },
        ),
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

      const chat = workspace.locator('.titan-chat')
      const savedPlace = await chat.boundingBox()
      release()
      await starting
      await until({
        what: 'the live board, before the Titan itself is ready',
        check: async () => await workspace.getAttribute('data-starting') === null,
      })
      expect(await workspace.getAttribute('data-connected')).not.toBe('true')
      expect(await chat.boundingBox()).toEqual(savedPlace)
      ready.resolve()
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
      ready.resolve()
      gate.armed = false
      release()
      await starting
    }
  },
)
