// Runs for: apps/web/src/notifications, apps/server/notifications, apps/web/src/settings, apps/server/settings, apps/web/src/app, apps/web/src/connection, apps/server/connection, apps/web/vite.config.ts, apps/web/src/shared/platform.ts, apps/web/src/chat/chat-drafts.ts, apps/web/src/chat/draft-store.ts, apps/web/src/chat/composer-queue.tsx, apps/server/app, apps/mobile, apps/server/schedules, apps/server/cli/commands/schedule.ts, apps/web/src/schedules
import { randomUUID } from 'node:crypto'
import { deliverNotifications } from '#notifications/delivery.ts'
import { NOTIFICATION_CHECK_MESSAGE, NOTIFICATION_READ_MESSAGE, NOTIFICATION_TEST_POLL_MS, NOTIFICATION_TEST_WAIT_MS, NOTIFICATION_WORKER_PATH } from '#notifications/browser-contract.ts'
import { notificationInbox, notificationPage, notify, readNotification, testNotification } from '#notifications/notifications.service.ts'
import { clickWorkerNotification, dispatchNotificationPush, holdWorkerDisplay, registerNotificationWorker, workerNotifications } from '../setup/browser/notification-worker.ts'
import { mkdirSync, readFileSync } from 'node:fs'
import { logFiles } from '#diagnostics/log-files.ts'
import { flushLogs } from '#diagnostics/diagnostics.ts'
import { join } from 'node:path'
import type { Page } from 'playwright-core'
import { beforeAll, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import { othrysHome } from '#store/storage.ts'
import { changeNotifications, readNotifications } from '#notifications/files.ts'
import { startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'
import { editSettings } from '../setup/settings-file.ts'
import { nextFrames, openTitan } from '../setup/browser/page.ts'
import { browserNotifications } from '../setup/browser/notifications.ts'
import { workerTimers } from '../setup/clock.ts'
import { androidNotifications } from '../setup/browser/android-notifications.ts'
import { removeScratch } from '../setup/scratch.ts'

const noticeSchedule = async ({
  titan,
  title,
}: {
  titan: Titan
  title: string
}) => {
  const id = randomUUID()
  await titan.owner({
    args: [
      'schedule',
      '--id',
      id,
      '--save',
      JSON.stringify({
        title,
        enabled: false,
        when: {
          kind: 'daily',
          firstDate: '2020-01-01',
          time: '09:00',
        },
        action: {
          kind: 'reminder',
          text: 'Read the notice',
        },
      }),
    ],
  })

  return id
}

const shownSchedule = async ({
  page,
  title,
}: {
  page: Page
  title: string
}) => {
  const dialog = page.getByRole(
    'dialog',
    {
      name: 'Schedules',
      exact: true,
    },
  )
  const field = dialog.getByRole(
    'textbox',
    {
      name: 'Title',
      exact: true,
    },
  )
  await field.waitFor({ state: 'visible' })
  await until({
    what: `the notice's schedule ${title} to open`,
    check: async () => await field.inputValue() === title,
  })

  return dialog
}

test(
  'the Android shell uses the shared switch, repairs a lost native subscription, tests this device and preserves Off',
  async () => {
    const titan = await othrys.titan()
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      beforeLoad: ({ page }) => androidNotifications({
        page,
        port: othrys.port(),
      }),
    })
    await page.goto(`https://othrys.example/titan/${titan.id}/settings/access/`)
    const toggle = page.getByRole(
      'switch',
      { name: 'Notifications on this device' },
    )
    await toggle.waitFor({ state: 'visible' })
    expect(await toggle.getAttribute('aria-checked')).toBe('false')
    await toggle.click()
    await until({
      what: 'native device enabled',
      check: async () => await toggle.getAttribute('aria-checked') === 'true',
    })
    const native = await page.evaluate(() => {
      const probe = Reflect.get(
        window,
        'androidNotificationTest',
      ) as {
        state(): { id: string }
        permissionRequests(): number
        permissionInGesture(): boolean
      }

      return {
        ...probe.state(),
        permissionRequests: probe.permissionRequests(),
        gesture: probe.permissionInGesture(),
      }
    })
    expect(native.permissionRequests).toBe(1)
    expect(native.gesture).toBe(true)
    expect(notificationPage()?.devices).toContain(native.id)
    await page.getByRole(
      'button',
      { name: 'Send a test notice' },
    ).click()
    await page.getByRole('status').filter({ hasText: 'Sent, waiting for this app' })
      .waitFor({ state: 'visible' })
    const notice = notificationInbox({ titanId: titan.id }).at(-1)!
    expect(Object.keys(notice.deliveries)).toEqual([native.id])
    const replacement = await page.evaluate(() => (Reflect.get(
      window,
      'androidNotificationTest',
    ) as { replaceSubscriptionDuringRefresh(): string }).replaceSubscriptionDuringRefresh())
    await until({
      what: 'a native subscription changed during refresh is enrolled without another focus',
      check: () => readNotifications()?.devices[native.id]?.subscription.endpoint === replacement,
    })
    await page.evaluate(() => (Reflect.get(
      window,
      'androidNotificationTest',
    ) as { forgetSubscription(): void }).forgetSubscription())
    await page.reload()
    await until({
      what: 'native subscription restored',
      check: async () => await toggle.getAttribute('aria-checked') === 'true',
    })
    expect(await page.evaluate(() => (Reflect.get(
      window,
      'androidNotificationTest',
    ) as { permissionRequests(): number }).permissionRequests())).toBe(0)
    await toggle.click()
    await until({
      what: 'native device removed',
      check: () => !notificationPage()?.devices.includes(native.id),
    })
    await page.reload()
    await toggle.waitFor({ state: 'visible' })
    expect(await toggle.getAttribute('aria-checked')).toBe('false')
    expect(await page.evaluate(() => (Reflect.get(
      window,
      'notificationTest',
    ) as { permissionRequests(): number }).permissionRequests())).toBe(0)
  },
)

test(
  'the Android shell reports denied native permission without enrolling or asking the browser',
  async () => {
    const titan = await othrys.titan()
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      beforeLoad: ({ page }) => androidNotifications({
        page,
        port: othrys.port(),
        denied: true,
      }),
    })
    await page.goto(`https://othrys.example/titan/${titan.id}/settings/access/`)
    const toggle = page.getByRole(
      'switch',
      { name: 'Notifications on this device' },
    )
    await toggle.click()
    await page.getByRole('alert').filter({ hasText: 'Notifications were not allowed.' })
      .waitFor({ state: 'visible' })
    expect(await toggle.getAttribute('aria-checked')).toBe('false')
    const native = await page.evaluate(() => (Reflect.get(
      window,
      'androidNotificationTest',
    ) as {
      state(): { id: string }
      requests: string[]
    }).state())
    expect(notificationPage()?.devices).not.toContain(native.id)
    expect(await page.evaluate(() => (Reflect.get(
      window,
      'notificationTest',
    ) as { permissionRequests(): number }).permissionRequests())).toBe(0)
  },
)

