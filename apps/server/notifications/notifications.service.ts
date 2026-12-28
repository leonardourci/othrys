import { TITAN_CARD } from '#titan/identity.ts'
import { EventEmitter } from 'node:events'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { polisFor } from '#poleis/poleis.service.ts'
import { nightWorkspace } from '#hypnos/workspace.ts'
import { log } from '#diagnostics/diagnostics.ts'
import { TitanError } from '#store/errors.ts'
import { indexedTaskOwner } from '#store/task-index.ts'
import { othrysHome } from '#store/storage.ts'
import { loadTitan, titanExists } from '#store/store.ts'
import { changeNotifications, readNotifications } from './files.ts'
import { deviceSchema, noticeInput, NOTICE_TTL_MS, NOTICE_RETENTION_MS, type NotifyInput, type Notification, type NotificationDevice, type NotificationPage } from './model.ts'

const changes = new EventEmitter()
const PAGE_CHANGED = Symbol('notification-page')
const MAX_NOTICE_BYTES = 2500
const PUSH_HOSTS = new Set([
  'fcm.googleapis.com',
  'updates.push.services.mozilla.com',
  'web.push.apple.com',
])

const PUSH_PROVIDER_NAMES = new Map([
  [
    'fcm.googleapis.com',
    'Google',
  ],
  [
    'web.push.apple.com',
    'Apple',
  ],
  [
    'updates.push.services.mozilla.com',
    'Mozilla',
  ],
])

const EDGE_PUSH_DOMAIN = 'notify.windows.com'

const supportedPushHost = ({ hostname }: { hostname: string }) => PUSH_HOSTS.has(hostname)
  || hostname === EDGE_PUSH_DOMAIN
  || hostname.endsWith(`.${EDGE_PUSH_DOMAIN}`)

export function watchNotifications({
  titanId,
  changed,
  closing,
}: {
  titanId: string
  changed(): void
  closing: AbortSignal
}): void {
  changes.on(
    titanId,
    changed,
  )
  closing.addEventListener(
    'abort',
    () => changes.off(
      titanId,
      changed,
    ),
    { once: true },
  )
}

const wake = ({ titanId }: { titanId: string }) => changes.emit(titanId)

const invalid = ({ message }: { message: string }): never => {
  throw new TitanError({
    code: 'VALIDATION_ERROR',
    message,
  })
}

export function notificationKey(): string {
  return readNotifications()?.vapid.publicKey
    ?? changeNotifications({ change: ({ state }) => state.vapid.publicKey })
}

export function saveNotificationDevice({
  titanId,
  ...input
}: {
  titanId: string
  id: string
  origin: string
  subscription: NotificationDevice['subscription']
}): { id: string } {
  if (!titanExists({ titanId })) {
    return invalid({ message: 'No Titan to enroll notifications for' })
  }

  const checked = deviceSchema.safeParse(input)

  if (!checked.success) {
    return invalid({ message: 'A notification device needs an ID, an HTTPS origin and a push subscription' })
  }

  const device = checked.data
  const endpoint = new URL(device.subscription.endpoint)
  const origin = new URL(device.origin)

  if (endpoint.protocol !== 'https:' || !supportedPushHost({ hostname: endpoint.hostname }) || endpoint.port || endpoint.username || endpoint.password) {
    return invalid({ message: 'This push subscription does not use a supported browser push service' })
  }

  if (origin.protocol !== 'https:' || origin.origin !== device.origin) {
    return invalid({ message: 'Notifications need the HTTPS origin of this Othrys page' })
  }

  if (isDeepStrictEqual(
    readNotifications()?.devices[device.id],
    device,
  )) {
    return { id: device.id }
  }

  changeNotifications({
    change: ({ state }) => {
      state.devices[device.id] = device
    },
  })

  notificationPageChanged()

  return { id: device.id }
}

export function removeNotificationDevice({
  titanId,
  id,
}: {
  titanId: string
  id: string
}): void {
  changeNotifications({
    change: ({ state }) => {
      delete state.devices[id]

      for (const notice of Object.values(state.notices)) {
        const delivery = notice.deliveries[id]

        if (delivery?.status === 'queued') {
          delivery.status = 'failed'
        }
      }
    },
  })
  notificationPageChanged()
  wake({ titanId })
}

