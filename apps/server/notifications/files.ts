import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createNotificationKeys } from './send.ts'
import { othrysHome, privateDir, replaceFile } from '#store/storage.ts'
import { TitanError } from '#store/errors.ts'
import { notificationState, type NotificationState } from './model.ts'

const path = () => join(
  othrysHome(),
  'notifications',
  'state.json',
)

export function readNotifications(): NotificationState | undefined {
  let text: string

  try {
    text = readFileSync(
      path(),
      'utf8',
    )
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined
    }

    throw error
  }

  let stored: unknown

  try {
    stored = JSON.parse(text)
  } catch {
    throw new TitanError({
      code: 'NOTIFICATIONS_FORMAT',
      message: 'Notification storage could not be read; the saved file was left untouched',
    })
  }

  const parsed = notificationState.safeParse(stored)

  if (!parsed.success) {
    throw new TitanError({
      code: 'NOTIFICATIONS_FORMAT',
      message: 'Notification storage could not be read; the saved file was left untouched',
    })
  }

  return parsed.data
}

export function changeNotifications<T>({ change }: {
  change({ state }: { state: NotificationState }): T
}): T {
  const state = readNotifications() ?? {
    version: 1,
    vapid: createNotificationKeys(),
    devices: {},
    notices: {},
    holds: {},
  }
  const result = change({ state })
  privateDir({
    dir: join(
      othrysHome(),
      'notifications',
    ),
    durable: true,
  })
  replaceFile({
    path: path(),
    text: `${JSON.stringify(state)}\n`,
  })

  return result
}
