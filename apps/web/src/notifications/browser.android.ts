import { z } from 'zod'
import type { Command } from '#web-connection/connection.ts'
import { NOTIFICATION_RECEIPT_TIMEOUT_MS, notificationPagePath } from '#notifications/browser-contract.ts'
import { notificationSnapshot } from './resource.ts'

const REQUEST_TIMEOUT_MS = 120_000
const REGISTRATION_TIMEOUT_MS = 60_000
const REGISTRATION_POLL_MS = 1000
const READ_BATCH_SIZE = 256
const DEVICE_CHANGED = 'othrys:android-notification-device'
const snapshotSchema = z.object({
  id: z.uuid(),
  enabled: z.boolean(),
  permission: z.boolean(),
  permissionAsked: z.boolean(),
  available: z.boolean(),
  key: z.string(),
  failure: z.string(),
  shown: z.boolean().optional(),
  subscription: z.object({
    endpoint: z.string(),
    keys: z.object({
      p256dh: z.string(),
      auth: z.string(),
    }),
  }).optional(),
  pending: z.object({
    url: z.string(),
    token: z.uuid(),
  }).optional(),
})
type Snapshot = z.infer<typeof snapshotSchema>
type Host = Pick<MessagePort, 'postMessage' | 'onmessage'>
type SnapshotExecutor = ConstructorParameters<typeof Promise<Snapshot>>[0]
const pending = new Map<string, {
  resolve: Parameters<SnapshotExecutor>[0]
  reject: Parameters<SnapshotExecutor>[1]
  timer: ReturnType<typeof setTimeout>
}>()
const opens = new Set<({ url }: { url: string }) => void>()
let host: Host | undefined
let intent = 0
let operations = Promise.resolve()
let latestCommand: Command | undefined
let enrolledSubscription = ''
let acceptedOpen: string | undefined
let refreshing = false
let refreshAgain = false

function retryOnNextRestore() {}

function openPending({ state }: { state: Snapshot }) {
  const target = state.pending

  if (!target || opens.size === 0 || acceptedOpen === target.token) {
    return
  }

  const url = new URL(target.url)

  if (url.origin !== location.origin || !notificationPagePath({ pathname: url.pathname })) {
    return
  }

  acceptedOpen = target.token
  opens.forEach(open => open({ url: url.href }))
  acknowledgeOpen({ token: target.token })
}

async function acknowledgeOpen({ token }: { token: string }) {
  try {
    await request({
      action: 'opened',
      token,
    })
  } catch {
    acceptedOpen = undefined
  }
}

async function nativeChanged() {
  dispatchEvent(new Event(DEVICE_CHANGED))

  if (refreshing) {
    refreshAgain = true

    return
  }

  refreshing = true

  try {
    do {
      refreshAgain = false
      const state = await request({ action: 'status' })
      const changed = state.subscription
        && JSON.stringify(state.subscription) !== enrolledSubscription

      if (changed && state.enabled && state.permission && latestCommand) {
        await restoreNotifications({ command: latestCommand })
      }
    } while (refreshAgain)
  } finally {
    refreshing = false
    refreshAgain = false
  }
}

function bridge() {
  const current = (window as Window & { othrysNotifications?: Host }).othrysNotifications

  if (!current) {
    throw new Error('Notifications are not available in this app.')
  }

  if (host === current) {
    return current
  }

  host = current

  current.onmessage = event => {
    let message: unknown

    try {
      message = JSON.parse(event.data)
    } catch {
      return
    }

    if (!message || typeof message !== 'object') {
      return
    }

    const response = message as {
      type?: string
      id?: string
      result?: unknown
      error?: string
    }

    if (response.type === 'changed') {
      nativeChanged().catch(retryOnNextRestore)

      return
    }

    const requestId = response.id ?? ''
    const call = pending.get(requestId)

    if (!call) {
      return
    }

    pending.delete(requestId)
    clearTimeout(call.timer)
    const state = snapshotSchema.safeParse(response.result)

    if (response.error || !state.success) {
      call.reject(new Error(response.error ?? 'This app could not read its notification settings.'))

      return
    }

    call.resolve(state.data)
    openPending({ state: state.data })
  }

  return current
}

function request({
  action,
  timeout = REQUEST_TIMEOUT_MS,
  ...fields
}: {
  action: string
  timeout?: number
  key?: string
  ids?: string[]
  token?: string
  notice?: string
}): Promise<Snapshot> {
  const installation = document.querySelector<HTMLMetaElement>('meta[name=othrys-installation]')?.content

  if (!installation) {
    return Promise.reject(new Error('Othrys did not provide its installation identity.'))
  }

  return new Promise((
    resolve,
    reject,
  ) => {
    const id = crypto.randomUUID()
    const timer = setTimeout(
      () => {
        pending.delete(id)
        reject(new Error('This app did not finish notification setup. Try again.'))
      },
      timeout,
    )
    pending.set(
      id,
      {
        resolve,
        reject,
        timer,
      },
    )

    try {
      bridge().postMessage(JSON.stringify({
        id,
        installation,
        action,
        ...fields,
      }))
    } catch (error) {
      pending.delete(id)
      clearTimeout(timer)
      reject(error)
    }
  })
}