test(
  'a native notification opens its target in the running page and keeps the composer draft',
  async () => {
    const titan = await othrys.titan()
    const other = await othrys.titan()
    const schedule = await noticeSchedule({
      titan: other,
      title: 'Native notice target',
    })
    const id = randomUUID()
    await notify({
      titanId: other.id,
      id,
      title: 'Made-up native notice',
      body: 'Made-up text',
      source: 'agent',
      target: {
        kind: 'schedule',
        id: schedule,
      },
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      beforeLoad: ({ page }) => androidNotifications({
        page,
        port: othrys.port(),
      }),
    })
    await page.goto(`https://othrys.example/titan/${titan.id}/`)
    const composer = page.locator(`[data-titan-workspace="${titan.id}"] .titan-chat`).getByRole(
      'textbox',
      {
        name: 'Reply to Titan',
        exact: true,
      },
    )
    await composer.fill('Keep this native-notification draft')
    const marker = randomUUID()
    await page.evaluate(
      ({
        marker,
        url,
      }) => {
        Reflect.set(
          window,
          'nativePageMarker',
          marker,
        )
        ;(Reflect.get(
          window,
          'androidNotificationTest',
        ) as { open({ url }: { url: string }): void }).open({ url })
      },
      {
        marker,
        url: `https://othrys.example/titan/${other.id}/?notification=${id}`,
      },
    )
    const schedules = await shownSchedule({
      page,
      title: 'Native notice target',
    })
    await page.waitForURL(`**/titan/${other.id}/`)
    expect(await page.evaluate(() => Reflect.get(
      window,
      'nativePageMarker',
    ))).toBe(marker)
    await schedules.getByRole(
      'button',
      {
        name: 'Close',
        exact: true,
      },
    ).click()
    await schedules.waitFor({ state: 'hidden' })
    await page.goBack()
    await composer.waitFor({ state: 'visible' })
    expect(await composer.innerText()).toBe('Keep this native-notification draft')
  },
)

const push = vi.hoisted(() => ({
  send: vi.fn(async () => ({
    statusCode: 201,
    headers: {},
    body: '',
  })),
}))
vi.mock(
  'web-push',
  async () => ({
    ...await vi.importActual<typeof import('web-push')>('web-push'),
    sendNotification: push.send,
  }),
)
let othrys: Othrys
beforeAll(async () => {
  othrys = await startOthrys()
  editSettings({
    change: ({ document }) => {
      document.global.allowedHosts = ['othrys.example']
    },
  })
  await until({
    what: 'HTTPS browser origin allowed',
    check: async () => (await fetch(
      `http://127.0.0.1:${othrys.port()}/`,
      { headers: { origin: 'https://othrys.example' } },
    )).ok,
  })
})
// KEEP: The page lists all Titans and schedules, so earlier tests must leave none.
beforeEach(() => othrys.restart({
  whileStopped: () => removeScratch({
    path: join(
      othrysHome(),
      'schedules',
    ),
  }),
}))

test(
  'this device asks permission on a press, sends one test, restores a missing worker, and keeps Off after reopening',
  async () => {
    const titan = await othrys.titan()
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      beforeLoad: ({ page }) => browserNotifications({
        page,
        port: othrys.port(),
      }),
    })
    await page.goto(`https://othrys.example/titan/${titan.id}/settings/access/`)
    const toggle = page.getByRole(
      'switch',
      { name: 'Notifications on this device' },
    )
    await toggle.waitFor({ state: 'visible' })
    expect(await toggle.getAttribute('aria-checked')).toBe('false')
    const pictures = join(
      othrysHome(),
      'screenshots',
    )
    mkdirSync(
      pictures,
      { recursive: true },
    )

    const capture = async ({ state }: { state: 'disabled' | 'enabled' }) => {
      for (const theme of [
        'light',
        'dark',
      ]) {
        editSettings({
          change: ({ document }) => {
            document.global.theme = theme
          },
        })

        for (const width of [
          390,
          1440,
        ]) {
          await page.setViewportSize({
            width,
            height: 900,
          })
          await page.reload()
          await toggle.waitFor({ state: 'visible' })
          await until({
            what: `notification switch ${state}`,
            check: async () => await toggle.getAttribute('aria-checked') === String(state === 'enabled'),
          })
          const fits = await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)
          expect(fits).toBe(true)
          await page.screenshot({
            path: join(
              pictures,
              `notifications-${state}-${width}-${theme}.png`,
            ),
          })
        }
      }
    }

    await capture({ state: 'disabled' })
    await toggle.click()
    await until({
      what: 'this browser enrolled',
      check: async () => await toggle.getAttribute('aria-checked') === 'true' && (notificationPage()?.devices.length ?? 0) > 0,
    })
    expect(await page.evaluate(() => (Reflect.get(
      window,
      'notificationTest',
    ) as { permissionInGesture(): boolean }).permissionInGesture())).toBe(true)
    await capture({ state: 'enabled' })

    for (const corrupt of [
      'json',
      'id',
    ]) {
      await page.evaluate(
        ({ corrupt }) => {
          const key = Object.keys(localStorage).find(key => key.startsWith('othrys:notifications:'))!
          const value = JSON.parse(localStorage.getItem(key)!)
          localStorage.setItem(
            key,
            corrupt === 'json' ? '{broken' : JSON.stringify({
              ...value,
              id: 'broken',
            }),
          )
        },
        { corrupt },
      )
      await page.reload()
      await until({
        what: 'invalid browser preferences recover',
        check: async () => await toggle.getAttribute('aria-checked') === 'true',
      })
    }

    await page.getByRole(
      'button',
      { name: 'Send a test notice' },
    ).click()
    await page.getByRole('status').filter({ hasText: 'Sent, waiting for this browser' })
      .waitFor({ state: 'visible' })
    const notices = notificationInbox({ titanId: titan.id })
    expect(notices).toHaveLength(1)
    expect(Object.keys(notices[0]!.deliveries)).toHaveLength(1)
    await page.reload()
    await until({
      what: 'worker and subscription restored without another prompt',
      check: async () => await toggle.getAttribute('aria-checked') === 'true',
    })
    expect(await page.evaluate(() => (Reflect.get(
      window,
      'notificationTest',
    ) as { permissionRequests(): number }).permissionRequests())).toBe(0)
    await toggle.click()
    await until({
      what: 'notifications disabled',
      check: async () => await toggle.getAttribute('aria-checked') === 'false',
    })
    await page.evaluate(() => {
      const key = Object.keys(localStorage).find(key => key.startsWith('othrys:notifications:'))!
      const saved = JSON.parse(localStorage.getItem(key)!)
      localStorage.setItem(
        key,
        JSON.stringify({
          ...saved,
          id: 'broken',
        }),
      )
    })
    await page.reload()
    await toggle.waitFor({ state: 'visible' })
    expect(await toggle.getAttribute('aria-checked')).toBe('false')
    await page.getByRole('alert').waitFor({ state: 'hidden' })
    expect(await page.evaluate(() => (Reflect.get(
      window,
      'notificationTest',
    ) as { subscribed(): boolean }).subscribed())).toBe(false)
  },
)

test(
  'a denied permission stays off and a plain HTTP address explains how to enable notifications',
  async () => {
    const titan = await othrys.titan()
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      beforeLoad: ({ page }) => browserNotifications({
        page,
        port: othrys.port(),
        denied: true,
      }),
    })
    await page.goto(`https://othrys.example/titan/${titan.id}/settings/access/`)
    const toggle = page.getByRole(
      'switch',
      { name: 'Notifications on this device' },
    )
    await toggle.click()
    await page.getByRole('alert').filter({ hasText: 'not allowed' })
      .waitFor({ state: 'visible' })
    expect(await toggle.getAttribute('aria-checked')).toBe('false')
    await page.goto(`http://127.0.0.1:${othrys.port()}/settings/access/`)
    await page.getByText(
      'Open your HTTPS Othrys address to enable notifications.',
      { exact: true },
    ).waitFor({ state: 'visible' })
    expect(await toggle.isDisabled()).toBe(true)
  },
)

