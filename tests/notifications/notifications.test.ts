// Runs for: apps/server/notifications, apps/server/cli, apps/server/app, apps/server/connection, apps/server/workers, apps/server/hypnos, apps/server/titan, apps/web/src/notifications/browser.android.ts
import { createECDH, createHash, randomUUID } from 'node:crypto'
import { readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import { TITAN_CARD } from '#titan/identity.ts'
import { notificationTiming } from '#notifications/display.ts'
import { clearReadNotifications as clearAndroidNotifications, restoreNotifications as restoreAndroidNotifications } from '#web-notifications/browser.android.ts'
import { receiveNotifications } from '#web-notifications/resource.ts'
import { deliverNotifications, notificationDeadline } from '#notifications/delivery.ts'
import { MAX_ATTEMPTS, NOTICE_TTL_MS } from '#notifications/model.ts'
import { loadTitan } from '#store/store.ts'
import { othrysHome } from '#store/storage.ts'
import { notify, notificationTestStatus, testNotification, notificationKey, saveNotificationDevice, removeNotificationDevice, notificationInbox, readNotification } from '#notifications/notifications.service.ts'
import { openHomePage } from '../setup/home-page.ts'
import { openPage } from '../setup/page-socket.ts'
import { editSettings } from '../setup/settings-file.ts'
import { useFakeClock } from '../setup/clock.ts'
import { startOthrys, until, othrys as rawOthrys, type Othrys } from '../setup/othrys.ts'

const NATIVE_REQUEST_LIMIT = 65536

function nativeAndroidHost({ enabled }: { enabled: boolean }) {
  const {
    port1: page,
    port2: native,
  } = new MessageChannel()
  const requests: {
    id: string
    action: string
    ids?: string[]
  }[] = []
  const lengths: number[] = []
  const state = {
    id: randomUUID(),
    enabled,
    permission: true,
    permissionAsked: true,
    available: true,
    key: '',
    failure: '',
  }

  native.onmessage = event => {
    const text = event.data as string
    const request = JSON.parse(text)
    lengths.push(text.length)
    requests.push(request)
    native.postMessage(JSON.stringify({
      id: request.id,
      result: state,
    }))
  }

  vi.stubGlobal(
    'window',
    { othrysNotifications: page },
  )
  vi.stubGlobal(
    'document',
    { querySelector: () => ({ content: 'made-up-installation' }) },
  )
  vi.stubGlobal(
    'isSecureContext',
    true,
  )
  vi.stubGlobal(
    'location',
    { protocol: 'https:' },
  )
  onTestFinished(() => {
    vi.unstubAllGlobals()
    page.close()
    native.close()
  })

  return {
    state,
    requests,
    lengths,
  }
}

test(
  'native read reconciliation batches a retained history within the host message limit',
  async () => {
    const ids = Array.from(
      { length: 2000 },
      () => randomUUID(),
    )
    const native = nativeAndroidHost({ enabled: false })
    await clearAndroidNotifications({ ids })
    expect(native.requests.flatMap(request => request.ids ?? [])).toEqual(ids)
    expect(native.requests.length).toBeGreaterThan(1)
    expect(Math.max(...native.lengths)).toBeLessThanOrEqual(NATIVE_REQUEST_LIMIT)
  },
)

test(
  'an Android device that is Off removes its server record only while the server lists it',
  async () => {
    const native = nativeAndroidHost({ enabled: false })
    const command = vi.fn(async () => ({}))
    receiveNotifications({
      notifications: {
        devices: [],
        read: [],
      },
    })
    await restoreAndroidNotifications({ command })
    expect(command).not.toHaveBeenCalled()
    receiveNotifications({
      notifications: {
        devices: [native.state.id],
        read: [],
      },
    })
    await restoreAndroidNotifications({ command })
    expect(command).toHaveBeenCalledTimes(1)
    expect(command).toHaveBeenCalledWith({
      name: 'notifications',
      args: [
        'remove',
        native.state.id,
      ],
    })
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
const sent = () => (push.send.mock.calls as unknown as [unknown, string, unknown][]).map(([
  device,
  payload,
]) => ({
  device,
  notice: JSON.parse(payload) as {
    notification: {
      data: { id: string }
      title: string
      body: string
      navigate: string
    }
  },
}))
const NOW = '2026-12-28T10:00:00.000Z'
let othrys: Othrys
let clock: ReturnType<typeof useFakeClock>
const record = ({
  titanId,
  id,
}: {
  titanId: string
  id: string
}) =>
  notificationInbox({ titanId }).find(item => item.id === id)
const accepted = ({
  titanId,
  id,
  device,
}: {
  titanId: string
  id: string
  device: string
}) =>
  record({
    titanId,
    id,
  })?.deliveries[device]?.status === 'accepted'
beforeEach(() => {
  clock = useFakeClock({
    now: NOW,
    dateOnly: true,
  })
})
beforeAll(async () => {
  const runtime = {
    build: 'synthetic',
    hypnosKeepAwake: { platform: 'linux' as const },
  }
  othrys = await startOthrys(runtime)
})

const enroll = ({ titanId }: { titanId: string }) => {
  const id = randomUUID()
  const receiver = createECDH('prime256v1')
  receiver.generateKeys()
  const device = {
    titanId,
    id,
    origin: 'https://othrys.example',
    subscription: {
      endpoint: `https://fcm.googleapis.com/wp/${id}`,
      keys: {
        p256dh: receiver.getPublicKey().toString('base64url'),
        auth: 'nYnLFqhbGgGvQAYJ3iAKxQ',
      },
    },
  }
  saveNotificationDevice(device)
  onTestFinished(() => removeNotificationDevice({
    titanId,
    id,
  }))

  return device
}

const notice = ({ titanId }: { titanId: string }) => ({
  titanId,
  id: randomUUID(),
  title: 'Example reminder',
  body: 'Made-up reminder text',
  source: 'reminder' as const,
  target: {
    kind: 'schedule' as const,
    id: randomUUID(),
  },
  dueAt: NOW,
})

test(
  'an explicit CLI notification is saved once and a changed retry is refused',
  async () => {
    const titan = await othrys.titan()
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'notification',
        '--title',
        'Example task',
      ],
    })
    const task = await titan.task({ key: 'notification' })
    const id = randomUUID()
    const args = [
      'notify',
      '--id',
      id,
      '--title',
      'Example',
      '--body',
      'Made-up text',
      '--task',
      task.id,
    ]
    expect(await titan.owner({ args })).toMatchObject({
      id,
      status: 'queued',
    })
    expect(await titan.owner({ args })).toMatchObject({
      id,
      status: 'queued',
    })
    const inbox = notificationInbox({ titanId: titan.id })
    expect(inbox.filter(item => item.id === id)).toHaveLength(1)
    expect(inbox.find(item => item.id === id)).toMatchObject({
      source: 'agent',
      target: {
        kind: 'task',
        id: task.id,
      },
    })
    expect(await titan.ownerRefused({
      args: [
        ...args,
        '--source',
        'reminder',
      ],
    })).toMatchObject({ code: 'VALIDATION_ERROR' })
    expect(await titan.ownerRefused({
      args: args.filter((
        _,
        index,
      ) => index !== 1 && index !== 2),
    })).toMatchObject({ code: 'VALIDATION_ERROR' })
    await expect(notify({
      ...notice({ titanId: titan.id }),
      id,
    })).rejects.toThrow(/different/)
  },
)