function ordered({ run }: { run(): Promise<void> }) {
  const result = operations.then(run)
  operations = result.catch(() => {})

  return result
}

export function notificationHelp() {
  if (!isSecureContext || location.protocol !== 'https:') {
    return 'Open your HTTPS Othrys address to enable notifications.'
  }

  return undefined
}

export async function notificationStatus({ devices }: { devices: string[] }) {
  const help = notificationHelp()

  if (help) {
    return {
      checked: false,
      help,
    }
  }

  const state = await request({ action: 'status' })
  let blocked: string | undefined

  if (!state.available) {
    blocked = 'Notifications in this app need Google Play Services.'
  } else if (!state.permission && state.permissionAsked) {
    blocked = 'Notifications are blocked. Allow them in Android settings, then try again.'
  }

  const checked = Boolean(state.enabled && state.permission && state.subscription
    && devices.includes(state.id))

  return {
    checked,
    help: blocked,
  }
}

export function onNotificationDeviceChange({ changed }: { changed(): void }) {
  addEventListener(
    DEVICE_CHANGED,
    changed,
  )

  return () => removeEventListener(
    DEVICE_CHANGED,
    changed,
  )
}

async function enroll({
  command,
  attempt,
}: {
  command: Command
  attempt: number
}) {
  let state = await request({ action: 'status' })

  if (!state.enabled || !state.permission || attempt !== intent) {
    return
  }

  const answer = await command({
    name: 'notifications',
    args: ['key'],
  })

  if (typeof answer.key !== 'string') {
    throw new Error('Othrys did not provide a notification key.')
  }

  if (!state.subscription || state.key !== answer.key) {
    const deadline = Date.now() + REGISTRATION_TIMEOUT_MS
    let registrations = 0

    do {
      if (attempt !== intent) {
        return
      }

      if (registrations === 0 || state.failure) {
        if (registrations >= 3) {
          throw new Error('Notification setup could not reach the push service. Try again.')
        }

        state = await request({
          action: 'register',
          key: answer.key,
        })
        registrations += 1
      }

      if (state.subscription || !state.enabled || !state.permission) {
        break
      }

      await new Promise(resolve => setTimeout(
        resolve,
        REGISTRATION_POLL_MS,
      ))
      state = await request({ action: 'status' })
    } while (Date.now() < deadline)
  }

  if (!state.enabled || !state.permission || attempt !== intent) {
    return
  }

  if (!state.subscription) {
    throw new Error('Notification setup did not finish. Try again.')
  }

  await command({
    name: 'notifications',
    args: [
      'enroll',
      JSON.stringify({
        id: state.id,
        subscription: state.subscription,
      }),
    ],
  })

  if (attempt !== intent) {
    await command({
      name: 'notifications',
      args: [
        'remove',
        state.id,
      ],
    })

    return
  }

  enrolledSubscription = JSON.stringify(state.subscription)
  dispatchEvent(new Event(DEVICE_CHANGED))
}

export async function enableNotifications({ command }: { command: Command }) {
  const help = notificationHelp()

  if (help) {
    throw new Error(help)
  }

  latestCommand = command
  const attempt = ++intent
  const state = await request({ action: 'enable' })

  if (!state.permission) {
    throw new Error('Notifications were not allowed. You can change this in Android settings.')
  }

  await ordered({
    run: () => enroll({
      command,
      attempt,
    }),
  })
}

export async function disableNotifications({ command }: { command: Command }) {
  intent += 1
  const state = await request({ action: 'disable' })
  await ordered({
    run: async () => {
      await command({
        name: 'notifications',
        args: [
          'remove',
          state.id,
        ],
      })
      enrolledSubscription = ''
    },
  })
  dispatchEvent(new Event(DEVICE_CHANGED))
}

export async function restoreNotifications({ command }: { command: Command }) {
  if (notificationHelp()) {
    return
  }

  latestCommand = command
  const attempt = intent
  await ordered({
    run: async () => {
      const state = await request({ action: 'status' })

      if (!state.enabled) {
        if (notificationSnapshot().devices.includes(state.id)) {
          await command({
            name: 'notifications',
            args: [
              'remove',
              state.id,
            ],
          })
        }

        return
      }

      await enroll({
        command,
        attempt,
      })
    },
  })
}

export async function testNotificationDevice() {
  const state = await request({ action: 'status' })

  if (!state.enabled || !state.permission || !state.subscription) {
    throw new Error('Enable notifications on this device first.')
  }

  return state.id
}

export async function testNotificationShown({ id }: { id: string }) {
  const state = await request({
    action: 'shown',
    notice: id,
    timeout: NOTIFICATION_RECEIPT_TIMEOUT_MS,
  })

  return state.shown === true ? false : state.shown
}

export async function clearReadNotifications({ ids }: { ids: string[] }) {
  for (let start = 0; start < ids.length; start += READ_BATCH_SIZE) {
    await request({
      action: 'read',
      ids: ids.slice(
        start,
        start + READ_BATCH_SIZE,
      ),
    })
  }
}

export function onNotificationOpen({ open }: { open({ url }: { url: string }): void }) {
  opens.add(open)
  request({ action: 'status' }).catch(retryOnNextRestore)

  return () => {
    opens.delete(open)
  }
}