test(
  'the real notification worker uses device time, replaces redeliveries silently, shows unreadable pushes and never intercepts page requests',
  async () => {
    const titan = await othrys.titan()
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      timezone: 'UTC',
    })
    const worker = await registerNotificationWorker({ page })
    await worker.evaluate(() => {
      Reflect.set(
        Promise,
        'withResolvers',
        undefined,
      )
    })
    const id = randomUUID()
    await notify({
      titanId: titan.id,
      id,
      title: 'Example reminder',
      body: 'Made-up text',
      source: 'reminder',
      target: {
        kind: 'schedule',
        id: randomUUID(),
      },
    })
    const url = `http://127.0.0.1:${othrys.port()}/titan/${titan.id}/?notification=${id}`
    const text = JSON.stringify({
      notification: {
        title: 'Example reminder',
        body: 'Made-up text',
        navigate: url,
        data: {
          id,
          dueAt: '2026-12-28T09:00:00Z',
        },
      },
    })
    const now = Date.parse('2026-12-28T09:05:00Z')
    await dispatchNotificationPush({
      worker,
      text,
      now,
    })
    let shown = (await workerNotifications({ worker })).filter(item => item.tag === id)
    expect(shown).toHaveLength(1)
    expect(shown[0]).toMatchObject({
      body: 'Late, due 09:00\nMade-up text',
      silent: false,
    })
    await dispatchNotificationPush({
      worker,
      text,
      now,
    })
    shown = (await workerNotifications({ worker })).filter(item => item.tag === id)
    expect(shown).toHaveLength(1)
    expect(shown[0]?.silent).toBe(true)
    readNotification({
      titanId: titan.id,
      id,
    })
    await until({
      what: 'a read on another device closes the open notification',
      check: async () => (await workerNotifications({ worker })).every(item => item.tag !== id),
    })
    await dispatchNotificationPush({
      worker,
      text: 'not JSON',
      now,
    })
    expect(await workerNotifications({ worker })).toContainEqual(expect.objectContaining({
      body: 'Open Othrys to see the update.',
      data: {
        id: 'othrys-update',
        url: `http://127.0.0.1:${othrys.port()}/`,
      },
    }))
    expect(await worker.evaluate(() => caches.keys())).toEqual([])
    const reloaded = await page.reload()
    expect(reloaded?.fromServiceWorker()).toBe(false)
  },
)

test(
  'a notification focuses its window and preserves composer and queued drafts across same-Titan and other-Titan targets',
  async () => {
    const titan = await othrys.titan({ id: 'NoticeCapital' })
    const other = await othrys.titan()
    await titan.chat({ text: 'Begin' })
    await until({
      what: 'initial fake turn finished',
      check: () => othrys.home().scopes[titan.id]?.queue.chat?.working === false,
    })
    const busy = othrys.claude.plan({
      titan: titan.id,
      text: 'Example held work',
      hold: true,
    })
    onTestFinished(() => {
      busy.release()
    })
    await titan.chat({ text: 'Example held work' })
    await titan.owner({
      args: [
        'send',
        '--queue',
        '--text',
        'Original queued message',
      ],
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      timezone: 'UTC',
    })
    const worker = await registerNotificationWorker({ page })
    const chat = page.locator(`[data-titan-workspace="${titan.id}"] .titan-chat`)
    const composer = chat.getByRole(
      'textbox',
      {
        name: 'Reply to Titan',
        exact: true,
      },
    )
    await composer.fill('Keep this unsent message')
    await chat.locator('[data-queue-message]').click()
    const editor = chat.getByRole(
      'textbox',
      {
        name: 'Edit queued message',
        exact: true,
      },
    )
    await editor.fill('Keep this unsaved queue edit')

    for (const {
      target,
      title,
    } of [
        {
          target: titan,
          title: 'Same-Titan notice target',
        },
        {
          target: other,
          title: 'Other-Titan notice target',
        },
      ]) {
      const id = randomUUID()
      const schedule = await noticeSchedule({
        titan: target,
        title,
      })
      await notify({
        titanId: target.id,
        id,
        title: 'Example schedule',
        body: 'Made-up text',
        source: 'reminder',
        target: {
          kind: 'schedule',
          id: schedule,
        },
      })
      const url = `http://127.0.0.1:${othrys.port()}/titan/${target.id}/?notification=${id}`
      await dispatchNotificationPush({
        worker,
        text: JSON.stringify({
          notification: {
            title: 'Example schedule',
            body: 'Made-up text',
            navigate: url,
            data: { id },
          },
        }),
        now: Date.parse('2026-12-28T09:00:00Z'),
      })
      expect(await clickWorkerNotification({
        worker,
        tag: id,
      })).toMatchObject({ opened: [] })
      const schedules = await shownSchedule({
        page,
        title,
      })
      await page.waitForURL(`**/titan/${target.id}/`)
      const opened = notificationInbox({ titanId: target.id }).find(notice => notice.id === id)
      expect(opened?.readAt).toBeTruthy()
      await schedules.getByRole(
        'button',
        {
          name: 'Close',
          exact: true,
        },
      ).click()
      await schedules.waitFor({ state: 'hidden' })
      await page.goBack()
      await page.waitForURL(`**/titan/${titan.id}/`)
      await editor.waitFor({ state: 'visible' })
      expect(await editor.innerText()).toBe('Keep this unsaved queue edit')
      await composer.waitFor({ state: 'visible' })
      expect(await composer.innerText()).toBe('Keep this unsent message')
    }
  },
)