test(
  'a notification needs exactly one target and a task of its own Titan',
  async () => {
    const titan = await othrys.titan()
    const base = [
      'notify',
      '--id',
      randomUUID(),
      '--title',
      'Example',
      '--body',
      'Made-up text',
    ]
    expect(await titan.ownerRefused({
      args: [
        ...base,
        '--task',
        'a-task',
        '--schedule',
        randomUUID(),
      ],
    })).toMatchObject({ code: 'VALIDATION_ERROR' })
    expect(await titan.ownerRefused({ args: base })).toMatchObject({ code: 'VALIDATION_ERROR' })
    expect(await titan.ownerRefused({
      args: [
        ...base,
        '--task',
        randomUUID(),
      ],
    })).toMatchObject({ code: 'VALIDATION_ERROR' })
    const schedule = randomUUID()
    expect(await titan.owner({
      args: [
        ...base,
        '--schedule',
        schedule,
      ],
    })).toMatchObject({ status: 'queued' })
  },
)

test(
  'the server sends a complete encrypted-push description without depending on a phone connection to Othrys',
  async () => {
    const titan = await othrys.titan()
    const device = enroll({ titanId: titan.id })
    const request = notice({ titanId: titan.id })
    await notify(request)
    await until({
      what: 'push accepted',
      check: () => accepted({
        titanId: titan.id,
        id: request.id,
        device: device.id,
      }),
    })
    const call = sent().find(item => item.notice.notification.data.id === request.id)
    expect(call?.notice.notification).toMatchObject({
      title: request.title,
      body: request.body,
      data: {
        id: request.id,
        target: request.target,
        dueAt: request.dueAt,
      },
    })
    expect(call?.notice).not.toHaveProperty('web_push')
    const address = `https://othrys.example/titan/${titan.id}/?notification=${request.id}`
    expect(call?.notice.notification.navigate).toBe(address)
    expect(call?.device).toEqual(device.subscription)
    const other = await othrys.titan()
    const another = notice({ titanId: other.id })
    await notify(another)
    await until({
      what: 'one enrolled device receives another Titan',
      check: () => accepted({
        titanId: other.id,
        id: another.id,
        device: device.id,
      }),
    })
    expect(record({
      titanId: other.id,
      id: request.id,
    })).toBeUndefined()
    expect(() => readNotification({
      titanId: other.id,
      id: request.id,
    })).toThrow()
    readNotification({
      titanId: titan.id,
      id: request.id,
    })
    expect(record({
      titanId: titan.id,
      id: request.id,
    })?.readAt).toBeTruthy()
  },
)

