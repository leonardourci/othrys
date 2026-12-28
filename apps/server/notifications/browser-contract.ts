import { TITAN_ID } from '#titan/identity.ts'
import policy from './display-policy.json' with { type: 'json' }

export const NOTIFICATION_WORKER_PATH = '/notifications-worker.js'
export const NOTIFICATION_OPEN_MESSAGE = 'othrys:notification-open'
export const NOTIFICATION_SHOWN_MESSAGE = 'othrys:notification-shown'
export const NOTIFICATION_CHECK_MESSAGE = 'othrys:notification-check'
export const NOTIFICATION_RECEIPT_TIMEOUT_MS = 1000
export const NOTIFICATION_TEST_WAIT_MS = 20_000
export const NOTIFICATION_TEST_POLL_MS = 2000
export const NOTIFICATION_READ_MESSAGE = 'othrys:notification-read'

export const notificationPagePath = ({ pathname }: { pathname: string }) => {
  if (pathname === '/') {
    return true
  }

  const id = /^\/titan\/([^/]+)\/$/.exec(pathname)?.[1]

  return id !== undefined && TITAN_ID.test(id)
}

export const NOTIFICATION_OPEN_TIMEOUT_MS = 5000
export const NOTIFICATION_MARKER_TTL_MS = policy.markerTtlMs