test.each([
  {
    outcome: 'arrived',
    native: false,
    delivery: 'accepted',
    expected: 'Test notice arrived',
  },
  {
    outcome: 'accepted',
    native: false,
    delivery: 'accepted',
    expected: 'Google has it, but this browser has not confirmed arrival.',
  },
  {
    outcome: 'unconfirmed',
    native: false,
    delivery: 'accepted',
    expected: 'Google has it, but this browser has not confirmed arrival.',
  },
  {
    outcome: 'offline',
    native: false,
    delivery: 'queued',
    expected: 'Othrys is still trying to send the test notice.',
  },
  {
    outcome: 'failed',
    native: false,
    delivery: 'failed',
    expected: 'Othrys could not send the test notice.',
  },
  {
    outcome: 'unavailable',
    native: false,
    delivery: 'accepted',
    expected: 'The test notice is no longer available.',
  },
  {
    outcome: 'expired',
    native: false,
    delivery: 'queued',
    expected: 'The test notice expired before it was sent.',
  },
  {
    outcome: 'recovered',
    native: false,
    delivery: 'accepted',
    expected: 'Sent, waiting for this browser',
  },
  {
    outcome: 'arrived',
    native: true,
    delivery: 'accepted',
    expected: 'Test notice arrived',
  },
  {
    outcome: 'accepted',
    native: true,
    delivery: 'accepted',
    expected: 'Google has it, but this app has not confirmed arrival.',
  },
  {
    outcome: 'offline',
    native: true,
    delivery: 'queued',
    expected: 'Othrys is still trying to send the test notice.',
  },
  {
    outcome: 'failed',
    native: true,
    delivery: 'failed',
    expected: 'Othrys could not send the test notice.',
  },
  {
    outcome: 'unconfirmed',
    native: true,
    delivery: 'accepted',
    expected: 'Google has it, but this app has not confirmed arrival.',
  },
  {
    outcome: 'silent',
    native: true,
    delivery: 'accepted',
    expected: 'Google has it, but this app has not confirmed arrival.',
  },
] as const)(
  'the test notice reports $outcome from its receiver (native: $native) and outbound result',
  async ({
    outcome,
    native,
    delivery,
    expected,
  }) => {
    const statusFailure = { active: outcome === 'recovered' }
    const systemHelp = native ? 'If nothing appeared, allow Othrys notifications in Android settings.' : 'If nothing appeared, allow this browser’s notifications in your system settings.'
    const titan = await othrys.titan()
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      beforeLoad: ({ page }) => native ? androidNotifications({
        page,
        port: othrys.port(),
        failStatus: outcome === 'arrived',
        oldApp: outcome === 'unconfirmed',
        silentArrival: outcome === 'silent',
      }) : browserNotifications({
        page,
        port: othrys.port(),
        failArrival: outcome === 'unconfirmed',
        failStatus: outcome === 'arrived' ? true : statusFailure,
      }),
    })
    await page.goto(`https://othrys.example/titan/${titan.id}/settings/access/`)
    const testClock = new Date('2026-12-28T15:00:00Z')
    await page.clock.install({ time: testClock })
    await page.getByRole(
      'switch',
      { name: 'Notifications on this device' },
    ).click()
    const button = page.getByRole(
      'button',
      { name: 'Send a test notice' },
    )
    await until({
      what: 'test device enabled',
      check: () => button.isEnabled(),
    })

    const upstream = await vi.importActual<typeof import('web-push')>('web-push')

    if (outcome === 'recovered') {
      await page.clock.setFixedTime(testClock)
    }

    const sendCalls: unknown[][] = push.send.mock.calls
    push.send.mockImplementation(async () => {
      const payload = JSON.parse(String(sendCalls.at(-1)![1]))
      const thisTest = payload.notification.navigate.includes(`/titan/${titan.id}/`)

      if (thisTest && (outcome === 'offline' || outcome === 'expired')) {
        throw Object.assign(
          new Error('Example offline'),
          { code: 'ENETUNREACH' },
        )
      }

      if (thisTest && outcome === 'failed') {
        throw new upstream.WebPushError(
          'Example refusal',
          400,
          {},
          '',
          'https://fcm.googleapis.com/wp/example',
        )
      }

      return {
        statusCode: 201,
        headers: {},
        body: '',
      }
    })
    onTestFinished(() => {
      push.send.mockResolvedValue({
        statusCode: 201,
        headers: {},
        body: '',
      })
    })

    await button.click()
    await until({
      what: 'test notice queued',
      check: () => notificationInbox({ titanId: titan.id }).length === 1,
    })
    const notice = notificationInbox({ titanId: titan.id })[0]!
    await deliverNotifications({
      titanId: titan.id,
      closing: new AbortController().signal,
    })
    await until({
      what: 'outbound test result',
      check: () => {
        const deliveries = notificationInbox({ titanId: titan.id })[0]!.deliveries

        return Object.values(deliveries)[0]?.status === delivery
      },
    })

    if (outcome === 'unavailable') {
      changeNotifications({
        change: ({ state }) => {
          delete state.notices[notice.id]
        },
      })
    }

    if (outcome === 'expired') {
      changeNotifications({
        change: ({ state }) => {
          const expired = state.notices[notice.id]!
          expired.expiresAt = '2000-01-01T00:00:00.000Z'

          for (const recipient of Object.values(expired.deliveries)) {
            recipient.nextAt = expired.expiresAt
          }
        },
      })
      await deliverNotifications({
        titanId: titan.id,
        closing: new AbortController().signal,
      })
    }

    const status = page.getByRole('status')

    if (outcome === 'recovered') {
      await status.filter({ hasText: 'The test notice status could not be checked.' }).waitFor()
      statusFailure.active = false
      await page.clock.runFor(NOTIFICATION_TEST_POLL_MS)
      await status.filter({ hasText: expected }).waitFor()

      return
    }

    if (outcome === 'arrived') {
      await page.evaluate(
        ({
          id,
          native,
        }) => {
          (Reflect.get(
            window,
            native ? 'androidNotificationTest' : 'notificationTest',
          ) as { shown({ id }: { id: string }): void }).shown({ id })
        },
        {
          id: notice.id,
          native,
        },
      )
      await status.filter({ hasText: 'Test notice arrived' }).waitFor()
      await page.getByText(systemHelp).waitFor()
      await page.evaluate(() => {
        const key = Object.keys(localStorage).find(key => key.startsWith('othrys:notifications:') && key.endsWith(':test'))!
        const test = JSON.parse(localStorage.getItem(key)!)
        localStorage.setItem(
          key,
          JSON.stringify({
            ...test,
            arrived: false,
          }),
        )
      })
      await page.reload()
      await status.filter({ hasText: 'Test notice arrived' }).waitFor()
    } else {
      expect(await status.filter({ hasText: 'Test notice arrived' }).count()).toBe(0)

      if (outcome === 'accepted') {
        const other = await othrys.titan()
        await page.goto(`https://othrys.example/titan/${other.id}/settings/access/`)
      }

      await page.clock.setSystemTime(new Date(testClock.getTime() + NOTIFICATION_TEST_WAIT_MS))
      await page.evaluate(() => dispatchEvent(new Event('focus')))
      await status.filter({ hasText: expected }).waitFor()
      expect(await page.getByText(systemHelp).count()).toBe(0)
    }

    if (outcome === 'arrived' || outcome === 'accepted') {
      const pictures = join(
        othrysHome(),
        'screenshots',
      )
      mkdirSync(
        pictures,
        { recursive: true },
      )

      for (const theme of [
        'light',
        'dark',
      ]) {
        editSettings({
          change: ({ document }) => {
            document.global.theme = theme
          },
        })

        for (const width of [
          390,
          1440,
        ]) {
          await page.setViewportSize({
            width,
            height: 900,
          })
          await page.reload()
          await until({
            what: 'enabled device restored before its picture',
            check: async () => await page.getByRole(
              'switch',
              { name: 'Notifications on this device' },
            ).getAttribute('aria-checked') === 'true',
          })
          const label = outcome === 'arrived' ? 'Test notice arrived' : 'Google has it'
          await status.filter({ hasText: label }).waitFor()
          const fits = await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)
          expect(fits).toBe(true)
          await page.screenshot({
            path: join(
              pictures,
              `notifications-test-${native ? 'android' : 'browser'}-${outcome}-${width}-${theme}.png`,
            ),
          })
        }
      }
    }

    if (outcome === 'accepted') {
      await page.evaluate(
        ({
          id,
          native,
        }) => {
          (Reflect.get(
            window,
            native ? 'androidNotificationTest' : 'notificationTest',
          ) as { shown({ id }: { id: string }): void }).shown({ id })
        },
        {
          id: notice.id,
          native,
        },
      )
      await status.filter({ hasText: 'Test notice arrived' }).waitFor()
    }
  },
)

