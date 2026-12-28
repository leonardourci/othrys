export const NOTIFICATION_WORKER_PATH = '/notifications-worker.js'
export const NOTIFICATION_OPEN_MESSAGE = 'othrys:notification-open'
export const NOTIFICATION_READ_MESSAGE = 'othrys:notification-read'
const TITAN_PAGE_PATH = /^\/titan\/[A-Za-z0-9][A-Za-z0-9._-]{0,63}\/$/

export const notificationPagePath = ({ pathname }: { pathname: string }) => pathname === '/' || TITAN_PAGE_PATH.test(pathname)
export const NOTIFICATION_OPEN_TIMEOUT_MS = 1000
export const NOTIFICATION_MARKER_TTL_MS = 30 * 24 * 60 * 60 * 1000