function notificationWorkspace({ titanId }: { titanId: string }): string {
  const { polis } = polisFor({ titanId })

  try {
    return nightWorkspace({
      polis,
      create: true,
    }).id!
  } catch (error) {
    log({
      level: 'warn',
      operation: 'hypnos.workspace',
      titanId,
      error,
    })

    return polis
  }
}

export async function notify({ ...input }: NotifyInput): Promise<{
  id: string
  status: 'queued' | 'held'
}> {
  const checked = noticeInput.safeParse(input)

  if (!checked.success) {
    return invalid({ message: 'A notification needs an ID, title, text, source and task or schedule target' })
  }

  const request = checked.data

  if (Buffer.byteLength(JSON.stringify(request)) > MAX_NOTICE_BYTES) {
    return invalid({ message: 'This notification is too large; shorten its title or text' })
  }

  if (!titanExists({ titanId: request.titanId })) {
    return invalid({ message: 'No Titan to send this notification from' })
  }

  if (request.target.kind === 'task' && indexedTaskOwner({
    home: othrysHome(),
    task: request.target.id,
  }) !== request.titanId) {
    return invalid({ message: 'The notification task does not belong to this Titan' })
  }

  return saveNotice({ request })
}

function saveNotice({
  request,
  deviceId,
}: {
  request: NotifyInput
  deviceId?: string
}): {
  id: string
  status: 'queued' | 'held'
} {
  const now = new Date()
  const polis = notificationWorkspace({ titanId: request.titanId })
  const receipt = changeNotifications({
    change: ({ state }) => {
      if (deviceId && !state.devices[deviceId]) {
        return invalid({ message: 'Enable notifications on this device before sending a test' })
      }

      const existing = state.notices[request.id]

      if (existing) {
        const previous = {
          titanId: existing.titanId,
          id: existing.id,
          title: existing.title,
          body: existing.body,
          source: existing.source,
          target: existing.target,
          dueAt: existing.dueAt,
        }

        const recipients = Object.keys(existing.deliveries)
        const selectedDevice = recipients.length === 1 && recipients[0] === deviceId
        const sameDevice = deviceId === undefined || selectedDevice

        if (!sameDevice || !isDeepStrictEqual(
          {
            ...request,
            dueAt: request.dueAt,
          },
          previous,
        )) {
          return invalid({ message: 'This notification ID already has different content' })
        }

        return {
          id: request.id,
          status: held({
            notice: existing,
            hold: state.holds[existing.polis],
            now: now.getTime(),
          }) ? 'held' as const : 'queued' as const,
        }
      }

      for (const old of Object.values(state.notices)) {
        if (Date.parse(old.createdAt) < now.getTime() - NOTICE_RETENTION_MS) {
          delete state.notices[old.id]
        }
      }

      const hold = request.source === 'agent' ? state.holds[polis] : undefined
      const notice: Notification = {
        ...request,
        polis,
        createdAt: now.toISOString(),
        expiresAt: new Date(now.getTime() + NOTICE_TTL_MS).toISOString(),
        deliveries: {},
      }

      if (hold && Date.parse(hold) > now.getTime()) {
        notice.heldUntil = hold
      }

      for (const device of Object.values(state.devices)) {
        if (deviceId && device.id !== deviceId) {
          continue
        }

        notice.deliveries[device.id] = {
          status: 'queued',
          attempts: 0,
          networkFailures: 0,
          nextAt: now.toISOString(),
        }
      }

      state.notices[request.id] = notice

      return {
        id: request.id,
        status: notice.heldUntil ? 'held' as const : 'queued' as const,
      }
    },
  })
  wake({ titanId: request.titanId })

  return receipt
}

export function held({
  notice,
  hold,
  now,
}: {
  notice: Notification
  hold?: string
  now: number
}): boolean {
  return notice.source === 'agent' && hold !== undefined && Date.parse(hold) > now
}

