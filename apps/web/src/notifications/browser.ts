import { z } from 'zod'
import { NOTIFICATION_RECEIPT_TIMEOUT_MS, NOTIFICATION_CHECK_MESSAGE, NOTIFICATION_SHOWN_MESSAGE, NOTIFICATION_OPEN_MESSAGE, NOTIFICATION_READ_MESSAGE, NOTIFICATION_WORKER_PATH, notificationPagePath } from '#notifications/browser-contract.ts'
import type { Command } from '#web-connection/connection.ts'
import { androidNotifications, notificationPlatformHelp } from '#web-shared/platform.ts'
import { CommandFailure } from '#web-shared/pending-intents.ts'
import * as android from './browser.android.ts'

const ACTIVATION_TIMEOUT_MS = 10_000
const DEVICE_LOCK = 'othrys-device-notifications'
const DEVICE_CHANGED = 'othrys:notification-device'
const uuid = z.uuid()
interface DevicePreference {
  id: string
  enabled: boolean
  intent: string
}

const preferenceKey = () => `othrys:notifications:${document.querySelector<HTMLMetaElement>('meta[name=othrys-installation]')?.content ?? ''}`

function preference(): DevicePreference | undefined {
  const text = localStorage.getItem(preferenceKey())

  if (!text) {
    return undefined
  }

  let value: unknown

  try {
    value = JSON.parse(text)
  } catch (error) {
    if (error instanceof SyntaxError) {
      return undefined
    }

    throw error
  }

  if (!value || typeof value !== 'object' || !('enabled' in value) || typeof value.enabled !== 'boolean') {
    return undefined
  }

  const saved = value as Partial<DevicePreference>
  const normalized = {
    id: uuid.safeParse(saved.id).success ? saved.id! : crypto.randomUUID(),
    enabled: value.enabled,
    intent: uuid.safeParse(saved.intent).success ? saved.intent! : crypto.randomUUID(),
  }

  if (normalized.id !== saved.id || normalized.intent !== saved.intent) {
    savePreference({ value: normalized })
  }

  return normalized
}

const currentIntent = ({ saved }: { saved: DevicePreference }) => {
  const current = preference()

  const sameDevice = current?.intent === saved.intent && current.id === saved.id

  return sameDevice && current.enabled === saved.enabled
}

// KEEP: Never saves anything. Another tab's newer choice can still be on its way here, and a save would undo it.
function announceDevice({ saved }: { saved: DevicePreference }) {
  const channel = new BroadcastChannel(DEVICE_CHANGED)
  channel.postMessage(saved.intent)
  channel.close()
}

export function onNotificationDeviceChange({ changed }: { changed(): void }) {
  if (androidNotifications()) {
    return android.onNotificationDeviceChange({ changed })
  }

  const channel = new BroadcastChannel(DEVICE_CHANGED)

  channel.onmessage = ({ data }: MessageEvent<unknown>) => {
    const intent = preference()?.intent

    if (!intent || data !== intent) {
      return
    }

    changed()
  }

  return () => channel.close()
}

function desiredPreference({ enabled }: { enabled: boolean }): DevicePreference {
  const saved = {
    id: preference()?.id ?? crypto.randomUUID(),
    enabled,
    intent: crypto.randomUUID(),
  }
  savePreference({ value: saved })

  return saved
}

function savePreference({ value }: { value: DevicePreference }) {
  localStorage.setItem(
    preferenceKey(),
    JSON.stringify(value),
  )
}

export function notificationHelp(): string | undefined {
  if (androidNotifications()) {
    return android.notificationHelp()
  }

  const platform = notificationPlatformHelp()

  if (platform) {
    return platform
  }

  if (!isSecureContext || location.protocol !== 'https:') {
    return 'Open your HTTPS Othrys address to enable notifications.'
  }

  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window) || !('locks' in navigator)) {
    return 'This browser does not support device notifications.'
  }

  return undefined
}