test(
  'a notice held back before a night stopped holding any goes out, and the version before can still read the file',
  async () => {
    const titan = await othrys.titan()
    const device = enroll({ titanId: titan.id })
    const path = join(
      othrysHome(),
      'notifications',
      'state.json',
    )
    const id = randomUUID()
    const later = '2099-01-01T00:00:00.000Z'
    const saved = JSON.parse(readFileSync(
      path,
      'utf8',
    ))
    writeFileSync(
      path,
      JSON.stringify({
        ...saved,
        holds: { 'night-group': later },
        notices: {
          ...saved.notices,
          [id]: {
            ...notice({ titanId: titan.id }),
            id,
            source: 'agent',
            polis: 'night-group',
            createdAt: NOW,
            expiresAt: later,
            heldUntil: later,
            deliveries: {
              [device.id]: {
                status: 'queued',
                attempts: 0,
                networkFailures: 0,
                nextAt: NOW,
              },
            },
          },
        },
      }),
    )
    const next = notice({ titanId: titan.id })
    await notify(next)
    await until({
      what: 'both notices to go out',
      check: () => [
        id,
        next.id,
      ].every(id => accepted({
        titanId: titan.id,
        id,
        device: device.id,
      })),
    })
    const after = JSON.parse(readFileSync(
      path,
      'utf8',
    ))
    expect(after.holds).toEqual({})
    expect(after.notices[next.id].polis).toBe('')
  },
)

test(
  'keys, devices and accepted deliveries survive a server restart and never appear in public receipts',
  async () => {
    const titan = await othrys.titan()
    const device = enroll({ titanId: titan.id })
    const key = notificationKey()
    const request = notice({ titanId: titan.id })
    await notify(request)
    await until({
      what: 'saved accepted delivery',
      check: () => accepted({
        titanId: titan.id,
        id: request.id,
        device: device.id,
      }),
    })
    const before = sent().filter(item => item.notice.notification.data.id === request.id).length
    await othrys.restart()
    expect(notificationKey()).toBe(key)
    expect(await notify(request)).toMatchObject({
      id: request.id,
      status: 'queued',
    })
    const after = sent().filter(item => item.notice.notification.data.id === request.id)
    expect(after).toHaveLength(before)
    const publicText = JSON.stringify(notificationInbox({ titanId: titan.id }))
    expect(publicText).not.toContain(device.subscription.endpoint)
    expect(publicText).not.toContain(device.subscription.keys.auth)
    const file = join(
      othrysHome(),
      'notifications',
      'state.json',
    )
    expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(JSON.parse(readFileSync(
      file,
      'utf8',
    )).version).toBe(1)
  },
)

test(
  'device enrollment refuses arbitrary network destinations and removed devices cannot receive new notices',
  async () => {
    const titan = await othrys.titan()
    const device = enroll({ titanId: titan.id })
    expect(() => saveNotificationDevice({
      ...device,
      subscription: {
        ...device.subscription,
        endpoint: 'http://127.0.0.1/private',
      },
    })).toThrow()
    expect(() => saveNotificationDevice({
      ...device,
      subscription: {
        ...device.subscription,
        endpoint: 'https://push.example.net/private',
      },
    })).toThrow(/supported browser push service/)
    removeNotificationDevice({
      titanId: titan.id,
      id: device.id,
    })
    const request = notice({ titanId: titan.id })
    await notify(request)
    expect(record({
      titanId: titan.id,
      id: request.id,
    })?.deliveries[device.id]).toBeUndefined()
  },
)

test(
  'a network timeout retries after restart and read notices suppress further attempts',
  async () => {
    const titan = await othrys.titan()
    const device = enroll({ titanId: titan.id })
    const request = notice({ titanId: titan.id })
    push.send.mockRejectedValueOnce(new Error('Socket timeout'))
    await notify(request)
    await until({
      what: 'timeout result saved',
      check: () => record({
        titanId: titan.id,
        id: request.id,
      })?.deliveries[device.id]?.settledAt,
    })
    const failedAttempt = record({
      titanId: titan.id,
      id: request.id,
    })!.deliveries[device.id]!
    expect(failedAttempt).toMatchObject({
      status: 'queued',
      attempts: 0,
    })
    await othrys.restart()
    clock.set({ at: failedAttempt.nextAt })
    await deliverNotifications({
      titanId: titan.id,
      closing: new AbortController().signal,
    })
    expect(record({
      titanId: titan.id,
      id: request.id,
    })?.deliveries[device.id]).toMatchObject({
      status: 'accepted',
      attempts: 0,
    })
    const unread = notice({ titanId: titan.id })
    const saving = notify(unread)
    readNotification({
      titanId: titan.id,
      id: unread.id,
    })
    await saving
    await deliverNotifications({
      titanId: titan.id,
      closing: new AbortController().signal,
    })
    expect(record({
      titanId: titan.id,
      id: unread.id,
    })?.deliveries[device.id]?.attempts).toBe(0)
  },
)