test.each([
  { failure: 'refused' },
  { failure: 'unknown' },
] as const)(
  'a $failure test command keeps only an uncertain saved test for retry',
  async ({ failure }) => {
    const titan = await othrys.titan()
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      beforeLoad: ({ page }) => browserNotifications({
        page,
        port: othrys.port(),
        failTest: failure,
      }),
    })
    await page.goto(`https://othrys.example/titan/${titan.id}/settings/access/`)
    await page.clock.install({ time: new Date('2026-12-28T15:00:00Z') })
    await page.getByRole(
      'switch',
      { name: 'Notifications on this device' },
    ).click()
    const button = page.getByRole(
      'button',
      { name: 'Send a test notice' },
    )
    await until({
      what: 'test device enabled',
      check: () => button.isEnabled(),
    })
    const saved = () => page.evaluate(() => {
      const key = Object.keys(localStorage).find(key => key.startsWith('othrys:notifications:') && key.endsWith(':test'))

      return key ? JSON.parse(localStorage.getItem(key)!).id as string : null
    })
    const waiting = page.getByRole('status').filter({ hasText: 'Sent, waiting for this browser' })

    if (failure === 'refused') {
      await button.click()
      await page.getByRole('alert').filter({ hasText: 'Example refused test' })
        .waitFor()
      expect(await saved()).toBeNull()
      expect(await waiting.count()).toBe(0)

      return
    }

    await button.click()
    await page.clock.fastForward(3_600_000)
    const alert = page.getByRole('alert').filter({ hasText: 'could not be confirmed' })
    await alert.waitFor()
    const first = await saved()
    expect(first).not.toBeNull()
    await button.click()
    await page.clock.fastForward(3_600_000)
    await alert.waitFor()
    expect(await saved()).toBe(first)
  },
)

test(
  'an older refused test cannot erase a newer test saved by another tab',
  async () => {
    const titan = await othrys.titan()
    const held: {
      id?: string
      release?(): void
    } = {}
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      beforeLoad: ({ page }) => browserNotifications({
        page,
        port: othrys.port(),
        shared: true,
        holdTest: held,
      }),
    })
    await page.goto(`https://othrys.example/titan/${titan.id}/settings/access/`)
    await page.getByRole(
      'switch',
      { name: 'Notifications on this device' },
    ).click()
    const first = page.getByRole(
      'button',
      { name: 'Send a test notice' },
    )
    await until({
      what: 'first tab device ready',
      check: () => first.isEnabled(),
    })
    const second = await page.context().newPage()
    await browserNotifications({
      page: second,
      port: othrys.port(),
      shared: true,
    })
    await second.goto(`https://othrys.example/titan/${titan.id}/settings/access/`)
    const next = second.getByRole(
      'button',
      { name: 'Send a test notice' },
    )
    await until({
      what: 'second tab device ready',
      check: () => next.isEnabled(),
    })
    await first.click()
    await until({
      what: 'older command held before refusal',
      check: () => held.release !== undefined,
    })
    await next.click()
    await until({
      what: 'newer test saved by the server',
      check: () => notificationInbox({ titanId: titan.id }).length === 1,
    })
    const newer = notificationInbox({ titanId: titan.id })[0]!.id
    expect(newer).not.toBe(held.id)
    held.release!()
    await page.getByRole('alert').filter({ hasText: 'Example held test refused' })
      .waitFor()

    for (const tab of [
      page,
      second,
    ]) {
      const saved = await tab.evaluate(() => {
        const key = Object.keys(localStorage).find(key => key.startsWith('othrys:notifications:') && key.endsWith(':test'))
        const text = key ? localStorage.getItem(key) : null

        return text ? JSON.parse(text).id as string : null
      })
      expect(saved).toBe(newer)
    }
  },
)

test(
  'only a completed worker display confirms arrival, including after the page reopens',
  async () => {
    const titan = await othrys.titan()
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    const worker = await registerNotificationWorker({ page })
    const id = randomUUID()
    const readOnly = randomUUID()
    const check = async ({ id }: { id: string }) => page.evaluate(
      async ({ id }) => {
        const registration = await navigator.serviceWorker.ready

        return new Promise<boolean>(resolve => {
          const channel = new MessageChannel()

          channel.port1.onmessage = event => {
            channel.port1.close()
            resolve(event.data.shown === true)
          }

          registration.active!.postMessage(
            {
              type: 'othrys:notification-check',
              id,
            },
            [channel.port2],
          )
        })
      },
      { id },
    )
    await page.evaluate(
      async ({ id }) => {
        const registration = await navigator.serviceWorker.ready
        registration.active!.postMessage({
          type: 'othrys:notification-read',
          ids: [id],
        })
      },
      { id: readOnly },
    )
    expect(await check({ id: readOnly })).toBe(false)
    await page.evaluate(() => {
      Reflect.set(
        window,
        'shownNotifications',
        [],
      )
      navigator.serviceWorker.addEventListener(
        'message',
        event => {
          if (event.data?.type === 'othrys:notification-shown') {
            Reflect.get(
              window,
              'shownNotifications',
            ).push(event.data.id)
          }
        },
      )
    })
    await worker.evaluate(() => {
      const registration = (self as unknown as ServiceWorkerGlobalScope).registration
      const original = registration.showNotification.bind(registration)
      let release = () => {}
      let entered = false
      const gate = new Promise<void>(resolve => {
        release = resolve
      })

      // eslint-disable-next-line othrys/object-params -- ServiceWorkerRegistration owns this signature.
      registration.showNotification = async (
        title,
        options,
      ) => {
        entered = true
        await gate

        return original(
          title,
          options,
        )
      }

      Reflect.set(
        self,
        'displayProof',
        {
          entered: () => entered,
          release: () => {
            registration.showNotification = original; release()
          },
        },
      )
    })
    const pushed = dispatchNotificationPush({
      worker,
      now: Date.parse('2026-12-28T15:00:00Z'),
      text: JSON.stringify({
        notification: {
          title: 'Example test',
          body: 'Made-up text',
          navigate: `http://127.0.0.1:${othrys.port()}/titan/${titan.id}/`,
          data: { id },
        },
      }),
    })
    await until({
      what: 'display held at the OS boundary',
      check: () => worker.evaluate(() => Reflect.get(
        self,
        'displayProof',
      ).entered()),
    })
    expect(await check({ id })).toBe(false)
    expect(await page.evaluate(() => Reflect.get(
      window,
      'shownNotifications',
    ))).toEqual([])
    await worker.evaluate(() => Reflect.get(
      self,
      'displayProof',
    ).release())
    await pushed
    await until({
      what: 'worker confirms actual display to the open page',
      check: () => page.evaluate(
        ({ id }) => Reflect.get(
          window,
          'shownNotifications',
        ).includes(id),
        { id },
      ),
    })
    expect(await check({ id })).toBe(true)
    await page.reload()
    expect(await check({ id })).toBe(true)
    expect(await check({ id: readOnly })).toBe(false)
    await dispatchNotificationPush({
      worker,
      now: Date.parse('2027-02-01T15:00:00Z'),
      text: JSON.stringify({
        notification: {
          title: 'Example refreshed',
          body: 'Made-up text',
          navigate: `http://127.0.0.1:${othrys.port()}/titan/${titan.id}/`,
          data: { id },
        },
      }),
    })
    expect(await check({ id })).toBe(true)
  },
)