export async function notificationStatus({ devices }: { devices: string[] }) {
  if (androidNotifications()) {
    return android.notificationStatus({ devices })
  }

  const help = notificationHelp()

  if (help) {
    return {
      checked: false,
      help,
    }
  }

  const saved = preference()
  const registration = await navigator.serviceWorker.getRegistration(NOTIFICATION_WORKER_PATH)
  const subscription = await registration?.pushManager.getSubscription()
  const checked = Boolean(saved?.enabled && subscription && devices.includes(saved.id) && Notification.permission === 'granted')

  return {
    checked,
    help: Notification.permission === 'denied' ? 'Notifications are blocked. Allow them in your browser or phone settings, then try again.' : undefined,
  }
}

const keyBytes = ({ key }: { key: string }) => {
  const text = atob(key.replace(
    /-/g,
    '+',
  ).replace(
    /_/g,
    '/',
  ))
  const bytes = new Uint8Array(text.length)

  for (let index = 0; index < text.length; index++) {
    bytes[index] = text.charCodeAt(index)
  }

  return bytes
}

async function activeRegistration(): Promise<ServiceWorkerRegistration> {
  const registration = await navigator.serviceWorker.register(
    NOTIFICATION_WORKER_PATH,
    {
      scope: '/',
      type: 'module',
      updateViaCache: 'none',
    },
  )

  if (registration.active?.state === 'activated') {
    return registration
  }

  const worker = registration.installing ?? registration.waiting ?? registration.active

  if (!worker) {
    throw new Error('Notification setup did not finish. Try again.')
  }

  await new Promise<void>((
    resolve,
    reject,
  ) => {
    const finish = () => {
      if (worker.state !== 'activated' && worker.state !== 'redundant') {
        return
      }

      clearTimeout(timer)
      worker.removeEventListener(
        'statechange',
        finish,
      )

      if (worker.state === 'activated') {
        resolve()
      } else {
        reject(new Error('Notification setup did not finish. Try again.'))
      }
    }

    const timer = setTimeout(
      () => {
        worker.removeEventListener(
          'statechange',
          finish,
        )
        reject(new Error('Notification setup did not finish. Try again.'))
      },
      ACTIVATION_TIMEOUT_MS,
    )
    worker.addEventListener(
      'statechange',
      finish,
    )
    finish()
  })

  return registration
}

async function enrollNotifications({
  command,
  saved,
  permission,
}: {
  command: Command
  saved: DevicePreference
  permission: Promise<NotificationPermission>
}) {
  const granted = await permission

  if (!currentIntent({ saved })) {
    return
  }

  if (granted !== 'granted') {
    savePreference({
      value: {
        ...saved,
        enabled: false,
      },
    })
    throw new Error('Notifications were not allowed. You can change this in your browser or phone settings.')
  }

  const answer = await command({
    name: 'notifications',
    args: ['key'],
  })

  if (!currentIntent({ saved })) {
    return
  }

  if (typeof answer.key !== 'string') {
    throw new Error('Othrys did not provide a notification key.')
  }

  const key = keyBytes({ key: answer.key })
  await navigator.locks.request(
    DEVICE_LOCK,
    async () => {
      if (!currentIntent({ saved })) {
        return
      }

      const registration = await activeRegistration()

      if (!currentIntent({ saved })) {
        return
      }

      let subscription = await registration.pushManager.getSubscription()
      const previous = subscription?.options.applicationServerKey
      const matches = previous && new Uint8Array(previous).length === key.length
      && new Uint8Array(previous).every((
        value,
        index,
      ) => value === key[index])
      const registered = Array.isArray(answer.devices) && answer.devices.includes(saved.id)

      if (subscription && (!matches || !registered)) {
        await subscription.unsubscribe()
        subscription = null
      }

      if (!currentIntent({ saved })) {
        return
      }

      if (!subscription) {
        subscription = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: key,
        })
      }

      if (!currentIntent({ saved })) {
        await subscription.unsubscribe()

        return
      }

      await command({
        name: 'notifications',
        args: [
          'enroll',
          JSON.stringify({
            id: saved.id,
            subscription: subscription.toJSON(),
          }),
        ],
      })
      announceDevice({ saved })
    },
  )
}