test.each([
  'ENETUNREACH',
  'EHOSTUNREACH',
  'ENETDOWN',
  'EADDRNOTAVAIL',
  'EPIPE',
  'ERR_SSL_SSLV3_ALERT_HANDSHAKE_FAILURE',
  undefined,
].map(code => ({ code })))(
  'transport failure $code retries without spending refusal attempts',
  async ({ code }) => {
    const titan = await othrys.titan()
    const device = enroll({ titanId: titan.id })
    const request = notice({ titanId: titan.id })
    push.send.mockRejectedValueOnce(Object.assign(
      new Error('Connection failed'),
      { code },
    ))
    await notify(request)
    await until({
      what: 'transport failure saved',
      check: () => record({
        titanId: titan.id,
        id: request.id,
      })?.deliveries[device.id]?.settledAt,
    })
    const delivery = record({
      titanId: titan.id,
      id: request.id,
    })!.deliveries[device.id]!
    expect(delivery).toMatchObject({
      status: 'queued',
      attempts: 0,
    })
    clock.set({ at: delivery.nextAt })
    await deliverNotifications({
      titanId: titan.id,
      closing: new AbortController().signal,
    })
    expect(record({
      titanId: titan.id,
      id: request.id,
    })?.deliveries[device.id]).toMatchObject({
      status: 'accepted',
      attempts: 0,
    })
  },
)

test(
  'two hours offline survive restart and deliver once to each device after reconnecting',
  async () => {
    const titan = await othrys.titan()
    const devices = [
      enroll({ titanId: titan.id }),
      enroll({ titanId: titan.id }),
    ]
    const request = notice({ titanId: titan.id })
    push.send.mockRejectedValue(Object.assign(
      new Error('Offline'),
      { code: 'ENETUNREACH' },
    ))
    onTestFinished(() => {
      push.send.mockResolvedValue({
        statusCode: 201,
        headers: {},
        body: '',
      })
    })
    await notify(request)
    await until({
      what: 'both offline devices saved',
      check: () => devices.every(device => record({
        titanId: titan.id,
        id: request.id,
      })?.deliveries[device.id]?.settledAt),
    })
    await othrys.restart()
    const reconnectedAt = Date.parse(NOW) + 2 * 60 * 60 * 1000
    let tries = 1
    let now = Date.parse(NOW)
    const pauses: number[] = []

    while (now < reconnectedAt && tries < 40) {
      const delivery = record({
        titanId: titan.id,
        id: request.id,
      })!.deliveries[devices[0]!.id]!
      expect(delivery).toMatchObject({
        status: 'queued',
        attempts: 0,
      })
      pauses.push(Date.parse(delivery.nextAt) - now)
      now = Date.parse(delivery.nextAt)
      clock.set({ at: delivery.nextAt })
      await deliverNotifications({
        titanId: titan.id,
        closing: new AbortController().signal,
      })
      tries += 1
    }

    expect(now).toBeGreaterThanOrEqual(reconnectedAt)
    expect(tries).toBeGreaterThan(MAX_ATTEMPTS)
    expect(pauses.slice(
      0,
      5,
    )).toEqual([
      60_000,
      120_000,
      180_000,
      240_000,
      300_000,
    ])
    expect(pauses.every(ms => ms > 0 && ms <= 300_000)).toBe(true)
    const delivery = record({
      titanId: titan.id,
      id: request.id,
    })!.deliveries[devices[0]!.id]!
    push.send.mockResolvedValue({
      statusCode: 201,
      headers: {},
      body: '',
    })
    const before = sent().filter(item => item.notice.notification.data.id === request.id).length
    clock.set({ at: delivery.nextAt })
    await deliverNotifications({
      titanId: titan.id,
      closing: new AbortController().signal,
    })

    for (const device of devices) {
      expect(record({
        titanId: titan.id,
        id: request.id,
      })?.deliveries[device.id]).toMatchObject({
        status: 'accepted',
        attempts: 0,
      })
    }

    clock.set({ at: new Date(Date.parse(delivery.nextAt) + 600_000).toISOString() })
    await deliverNotifications({
      titanId: titan.id,
      closing: new AbortController().signal,
    })
    const calls = sent().filter(item => item.notice.notification.data.id === request.id)
    expect(calls).toHaveLength(before + devices.length)
  },
)