export function holdAgentNotifications({
  titanId,
  workspaceId,
  until,
}: ({
  titanId: string
  workspaceId?: never
} | {
  workspaceId: string
  titanId?: never
}) & {
  until: string | null
}): void {
  if (workspaceId !== undefined && !z.uuid().safeParse(workspaceId).success) {
    return invalid({ message: 'The notification hold needs a lasting workspace ID' })
  }

  if (until !== null && !z.iso.datetime({ offset: true }).safeParse(until).success) {
    return invalid({ message: 'The notification hold needs an ISO time' })
  }

  const polis = workspaceId ?? notificationWorkspace({ titanId: titanId! })
  const titans = changeNotifications({
    change: ({ state }) => {
      if (until === null) {
        delete state.holds[polis]
      } else {
        state.holds[polis] = until

        for (const notice of Object.values(state.notices)) {
          if (notice.polis === polis && notice.source === 'agent' && !notice.readAt) {
            notice.heldUntil = until
          }
        }
      }

      return new Set(Object.values(state.notices).filter(notice => notice.polis === polis)
        .map(notice => notice.titanId))
    },
  })

  for (const id of titans) {
    wake({ titanId: id })
  }
}

export function notificationInbox({ titanId }: { titanId: string }): Notification[] {
  const notices = Object.values(readNotifications()?.notices ?? {})

  return notices.filter(notice => notice.titanId === titanId)
}

export function readNotification({
  titanId,
  id,
}: {
  titanId: string
  id: string
}): {
  id: string
  target: Notification['target']
  titanId: string
  missing: boolean
} {
  const result = changeNotifications({
    change: ({ state }) => {
      const notice = state.notices[id]

      if (!notice || notice.titanId !== titanId) {
        throw new TitanError({
          code: 'NOT_FOUND',
          message: 'This notification is no longer available',
        })
      }

      notice.readAt ??= new Date().toISOString()

      let owner = titanId
      let missing = false

      if (notice.target.kind === 'task' && notice.target.id !== TITAN_CARD) {
        const current = indexedTaskOwner({
          home: othrysHome(),
          task: notice.target.id,
        })

        if (!current || !loadTitan({ titanId: current }).state.cards[notice.target.id]) {
          missing = true
        } else {
          owner = current
        }
      }

      return {
        id,
        target: notice.target,
        titanId: owner,
        missing,
      }
    },
  })
  notificationPageChanged()
  wake({ titanId })

  return result
}

export function notificationDeviceEnabled({
  id,
  origin,
}: {
  id: string
  origin: string
}): boolean {
  return readNotifications()?.devices[id]?.origin === origin
}

export function testNotification({
  titanId,
  id,
  deviceId,
}: {
  titanId: string
  id: string
  deviceId: string
}) {
  if (!z.uuid().safeParse(id).success || !titanExists({ titanId })) {
    return invalid({ message: 'The test notification needs a valid ID and Titan' })
  }

  return saveNotice({
    deviceId,
    request: {
      titanId,
      id,
      title: 'Othrys test notification',
      body: 'Notifications work on this device.',
      source: 'reminder',
      target: {
        kind: 'task',
        id: TITAN_CARD,
      },
    },
  })
}

export function notificationTestStatus({
  id,
  deviceId,
  origin,
}: {
  id: string
  deviceId: string
  origin: string
}) {
  const state = readNotifications()
  const notice = state?.notices[id]
  const device = state?.devices[deviceId]
  const delivery = notice?.deliveries[deviceId]

  const isTestNotice = notice?.target.id === TITAN_CARD

  if (!isTestNotice || !delivery || (device && device.origin !== origin)) {
    return { status: 'unavailable' }
  }

  const hostname = device ? new URL(device.subscription.endpoint).hostname : undefined

  return {
    status: delivery.status === 'accepted' ? 'queued' : delivery.status,
    provider: hostname ? `${pushProviderName({ hostname })} push` : undefined,
  }
}

function pushProviderName({ hostname }: { hostname: string }): string | undefined {
  const named = PUSH_PROVIDER_NAMES.get(hostname)

  if (named) {
    return named
  }

  return supportedPushHost({ hostname }) ? 'Microsoft' : undefined
}

export function notificationPage(): NotificationPage | undefined {
  try {
    const state = readNotifications()

    return {
      devices: Object.keys(state?.devices ?? {}),
      read: Object.values(state?.notices ?? {}).filter(notice => notice.readAt)
        .map(notice => notice.id),
    }
  } catch {
    return undefined
  }
}

export function onNotificationPageChange({ changed }: { changed(): void }): () => void {
  changes.on(
    PAGE_CHANGED,
    changed,
  )

  return () => {
    changes.off(
      PAGE_CHANGED,
      changed,
    )
  }
}

export function notificationPageChanged(): void {
  changes.emit(PAGE_CHANGED)
}