export async function enableNotifications({ command }: { command: Command }) {
  if (androidNotifications()) {
    return android.enableNotifications({ command })
  }

  const help = notificationHelp()

  if (help) {
    throw new Error(help)
  }

  const permission = Notification.permission === 'granted' ? Promise.resolve('granted' as const) : Notification.requestPermission()
  const saved = desiredPreference({ enabled: true })
  await enrollNotifications({
    command,
    saved,
    permission,
  })
}

async function removeEnrollment({
  command,
  saved,
}: {
  command: Command
  saved: DevicePreference
}) {
  await navigator.locks.request(
    DEVICE_LOCK,
    async () => {
      if (!currentIntent({ saved })) {
        return
      }

      const registration = await navigator.serviceWorker.getRegistration(NOTIFICATION_WORKER_PATH)
      const subscription = await registration?.pushManager.getSubscription()

      if (!currentIntent({ saved })) {
        return
      }

      await subscription?.unsubscribe()

      if (!currentIntent({ saved })) {
        return
      }

      await command({
        name: 'notifications',
        args: [
          'remove',
          saved.id,
        ],
      })
      announceDevice({ saved })
    },
  )
}

export async function disableNotifications({ command }: { command: Command }) {
  if (androidNotifications()) {
    return android.disableNotifications({ command })
  }

  const saved = desiredPreference({ enabled: false })
  await removeEnrollment({
    command,
    saved,
  })
}

export async function sendTestNotification({
  command,
  id,
}: {
  command: Command
  id: string
}) {
  let deviceId: string

  if (androidNotifications()) {
    deviceId = await android.testNotificationDevice()
  } else {
    const saved = preference()

    if (!saved?.enabled) {
      throw new Error('Enable notifications on this device first.')
    }

    deviceId = saved.id
  }

  const test = {
    id,
    deviceId,
    started: Date.now(),
    arrived: false,
  }
  localStorage.setItem(
    testKey(),
    JSON.stringify(test),
  )

  try {
    await command({
      name: 'notifications',
      args: [
        'test',
        id,
        deviceId,
      ],
    })
  } catch (error) {
    if (error instanceof CommandFailure && error.outcome === 'refused' && savedNotificationTest()?.id === id) {
      clearNotificationTest()
    }

    throw error
  }

  return test
}

export async function clearReadNotifications({ ids }: { ids: string[] }) {
  if (androidNotifications()) {
    return android.clearReadNotifications({ ids })
  }

  if (!('serviceWorker' in navigator)) {
    return
  }

  const registration = await navigator.serviceWorker.getRegistration(NOTIFICATION_WORKER_PATH)
  registration?.active?.postMessage({
    type: NOTIFICATION_READ_MESSAGE,
    ids,
  })
}

export function onNotificationOpen({
  open,
}: {
  open({ url }: { url: string }): void
}) {
  if (androidNotifications()) {
    return android.onNotificationOpen({ open })
  }

  if (!('serviceWorker' in navigator)) {
    return () => {}
  }

  const receive = (event: MessageEvent) => {
    const message = event.data as {
      type?: string
      url?: string
    }
    const source = event.source as ServiceWorker | null
    const port = event.ports[0]

    if (message?.type !== NOTIFICATION_OPEN_MESSAGE || !port || !source?.scriptURL) {
      return
    }

    const script = new URL(source.scriptURL)
    const target = new URL(
      message.url ?? '',
      location.href,
    )
    const fromNotificationWorker = script.origin === location.origin
      && script.pathname === NOTIFICATION_WORKER_PATH
    const accepted = fromNotificationWorker && target.origin === location.origin
      && notificationPagePath({ pathname: target.pathname })
    port.postMessage({ accepted })

    if (accepted) {
      open({ url: target.href })
    }
  }

  navigator.serviceWorker.addEventListener(
    'message',
    receive,
  )

  return () => navigator.serviceWorker.removeEventListener(
    'message',
    receive,
  )
}