test(
  'an offline notice expires without another network request',
  async () => {
    const titan = await othrys.titan()
    const device = enroll({ titanId: titan.id })
    const request = notice({ titanId: titan.id })
    push.send.mockRejectedValueOnce(Object.assign(
      new Error('Offline'),
      { code: 'ENETDOWN' },
    ))
    await notify(request)
    await until({
      what: 'offline notice saved before expiry',
      check: () => record({
        titanId: titan.id,
        id: request.id,
      })?.deliveries[device.id]?.settledAt,
    })
    expect(record({
      titanId: titan.id,
      id: request.id,
    })?.deliveries[device.id]).toMatchObject({ status: 'queued' })
    const before = sent().filter(item => item.notice.notification.data.id === request.id).length
    clock.set({ at: new Date(Date.parse(NOW) + NOTICE_TTL_MS).toISOString() })
    await deliverNotifications({
      titanId: titan.id,
      closing: new AbortController().signal,
    })
    expect(record({
      titanId: titan.id,
      id: request.id,
    })?.deliveries[device.id]).toMatchObject({
      status: 'expired',
      attempts: 0,
    })
    const calls = sent().filter(item => item.notice.notification.data.id === request.id)
    expect(calls).toHaveLength(before)
  },
)

test(
  'a broken subscription key ends visibly without a network request',
  async () => {
    const titan = await othrys.titan()
    const device = enroll({ titanId: titan.id })
    saveNotificationDevice({
      ...device,
      subscription: {
        ...device.subscription,
        keys: {
          ...device.subscription.keys,
          p256dh: 'broken',
        },
      },
    })
    const request = notice({ titanId: titan.id })
    await notify(request)
    await until({
      what: 'invalid subscription result saved',
      check: () => record({
        titanId: titan.id,
        id: request.id,
      })?.deliveries[device.id]?.settledAt,
    })
    expect(record({
      titanId: titan.id,
      id: request.id,
    })?.deliveries[device.id]).toMatchObject({
      status: 'failed',
      failure: 'invalid-request',
      attempts: 0,
    })
    expect(sent().some(item => item.notice.notification.data.id === request.id)).toBe(false)
  },
)

test(
  'a provider expiry removes its subscription and Retry-After cannot keep an expired notice active',
  async () => {
    const upstream = await vi.importActual<typeof import('web-push')>('web-push')
    const titan = await othrys.titan()
    const device = enroll({ titanId: titan.id })
    push.send.mockRejectedValueOnce(new upstream.WebPushError(
      'Gone',
      410,
      {},
      '',
      device.subscription.endpoint,
    ))
    const gone = notice({ titanId: titan.id })
    await notify(gone)
    await until({
      what: 'gone subscription removed',
      check: () => record({
        titanId: titan.id,
        id: gone.id,
      })?.deliveries[device.id]?.status === 'failed',
    })
    const later = notice({ titanId: titan.id })
    await notify(later)
    expect(record({
      titanId: titan.id,
      id: later.id,
    })?.deliveries[device.id]).toBeUndefined()
    const second = enroll({ titanId: titan.id })
    const request = notice({ titanId: titan.id })
    const retrySeconds = String(NOTICE_TTL_MS / 1000 + 3600)
    push.send.mockRejectedValueOnce(new upstream.WebPushError(
      'Busy',
      429,
      { 'retry-after': retrySeconds },
      '',
      second.subscription.endpoint,
    ))
    await notify(request)
    await until({
      what: 'retry-after saved',
      check: () => record({
        titanId: titan.id,
        id: request.id,
      })?.deliveries[second.id]?.settledAt,
    })
    const saved = record({
      titanId: titan.id,
      id: request.id,
    })!
    const retryAt = saved.deliveries[second.id]!.nextAt
    expect(Date.parse(retryAt)).toBeGreaterThan(Date.parse(saved.expiresAt))
    clock.set({ at: saved.expiresAt })
    await deliverNotifications({
      titanId: titan.id,
      closing: new AbortController().signal,
    })
    expect(record({
      titanId: titan.id,
      id: request.id,
    })?.deliveries[second.id]?.status).toBe('expired')
    expect(notificationDeadline({ titanId: titan.id })).toBeUndefined()
  },
)