async function notificationsOnInTwoTabs({
  holdEnroll,
}: {
  holdEnroll?: { release?(): void }
} = {}) {
  const titan = await othrys.titan()
  const page = await openTitan({
    port: othrys.port(),
    titanId: titan.id,
    beforeLoad: ({ page }) => browserNotifications({
      page,
      port: othrys.port(),
      shared: true,
    }),
  })
  await page.goto(`https://othrys.example/titan/${titan.id}/settings/access/`)
  const toggle = page.getByRole(
    'switch',
    { name: 'Notifications on this device' },
  )
  await toggle.click()
  await until({
    what: 'first tab enabled',
    check: async () => await toggle.getAttribute('aria-checked') === 'true' && await page.getByRole(
      'button',
      { name: 'Send a test notice' },
    ).isEnabled(),
  })
  const second = await page.context().newPage()
  await browserNotifications({
    page: second,
    port: othrys.port(),
    shared: true,
    holdEnroll,
  })
  await second.goto(`https://othrys.example/titan/${titan.id}/settings/access/`)
  const other = second.getByRole(
    'switch',
    { name: 'Notifications on this device' },
  )
  await until({
    what: 'second tab sees enabled device',
    check: async () => await other.getAttribute('aria-checked') === 'true',
  })

  return {
    page,
    toggle,
    second,
    other,
  }
}

const deviceId = ({ page }: { page: Page }): Promise<string> => page.evaluate(() => {
  const key = Object.keys(localStorage).find(key => key.startsWith('othrys:notifications:'))!

  return JSON.parse(localStorage.getItem(key)!).id
})

test(
  'a later On in another tab wins over a delayed unsubscribe',
  async () => {
    const {
      page,
      toggle,
      second,
      other,
    } = await notificationsOnInTwoTabs()
    await page.evaluate(() => (Reflect.get(
      window,
      'notificationTest',
    ) as { holdUnsubscribe(): void }).holdUnsubscribe())
    await toggle.click()
    await until({
      what: 'unsubscribe held at the browser boundary',
      check: () => page.evaluate(() => (Reflect.get(
        window,
        'notificationTest',
      ) as { unsubscribePending(): boolean }).unsubscribePending()),
    })
    await until({
      what: 'other tab receives Off intent',
      check: async () => await other.getAttribute('aria-checked') === 'false',
    })
    await other.click()
    await page.evaluate(() => (Reflect.get(
      window,
      'notificationTest',
    ) as { releaseUnsubscribe(): void }).releaseUnsubscribe())
    await until({
      what: 'later On is confirmed in both tabs',
      check: async () => await other.getAttribute('aria-checked') === 'true' && await toggle.getAttribute('aria-checked') === 'true' && await second.getByRole(
        'button',
        { name: 'Send a test notice' },
      ).isEnabled(),
    })
    const id = await deviceId({ page: second })
    expect(notificationPage()?.devices.filter(device => device === id)).toHaveLength(1)
    await other.click()
    await until({
      what: 'final Off removes the one device',
      check: () => !notificationPage()?.devices.includes(id),
    })
  },
)

test(
  'an Off stays Off when another tab finishes its own setup before it has heard of it',
  async () => {
    const setup: { release?(): void } = {}
    const {
      page,
      toggle,
      second,
    } = await notificationsOnInTwoTabs({ holdEnroll: setup })
    const id = await deviceId({ page })
    await until({
      what: 'the setup of the second tab to reach the server',
      check: () => setup.release !== undefined,
    })
    await second.evaluate(() => {
      const heardSoFar = new Map(Object.entries(localStorage))
      Storage.prototype.getItem = heardSoFar.get.bind(heardSoFar) as Storage['getItem']
    })
    await toggle.click()
    setup.release!()
    await until({
      what: 'the Off to remove the device',
      check: () => !notificationPage()?.devices.includes(id),
    })
    expect(await toggle.getAttribute('aria-checked')).toBe('false')
  },
)

test(
  'automatic repair and read clearing failures are logged without subscription details',
  async () => {
    const titan = await othrys.titan()
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      beforeLoad: ({ page }) => browserNotifications({
        page,
        port: othrys.port(),
        failRegistration: true,
      }),
    })
    await page.goto(`https://othrys.example/titan/${titan.id}/settings/access/`)
    const lines = () => logFiles().flatMap(file => readFileSync(
      file.path,
      'utf8',
    ).trim()
      .split('\n')
      .filter(Boolean)
      .map(line => JSON.parse(line)))
    await until({
      what: 'repair failure recorded',
      check: async () => {
        await flushLogs()

        return lines().some(line => line.operation === 'page.notification-restore' && line.titanId === titan.id)
      },
    })
    await page.evaluate(() => {
      (Reflect.get(
        window,
        'notificationTest',
      ) as { allowRegistration(): void }).allowRegistration(); dispatchEvent(new Event('focus'))
    })
    await until({
      what: 'repair retries on return',
      check: async () => await page.getByRole(
        'switch',
        { name: 'Notifications on this device' },
      ).getAttribute('aria-checked') === 'true',
    })
    const id = randomUUID()
    const deviceId = await page.evaluate(() => JSON.parse(localStorage.getItem(Object.keys(localStorage).find(key => key.startsWith('othrys:notifications:'))!)!).id as string)
    testNotification({
      titanId: titan.id,
      id,
      deviceId,
    })
    await page.evaluate(
      ({ id }) => (Reflect.get(
        window,
        'notificationTest',
      ) as { failRead({ id }: { id: string }): void }).failRead({ id }),
      { id },
    )
    readNotification({
      titanId: titan.id,
      id,
    })
    await until({
      what: 'read clearing failure recorded',
      check: async () => {
        await flushLogs()

        return lines().some(line => line.operation === 'page.notification-read' && line.titanId === titan.id)
      },
    })
    const failures = lines().filter(line => line.titanId === titan.id && [
      'page.notification-restore',
      'page.notification-read',
    ].includes(line.operation))
    expect(failures.map(line => line.name)).toContain('AbortError')
    expect(JSON.stringify(failures)).not.toContain('Private subscription error')
  },
)