export async function restoreNotifications({ command }: { command: Command }) {
  if (androidNotifications()) {
    return android.restoreNotifications({ command })
  }

  if (notificationHelp()) {
    return
  }

  const previous = preference()

  if (previous?.enabled === false) {
    await removeEnrollment({
      command,
      saved: previous,
    })

    return
  }

  if (Notification.permission !== 'granted') {
    return
  }

  const saved = previous ?? desiredPreference({ enabled: true })
  await enrollNotifications({
    command,
    saved,
    permission: Promise.resolve('granted'),
  })
}

const testKey = () => `${preferenceKey()}:test`
const testSchema = z.object({
  id: z.uuid(),
  deviceId: z.uuid(),
  started: z.number(),
  arrived: z.boolean(),
})
type NotificationTest = z.infer<typeof testSchema>

export function savedNotificationTest(): NotificationTest | undefined {
  try {
    return testSchema.parse(JSON.parse(localStorage.getItem(testKey()) ?? 'null'))
  } catch {
    return undefined
  }
}

export function rememberTestArrival({ id }: { id: string }): NotificationTest | undefined {
  const test = savedNotificationTest()

  if (!test || test.id !== id) {
    return undefined
  }

  const arrived = {
    ...test,
    arrived: true,
  }
  localStorage.setItem(
    testKey(),
    JSON.stringify(arrived),
  )

  return arrived
}

export function onTestNotificationShown({ shown }: { shown({ id }: { id: string }): void }) {
  if (androidNotifications()) {
    return () => {}
  }

  if (!('serviceWorker' in navigator)) {
    return () => {}
  }

  const receive = (event: MessageEvent) => {
    const source = event.source as ServiceWorker | null

    const isShownMessage = event.data?.type === NOTIFICATION_SHOWN_MESSAGE
    const valid = isShownMessage && uuid.safeParse(event.data.id).success

    if (!valid || !source?.scriptURL) {
      return
    }

    const script = new URL(source.scriptURL)

    if (script.origin === location.origin && script.pathname === NOTIFICATION_WORKER_PATH) {
      shown({ id: event.data.id })
    }
  }

  navigator.serviceWorker.addEventListener(
    'message',
    receive,
  )

  return () => navigator.serviceWorker.removeEventListener(
    'message',
    receive,
  )
}

export async function testNotificationShown({ id }: { id: string }): Promise<boolean | undefined> {
  if (androidNotifications()) {
    return android.testNotificationShown({ id })
  }

  if (!('serviceWorker' in navigator)) {
    return undefined
  }

  const registration = await navigator.serviceWorker.getRegistration(NOTIFICATION_WORKER_PATH)

  const active = registration?.active

  if (!active) {
    return undefined
  }

  return new Promise(resolve => {
    const channel = new MessageChannel()

    const finish = ({ shown }: { shown?: boolean }) => {
      clearTimeout(timer)
      channel.port1.close()
      channel.port2.close()
      resolve(shown)
    }

    const timer = setTimeout(
      () => finish({}),
      NOTIFICATION_RECEIPT_TIMEOUT_MS,
    )
    channel.port1.onmessage = event => finish({ shown: typeof event.data?.shown === 'boolean' ? event.data.shown : undefined })
    active.postMessage(
      {
        type: NOTIFICATION_CHECK_MESSAGE,
        id,
      },
      [channel.port2],
    )
  })
}

export function clearNotificationTest() {
  localStorage.removeItem(testKey())
}