test(
  'transient provider refusals stop after the bounded attempt count',
  async () => {
    const upstream = await vi.importActual<typeof import('web-push')>('web-push')
    const titan = await othrys.titan()
    const device = enroll({ titanId: titan.id })
    const request = notice({ titanId: titan.id })

    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
      push.send.mockRejectedValueOnce(new upstream.WebPushError(
        'Unavailable',
        503,
        {},
        '',
        device.subscription.endpoint,
      ))
    }

    await notify(request)
    await until({
      what: 'first provider refusal saved',
      check: () => record({
        titanId: titan.id,
        id: request.id,
      })?.deliveries[device.id]?.settledAt,
    })

    for (let attempt = 1; attempt < MAX_ATTEMPTS; attempt += 1) {
      const saved = record({
        titanId: titan.id,
        id: request.id,
      })!.deliveries[device.id]!
      clock.set({ at: saved.nextAt })
      await deliverNotifications({
        titanId: titan.id,
        closing: new AbortController().signal,
      })
    }

    expect(record({
      titanId: titan.id,
      id: request.id,
    })?.deliveries[device.id]).toMatchObject({
      attempts: MAX_ATTEMPTS,
      status: 'failed',
      code: 503,
    })
  },
)

test(
  'corrupt notification storage leaves ordinary task reminders running',
  async () => {
    const titan = await othrys.titan()
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'ordinary-reminder',
        '--title',
        'Ordinary reminder',
      ],
    })
    await titan.owner({
      args: [
        'task',
        'remind',
        'ordinary-reminder',
        '2026-12-28T10:01:00Z',
      ],
    })
    notificationKey()
    const path = join(
      othrysHome(),
      'notifications',
      'state.json',
    )
    const before = readFileSync(
      path,
      'utf8',
    )
    onTestFinished(() => writeFileSync(
      path,
      before,
      { mode: 0o600 },
    ))
    writeFileSync(
      path,
      '{broken',
      { mode: 0o600 },
    )
    clock.set({ at: '2026-12-28T10:01:01Z' })
    await titan.owner({
      args: [
        'task',
        'rename',
        'ordinary-reminder',
        '--title',
        'Ordinary reminder',
      ],
    })
    await until({
      what: 'ordinary reminder fires despite broken push storage',
      check: () => loadTitan({ titanId: titan.id }).state.titanMessages?.some(message => message.text.includes('Reminder: ')),
    })
    expect(() => notificationInbox({ titanId: titan.id })).toThrow(/left untouched/)
  },
)

test(
  'an old send cannot write state after the server has restarted',
  async () => {
    const titan = await othrys.titan()
    const device = enroll({ titanId: titan.id })
    const completion = Promise.withResolvers<{
      statusCode: number
      headers: Record<string, string>
      body: string
    }>()
    push.send.mockImplementationOnce(() => completion.promise)
    onTestFinished(() => completion.resolve({
      statusCode: 201,
      headers: {},
      body: '',
    }))
    const request = notice({ titanId: titan.id })
    await notify(request)
    await until({
      what: 'send in flight',
      check: () => sent().some(item => item.notice.notification.data.id === request.id),
    })
    await othrys.restart()
    const path = join(
      othrysHome(),
      'notifications',
      'state.json',
    )
    const digest = () => createHash('sha256').update(readFileSync(path))
      .digest('hex')
    const before = digest()
    completion.resolve({
      statusCode: 201,
      headers: {},
      body: '',
    })
    await new Promise(resolve => setImmediate(resolve))
    expect(digest()).toBe(before)
    expect(record({
      titanId: titan.id,
      id: request.id,
    })?.deliveries[device.id]).toMatchObject({
      status: 'queued',
      attempts: 0,
    })
  },
)

test(
  'notification text is bounded by its encoded size before accepting a request',
  async () => {
    const titan = await othrys.titan()
    const request = {
      ...notice({ titanId: titan.id }),
      body: '界'.repeat(1000),
    }
    await expect(notify(request)).rejects.toThrow(/too large/)
    expect(record({
      titanId: titan.id,
      id: request.id,
    })).toBeUndefined()
  },
)

test(
  'workers can explicitly notify about their task without a scope warning',
  async () => {
    const titan = await othrys.titan()
    const { worker } = await titan.startTask({ key: 'worker-notice' })
    const task = await titan.task({ key: 'worker-notice' })
    const args = [
      'notify',
      '--id',
      randomUUID(),
      '--title',
      'Example',
      '--body',
      'Text mentioning --task without changing the destination',
    ]
    const first = await rawOthrys({
      args: [
        ...args,
        '--titan',
        titan.id,
        '--json',
      ],
      env: worker.env,
    })
    expect(
      first.status,
      first.stderr,
    ).toBe(0)
    const implicit = JSON.parse(first.stdout) as {
      id: string
      status: string
      notices?: unknown[]
    }
    expect(implicit).toMatchObject({ status: 'queued' })
    expect(implicit.notices ?? []).toEqual([])
    const second = await rawOthrys({
      args: [
        ...args,
        '--task',
        task.id,
        '--titan',
        titan.id,
        '--json',
      ],
      env: worker.env,
    })
    expect(
      second.status,
      second.stderr,
    ).toBe(0)
    const explicit = JSON.parse(second.stdout) as { notices?: unknown[] }
    expect(explicit.notices ?? []).toEqual([])
    expect(record({
      titanId: titan.id,
      id: implicit.id,
    })).toMatchObject({
      target: {
        kind: 'task',
        id: task.id,
      },
    })
  },
)