test(
  'Off survives an unconfirmed server removal and cleanup retries without enrolling again',
  async () => {
    const titan = await othrys.titan()
    const enrollment: {
      id?: string
      release?(): void
    } = {}
    const removal: { release?(): void } = {}
    const pictures = join(
      othrysHome(),
      'screenshots',
    )
    mkdirSync(
      pictures,
      { recursive: true },
    )
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      recordVideo: { dir: pictures },
      beforeLoad: ({ page }) => browserNotifications({
        page,
        port: othrys.port(),
        loseRemove: true,
        holdEnroll: enrollment,
        holdRemove: removal,
        delayDeviceChanges: true,
      }),
    })
    await page.goto(`https://othrys.example/titan/${titan.id}/settings/access/`)
    const toggle = page.getByRole(
      'switch',
      { name: 'Notifications on this device' },
    )
    await toggle.click()
    await until({
      what: 'enrollment held before confirmation',
      check: () => Boolean(enrollment.release),
    })
    const id = enrollment.id!
    await page.evaluate(
      ({ id }) => {
        const browser = Reflect.get(
          window,
          'notificationTest',
        ) as {
          holdDeviceChanges(): void
          watchDevice({
            id,
            present,
          }: {
            id: string
            present: boolean
          }): void
        }
        browser.holdDeviceChanges()
        browser.watchDevice({
          id,
          present: true,
        })
      },
      { id },
    )
    enrollment.release!()
    await until({
      what: 'device enabled',
      check: async () => await page.getByRole(
        'button',
        { name: 'Send a test notice' },
      ).isEnabled(),
    })
    await until({
      what: 'the page refreshed after confirmed enrollment',
      check: () => page.evaluate(() => (Reflect.get(
        window,
        'notificationTest',
      ) as { deviceStatusRead(): boolean }).deviceStatusRead()),
    })
    await until({
      what: 'enrollment completion ready',
      check: () => page.evaluate(() => (Reflect.get(
        window,
        'notificationTest',
      ) as { deviceChangePending(): boolean }).deviceChangePending()),
    })
    await toggle.click()
    await page.getByRole('alert').filter({ hasText: 'could not be confirmed' })
      .waitFor()
    expect(await toggle.getAttribute('aria-checked')).toBe('false')
    expect(notificationPage()?.devices).toContain(id)
    expect(await page.evaluate(() => (Reflect.get(
      window,
      'notificationTest',
    ) as { subscribed(): Promise<boolean> }).subscribed())).toBe(false)
    await page.evaluate(() => (Reflect.get(
      window,
      'notificationTest',
    ) as { releaseDeviceChanges(): void }).releaseDeviceChanges())
    await nextFrames({
      page,
      count: 2,
    })
    expect(notificationPage()?.devices).toContain(id)
    expect(await page.getByRole('alert').isVisible()).toBe(true)
    await page.evaluate(() => dispatchEvent(new Event('focus')))
    await until({
      what: 'cleanup retry held before server confirmation',
      check: () => Boolean(removal.release),
    })
    await page.evaluate(() => {
      (Reflect.get(
        window,
        'notificationTest',
      ) as { watchStatusRead(): void }).watchStatusRead()
      dispatchEvent(new StorageEvent('storage'))
    })
    await until({
      what: 'settings refreshed while removal is unconfirmed',
      check: () => page.evaluate(() => (Reflect.get(
        window,
        'notificationTest',
      ) as { statusRead(): boolean }).statusRead()),
    })
    await nextFrames({
      page,
      count: 2,
    })
    expect(notificationPage()?.devices).toContain(id)
    expect(await page.getByRole('alert').isVisible()).toBe(true)
    await page.evaluate(
      ({ id }) => {
        const browser = Reflect.get(
          window,
          'notificationTest',
        ) as {
          holdDeviceChanges(): void
          watchDevice({
            id,
            present,
          }: {
            id: string
            present: boolean
          }): void
        }
        browser.holdDeviceChanges()
        browser.watchDevice({
          id,
          present: false,
        })
      },
      { id },
    )
    removal.release!()
    await until({
      what: 'unconfirmed removal cleaned on return',
      check: () => !notificationPage()?.devices.includes(id),
    })
    await until({
      what: 'the page refreshed after receiving the confirmed removal',
      check: () => page.evaluate(() => (Reflect.get(
        window,
        'notificationTest',
      ) as { deviceStatusRead(): boolean }).deviceStatusRead()),
    })
    await until({
      what: 'cleanup completion ready after the page refresh',
      check: () => page.evaluate(() => (Reflect.get(
        window,
        'notificationTest',
      ) as { deviceChangePending(): boolean }).deviceChangePending()),
    })
    await page.evaluate(() => (Reflect.get(
      window,
      'notificationTest',
    ) as { releaseDeviceChanges(): void }).releaseDeviceChanges())
    expect(await toggle.getAttribute('aria-checked')).toBe('false')

    for (const theme of [
      'light',
      'dark',
    ]) {
      editSettings({
        change: ({ document }) => {
          document.global.theme = theme
        },
      })
      await until({
        what: `the removal result in ${theme} theme`,
        check: async () => await page.locator('html').getAttribute('data-theme') === theme,
      })

      for (const width of [
        390,
        1440,
      ]) {
        await page.setViewportSize({
          width,
          height: 900,
        })
        await nextFrames({
          page,
          count: 2,
        })
        await page.screenshot({
          path: join(
            pictures,
            `notifications-removal-confirmed-${width}-${theme}.png`,
          ),
        })
      }
    }

    await page.getByRole('alert').waitFor({ state: 'hidden' })
    expect(await page.evaluate(() => (Reflect.get(
      window,
      'notificationTest',
    ) as { subscribed(): boolean }).subscribed())).toBe(false)
    await page.getByRole(
      'button',
      {
        name: 'Close Settings',
        exact: true,
      },
    ).click()
    await page.locator(`[data-titan-workspace="${titan.id}"][data-active=true]`).waitFor({ state: 'visible' })
    expect(await page.getByRole('alert').count()).toBe(0)
    await page.goto(`https://othrys.example/titan/${titan.id}/settings/access/`)
    expect(await toggle.getAttribute('aria-checked')).toBe('false')
  },
)

test(
  'a cold notification link follows a task moved to another Titan and consumes its entry',
  async () => {
    const titan = await othrys.titan()
    const other = await othrys.titan()
    const created = await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Example moved task',
        '--key',
        'browser-notice-move',
      ],
    })
    const task = created.card.id as string
    const id = randomUUID()
    await notify({
      titanId: titan.id,
      id,
      title: 'Example',
      body: 'Made-up text',
      source: 'reminder',
      target: {
        kind: 'task',
        id: task,
      },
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
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    await page.goto(`http://127.0.0.1:${othrys.port()}/titan/${titan.id}/?notification=${id}`)
    await page.waitForURL(`**/titan/${other.id}/`)
    await page.locator(`[data-floating-card="${task}"]`).waitFor({ state: 'visible' })
    expect(new URL(page.url()).searchParams.has('notification')).toBe(false)
    const opened = notificationInbox({ titanId: titan.id }).find(notice => notice.id === id)
    expect(opened?.readAt).toBeTruthy()
  },
)

test(
  'an unknown notification entry shows its message once and is consumed before reload',
  async () => {
    const titan = await othrys.titan()
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    await page.goto(`http://127.0.0.1:${othrys.port()}/titan/${titan.id}/?notification=${randomUUID()}`)
    await page.waitForURL(`**/titan/${titan.id}/`)
    await page.getByText(
      'This notification is no longer available',
      { exact: true },
    ).waitFor({ state: 'visible' })
    await page.reload()
    await page.locator('[data-titan-workspace][data-active=true]').getByRole(
      'textbox',
      {
        name: 'Reply to Titan',
        exact: true,
      },
    )
      .waitFor({ state: 'visible' })
    expect(await page.getByText(
      'This notification is no longer available',
      { exact: true },
    ).count()).toBe(0)
  },
)

test(
  'an uncertain opening retains its entry and a reload retries the saved target',
  async () => {
    const titan = await othrys.titan()
    const id = randomUUID()
    const schedule = await noticeSchedule({
      titan,
      title: 'Retried notice target',
    })
    await notify({
      titanId: titan.id,
      id,
      title: 'Example reminder',
      body: 'Made-up text',
      source: 'reminder',
      target: {
        kind: 'schedule',
        id: schedule,
      },
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      beforeLoad: ({ page }) => browserNotifications({
        page,
        port: othrys.port(),
        uncertainOpen: true,
      }),
    })
    await page.goto(`https://othrys.example/titan/${titan.id}/?notification=${id}`)
    await page.getByText(
      'Opening this notice could not be confirmed.',
      { exact: true },
    ).waitFor({ state: 'visible' })
    expect(new URL(page.url()).searchParams.get('notification')).toBe(id)
    await page.reload()
    await shownSchedule({
      page,
      title: 'Retried notice target',
    })
    await page.waitForURL(`**/titan/${titan.id}/`)
    expect(new URL(page.url()).searchParams.has('notification')).toBe(false)
    const opened = notificationInbox({ titanId: titan.id }).find(notice => notice.id === id)
    expect(opened?.readAt).toBeTruthy()
  },
)

