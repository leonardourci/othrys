import { EventEmitter } from 'node:events'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { polisFor } from '#poleis/poleis.service.ts'
import { nightWorkspace } from '#hypnos/workspace.ts'
import { log } from '#diagnostics/diagnostics.ts'
import { TitanError } from '#store/errors.ts'
import { indexedTaskOwner } from '#store/task-index.ts'
import { othrysHome } from '#store/storage.ts'
import { titanExists } from '#store/store.ts'
import { changeNotifications, readNotifications } from './files.ts'
import { deviceSchema, noticeInput, NOTICE_TTL_MS, NOTICE_RETENTION_MS, type NotifyInput, type Notification, type NotificationDevice } from './model.ts'

const changes = new EventEmitter()
const MAX_NOTICE_BYTES = 2500
const PUSH_HOSTS = new Set([
  'fcm.googleapis.com',
  'updates.push.services.mozilla.com',
  'web.push.apple.com',
])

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

  if (endpoint.protocol !== 'https:' || !PUSH_HOSTS.has(endpoint.hostname) || endpoint.port || endpoint.username || endpoint.password) {
    return invalid({ message: 'This push subscription does not use a supported browser push service' })
  }

  if (origin.protocol !== 'https:' || origin.origin !== device.origin) {
    return invalid({ message: 'Notifications need the HTTPS origin of this Othrys page' })
  }

  changeNotifications({
    change: ({ state }) => {
      state.devices[device.id] = device
    },
  })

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

  const now = new Date()
  const polis = notificationWorkspace({ titanId: request.titanId })
  const receipt = changeNotifications({
    change: ({ state }) => {
      const existing = state.notices[request.id]

      if (existing) {
        const previous = noticeInput.parse({
          titanId: existing.titanId,
          id: existing.id,
          title: existing.title,
          body: existing.body,
          source: existing.source,
          target: existing.target,
          dueAt: existing.dueAt,
        })

        if (!isDeepStrictEqual(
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

      return {
        id,
        target: notice.target,
      }
    },
  })
  wake({ titanId })

  return result
}