test.each([
  {
    name: 'one minute',
    now: '2026-12-28T09:01:00Z',
    expected: undefined,
  },
  {
    name: 'just before five minutes',
    now: '2026-12-28T09:04:59.999Z',
    expected: undefined,
  },
  {
    name: 'five minutes',
    now: '2026-12-28T09:05:00Z',
    expected: 'Late, due 09:00',
  },
  {
    name: 'the next day',
    now: '2026-12-29T09:00:00Z',
    expected: 'Late, due 28 Dec 2026 09:00',
  },
  {
    name: 'device clock slightly behind',
    now: '2026-12-28T08:59:00Z',
    expected: undefined,
  },
])(
  'display timing at $name',
  ({
    now,
    expected,
  }) => {
    expect(notificationTiming({
      dueAt: '2026-12-28T09:00:00Z',
      now: Date.parse(now),
      locale: 'en-GB',
      timeZone: 'UTC',
    })).toBe(expected)
  },
)

test(
  'the sender preserves an overdue reminder text and leaves its due time for the device to interpret',
  async () => {
    const titan = await othrys.titan()
    const device = enroll({ titanId: titan.id })
    const request = notice({ titanId: titan.id })
    clock.set({ at: '2026-12-28T10:10:00Z' })
    await notify(request)
    await until({
      what: 'overdue reminder accepted',
      check: () => accepted({
        titanId: titan.id,
        id: request.id,
        device: device.id,
      }),
    })
    const delivered = sent().find(item => item.notice.notification.data.id === request.id)
    expect(delivered?.notice.notification).toMatchObject({
      title: request.title,
      body: request.body,
      data: { dueAt: request.dueAt },
    })
  },
)

test(
  'the due date is included only when it was another day in the receiving device timezone',
  () => {
    expect(notificationTiming({
      dueAt: '2026-12-28T23:59:00Z',
      now: Date.parse('2026-12-29T00:05:00Z'),
      locale: 'en-GB',
      timeZone: 'America/Sao_Paulo',
    })).toBe('Late, due 20:59')
  },
)

test(
  'Edge subscriptions accept only notify.windows.com and its real subdomains',
  async () => {
    const titan = await othrys.titan()
    const device = enroll({ titanId: titan.id })

    for (const host of [
      'notify.windows.com',
      'wns2-db5p.notify.windows.com',
    ]) {
      expect(saveNotificationDevice({
        ...device,
        subscription: {
          ...device.subscription,
          endpoint: `https://${host}/w/?token=made-up`,
        },
      })).toEqual({ id: device.id })
    }

    for (const host of [
      'evilnotify.windows.com',
      'notify.windows.com.evil.example',
    ]) {
      expect(() => saveNotificationDevice({
        ...device,
        subscription: {
          ...device.subscription,
          endpoint: `https://${host}/w/`,
        },
      })).toThrow(/supported browser/)
    }
  },
)

test(
  'the authenticated page enrolls its own origin and queues a test only for this device',
  async () => {
    const titan = await othrys.titan()
    editSettings({
      change: ({ document }) => {
        document.global.allowedHosts = ['othrys.example']
      },
    })
    await until({
      what: 'notification page origin allowed',
      check: async () => (await fetch(
        `http://127.0.0.1:${othrys.port()}/`,
        { headers: { origin: 'https://othrys.example' } },
      )).ok,
    })
    const page = await openPage({
      port: othrys.port(),
      titanId: titan.id,
      origin: 'https://othrys.example',
    })
    onTestFinished(() => {
      page.close()
    })
    const device = enroll({ titanId: titan.id })
    const another = enroll({ titanId: titan.id })
    const input = {
      id: device.id,
      subscription: {
        ...device.subscription,
        expirationTime: null,
      },
    }
    expect(await page.send({
      name: 'notifications',
      args: [
        'enroll',
        JSON.stringify(input),
      ],
    })).toMatchObject({
      type: 'receipt',
      device: device.id,
    })
    const id = randomUUID()
    const args = [
      'test',
      id,
      device.id,
    ]
    expect(await page.send({
      name: 'notifications',
      args,
    })).toMatchObject({
      type: 'receipt',
      id: expect.any(String),
      notice: id,
    })
    await until({
      what: 'device test accepted',
      check: () => accepted({
        titanId: titan.id,
        id,
        device: device.id,
      }),
    })
    expect(record({
      titanId: titan.id,
      id,
    })?.deliveries[another.id]).toBeUndefined()
    const before = sent().filter(item => item.notice.notification.data.id === id).length
    await page.send({
      name: 'notifications',
      args,
    })
    expect(sent().filter(item => item.notice.notification.data.id === id)).toHaveLength(before)
    expect(await page.send({
      name: 'notifications',
      args: [
        'open',
        id,
      ],
    })).toMatchObject({
      type: 'receipt',
      target: {
        kind: 'task',
        id: TITAN_CARD,
      },
    })
    expect(await page.send({
      name: 'notifications',
      args: [
        'test',
        id,
        another.id,
      ],
    })).toMatchObject({
      type: 'error',
      code: 'VALIDATION_ERROR',
    })
    expect(await page.send({
      name: 'notifications',
      args: [
        'enroll',
        JSON.stringify({
          ...input,
          origin: 'https://other.example',
        }),
      ],
    })).toMatchObject({
      type: 'error',
      code: 'VALIDATION_ERROR',
    })
  },
)