test(
  'a disconnected window accepts a notice and resolves its target after reconnecting',
  async () => {
    const titan = await othrys.titan()
    const other = await othrys.titan()
    const id = randomUUID()
    const schedule = await noticeSchedule({
      titan: other,
      title: 'Reconnected notice target',
    })
    await notify({
      titanId: other.id,
      id,
      title: 'Example reminder',
      body: 'Made-up text',
      source: 'reminder',
      target: {
        kind: 'schedule',
        id: schedule,
      },
    })
    let online = true
    let disconnect = () => {}
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      beforeLoad: async ({ page }) => {
        await page.routeWebSocket(
          /\/ws(?:\?|$)/,
          route => {
            if (!online) {
              void route.close()

              return
            }

            route.connectToServer()

            disconnect = () => {
              void route.close()
            }
          },
        )
      },
    })
    const worker = await registerNotificationWorker({ page })
    online = false
    disconnect()
    await page.locator(`[data-titan-workspace="${titan.id}"][data-connected=false]`).waitFor()
    const url = `http://127.0.0.1:${othrys.port()}/titan/${other.id}/?notification=${id}`
    await dispatchNotificationPush({
      worker,
      text: JSON.stringify({
        notification: {
          title: 'Example reminder',
          body: 'Made-up text',
          navigate: url,
          data: { id },
        },
      }),
      now: Date.parse('2026-12-28T09:00:00Z'),
    })
    expect(await clickWorkerNotification({
      worker,
      tag: id,
    })).toMatchObject({ opened: [] })
    await page.waitForURL(url)
    expect(new URL(page.url()).searchParams.get('notification')).toBe(id)
    online = true
    await shownSchedule({
      page,
      title: 'Reconnected notice target',
    })
    await page.waitForURL(`**/titan/${other.id}/`)
    expect(new URL(page.url()).searchParams.has('notification')).toBe(false)
    const opened = notificationInbox({ titanId: other.id }).find(notice => notice.id === id)
    expect(opened?.readAt).toBeTruthy()
  },
)

test(
  'a read notice is cleared without losing one that is still being shown',
  async () => {
    const titan = await othrys.titan()
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    const worker = await registerNotificationWorker({ page })
    const read = randomUUID()
    const arriving = randomUUID()

    const push = ({ id }: { id: string }) => dispatchNotificationPush({
      worker,
      text: JSON.stringify({
        notification: {
          title: 'Example reminder',
          body: 'Made-up text',
          navigate: page.url(),
          data: { id },
        },
      }),
      now: Date.parse('2026-12-28T09:00:00Z'),
    })

    await push({ id: read })
    const display = await holdWorkerDisplay({ worker })
    const pushed = push({ id: arriving })
    await until({
      what: 'the second notice to be on its way to the screen',
      check: async () => (await display.progress()).started,
    })
    // KEEP: The answer comes once the read marker is saved, when notices would be listed.
    await page.evaluate(
      async ({
        path,
        readMessage,
        checkMessage,
        id,
      }) => {
        const registration = await navigator.serviceWorker.getRegistration(path)
        const channel = new MessageChannel()
        const answered = new Promise(resolve => {
          channel.port1.onmessage = resolve
        })
        registration!.active!.postMessage({
          type: readMessage,
          ids: [id],
        })
        registration!.active!.postMessage(
          {
            type: checkMessage,
            id,
          },
          [channel.port2],
        )
        await answered
      },
      {
        path: NOTIFICATION_WORKER_PATH,
        readMessage: NOTIFICATION_READ_MESSAGE,
        checkMessage: NOTIFICATION_CHECK_MESSAGE,
        id: read,
      },
    )
    await display.release()
    await pushed
    expect((await display.progress()).listedWhileHeld).toBe(0)
    await until({
      what: 'the read notice to be cleared',
      check: async () => (await workerNotifications({ worker })).every(({ tag }) => tag !== read),
    })
    expect((await workerNotifications({ worker })).map(({ tag }) => tag)).toEqual([arriving])
  },
)

test(
  'notification clicks share one deadline and survive silent windows or read failures',
  async () => {
    const titan = await othrys.titan()
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    const worker = await registerNotificationWorker({ page })
    const second = await page.context().newPage()
    await second.goto(page.url())
    const count = await worker.evaluate(async () => {
      const scope = self as unknown as ServiceWorkerGlobalScope

      return (await scope.clients.matchAll({
        type: 'window',
        includeUncontrolled: true,
      })).length
    })
    expect(count).toBe(2)

    for (const scenario of [
      'silent',
      'held',
      'read-failure',
    ]) {
      const holdFocus = scenario === 'held'
      const id = randomUUID()
      const url = page.url()
      await dispatchNotificationPush({
        worker,
        text: JSON.stringify({
          notification: {
            title: 'Example reminder',
            body: 'Made-up text',
            navigate: url,
            data: { id },
          },
        }),
        now: Date.parse('2026-12-28T09:00:00Z'),
      })
      const clock = await workerTimers({ worker })
      let finished = false
      const opening = clickWorkerNotification({
        worker,
        tag: id,
        silent: !holdFocus,
        holdFocus,
        failReadClearing: scenario === 'read-failure',
      })

      const done = () => {
        finished = true
      }

      void opening.then(
        done,
        done,
      )

      try {
        await until({
          what: 'notification deadline armed after marker writes',
          check: async () => {
            if (finished) {
              throw new Error(`The click ended before its deadline: ${JSON.stringify(await opening)}`)
            }

            const pending = await clock.pending()
            const focused = await worker.evaluate(() => (Reflect.get(
              self,
              'notificationClickProbe',
            ) as { focusStarted: number } | undefined)?.focusStarted ?? 0)

            return focused > 0 && pending.length === 1 && pending[0] === 5000
          },
        })
        await clock.advance({ ms: 5000 })
        await until({
          what: 'fallback after one shared deadline',
          check: () => finished,
        })
        const result = await opening
        expect(result.opened).toEqual([url])

        if (holdFocus) {
          expect(result.posted).toBe(0)
        }

        await until({
          what: 'every timer of the worker to be cleared',
          check: async () => (await clock.pending()).length === 0,
        })
      } finally {
        await clock.restore()
      }
    }
  },
)

test(
  'a notification still opens Othrys when the browser cannot list existing windows',
  async () => {
    const titan = await othrys.titan()
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    const worker = await registerNotificationWorker({ page })
    const id = randomUUID()
    const url = page.url()
    await dispatchNotificationPush({
      worker,
      text: JSON.stringify({
        notification: {
          title: 'Example reminder',
          body: 'Made-up text',
          navigate: url,
          data: { id },
        },
      }),
      now: Date.parse('2026-12-28T09:00:00Z'),
    })
    const result = await clickWorkerNotification({
      worker,
      tag: id,
      failWindowList: true,
    })
    expect(result.opened).toEqual([url])
    expect(result.posted).toBe(0)
  },
)
