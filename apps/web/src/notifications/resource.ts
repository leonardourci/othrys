import type { useSyncExternalStore } from 'react'
import type { NotificationPage } from '#notifications/model.ts'

const listeners = new Set<() => void>()
const EMPTY: NotificationPage = {
  devices: [],
  read: [],
}
let page: NotificationPage = EMPTY

export const notificationSnapshot = () => page

// eslint-disable-next-line othrys/object-params -- React owns the subscribe signature.
export const subscribeNotifications: Parameters<typeof useSyncExternalStore>[0] = changed => {
  listeners.add(changed)

  return () => {
    listeners.delete(changed)
  }
}

export function receiveNotifications({ notifications }: { notifications?: NotificationPage }) {
  const next = notifications ?? EMPTY
  const sameDevices = next.devices.length === page.devices.length
    && next.devices.every((
      id,
      index,
    ) => id === page.devices[index])
  const sameRead = next.read.length === page.read.length
    && next.read.every((
      id,
      index,
    ) => id === page.read[index])

  if (sameDevices && sameRead) {
    return
  }

  page = next
  listeners.forEach(changed => changed())
}