test(
  'a moved notification task opens its current Titan and a missing task is read with a plain unavailable result',
  async () => {
    const titan = await othrys.titan()
    const other = await othrys.titan()
    const created = await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Example task',
        '--key',
        'notice-move',
      ],
    })
    const task = created.card.id as string
    const request = {
      ...notice({ titanId: titan.id }),
      target: {
        kind: 'task' as const,
        id: task,
      },
    }
    await notify(request)
    await titan.owner({
      args: [
        'task',
        'move',
        task,
        '--to-titan',
        other.id,
      ],
    })
    expect(readNotification({
      titanId: titan.id,
      id: request.id,
    })).toMatchObject({
      titanId: other.id,
      target: {
        kind: 'task',
        id: task,
      },
      missing: false,
    })
    const missing = {
      ...notice({ titanId: other.id }),
      target: {
        kind: 'task' as const,
        id: task,
      },
    }
    await notify(missing)
    const path = join(
      othrysHome(),
      'notifications',
      'state.json',
    )
    const state = JSON.parse(readFileSync(
      path,
      'utf8',
    ))
    state.notices[missing.id].target.id = 'no-longer-present'
    writeFileSync(
      path,
      JSON.stringify(state),
      { mode: 0o600 },
    )
    expect(readNotification({
      titanId: other.id,
      id: missing.id,
    })).toMatchObject({ missing: true })
    const read = notificationInbox({ titanId: other.id }).find(item => item.id === missing.id)
    expect(read?.readAt).toBeTruthy()
  },
)

test(
  'an expired push subscription is removed from an already open home projection',
  async () => {
    const upstream = await vi.importActual<typeof import('web-push')>('web-push')
    const titan = await othrys.titan()
    const device = enroll({ titanId: titan.id })
    const page = await openHomePage({
      port: othrys.port(),
      titanId: titan.id,
    })
    onTestFinished(() => {
      page.close()
    })
    expect(page.read().home.notifications?.devices).toContain(device.id)
    push.send.mockRejectedValueOnce(new upstream.WebPushError(
      'Gone',
      410,
      {},
      '',
      device.subscription.endpoint,
    ))
    await notify(notice({ titanId: titan.id }))
    await until({
      what: 'expired subscription leaves the live device list',
      check: () => !page.read().home.notifications?.devices.includes(device.id),
    })
  },
)

test.each([
  {
    host: 'fcm.googleapis.com',
    provider: 'Google',
  },
  {
    host: 'updates.push.services.mozilla.com',
    provider: 'Mozilla',
  },
  {
    host: 'web.push.apple.com',
    provider: 'Apple',
  },
  {
    host: 'wns2.notify.windows.com',
    provider: 'Microsoft',
  },
])(
  'test delivery status names $provider without exposing a subscription or claiming display',
  async ({
    host,
    provider,
  }) => {
    const titan = await othrys.titan()
    const device = enroll({ titanId: titan.id })
    saveNotificationDevice({
      ...device,
      subscription: {
        ...device.subscription,
        endpoint: `https://${host}/example`,
      },
    })
    const id = randomUUID()
    testNotification({
      titanId: titan.id,
      id,
      deviceId: device.id,
    })
    await deliverNotifications({
      titanId: titan.id,
      closing: new AbortController().signal,
    })
    await until({
      what: 'test notice accepted',
      check: () => accepted({
        titanId: titan.id,
        id,
        device: device.id,
      }),
    })
    expect(notificationTestStatus({
      id,
      deviceId: device.id,
      origin: device.origin,
    })).toEqual({
      status: 'accepted',
      provider,
    })
    expect(notificationTestStatus({
      id,
      deviceId: device.id,
      origin: 'https://other.example',
    })).toEqual({ status: 'unavailable' })
    expect(notificationTestStatus({
      id,
      deviceId: randomUUID(),
      origin: device.origin,
    })).toEqual({ status: 'unavailable' })
  },
)
