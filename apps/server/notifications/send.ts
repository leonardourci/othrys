import { generateVAPIDKeys, sendNotification, WebPushError, type VapidKeys } from 'web-push'
import type { Notification, NotificationDevice } from './model.ts'
import { SEND_TIMEOUT_MS } from './model.ts'

const VAPID_CONTACT = 'https://github.com/leonardourci/othrys'
const MAX_PAYLOAD_BYTES = 3500
const RETRYABLE_NETWORK_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ETIMEDOUT',
  'ESOCKETTIMEDOUT',
])

export const createNotificationKeys = () => generateVAPIDKeys()

type PushResult = {
  status: 'accepted' | 'gone' | 'retry' | 'failed'
  code?: number
  retryAt?: string
}

export async function sendWebPush({
  notice,
  device,
  vapid,
}: {
  notice: Notification
  device: NotificationDevice
  vapid: VapidKeys
}): Promise<PushResult> {
  const now = Date.now()
  const dueAt = notice.dueAt ?? notice.createdAt
  const pastDue = notice.dueAt !== undefined && now > Date.parse(dueAt)
  const late = notice.heldUntil !== undefined || pastDue
  const navigate = new URL(
    `/titan/${encodeURIComponent(notice.titanId)}/?notification=${notice.id}`,
    device.origin,
  ).href
  const payload = JSON.stringify({
    web_push: 8030,
    notification: {
      title: late ? `Late: ${notice.title}` : notice.title,
      body: late ? `${notice.body}\nDue ${dueAt}` : notice.body,
      tag: notice.id,
      navigate,
      data: {
        id: notice.id,
        target: notice.target,
        dueAt,
        sentAt: new Date(now).toISOString(),
        heldUntil: notice.heldUntil,
      },
    },
  })

  if (Buffer.byteLength(payload) > MAX_PAYLOAD_BYTES) {
    return {
      status: 'failed',
      code: 413,
    }
  }

  try {
    await sendNotification(
      device.subscription,
      payload,
      {
        contentEncoding: 'aes128gcm',
        vapidDetails: {
          subject: VAPID_CONTACT,
          ...vapid,
        },
        TTL: Math.max(
          0,
          Math.floor((Date.parse(notice.expiresAt) - now) / 1000),
        ),
        urgency: 'high',
        timeout: SEND_TIMEOUT_MS,
      },
    )

    return { status: 'accepted' }
  } catch (error) {
    if (!(error instanceof WebPushError)) {
      const code = (error as NodeJS.ErrnoException).code

      if (error instanceof Error && error.message === 'Socket timeout') {
        return { status: 'retry' }
      }

      if (code && RETRYABLE_NETWORK_CODES.has(code)) {
        return { status: 'retry' }
      }

      return { status: 'failed' }
    }

    const code = error.statusCode

    if (code === 404 || code === 410) {
      return {
        status: 'gone',
        code,
      }
    }

    if (code === 429 || code >= 500) {
      const header = error.headers['retry-after']
      const raw = typeof header === 'string' ? header : ''
      const seconds = Number(raw)
      const retryMs = raw && Number.isFinite(seconds) ? now + seconds * 1000 : Date.parse(raw)

      if (Number.isFinite(retryMs)) {
        return {
          status: 'retry',
          code,
          retryAt: new Date(retryMs).toISOString(),
        }
      }

      return {
        status: 'retry',
        code,
      }
    }

    return {
      status: 'failed',
      code,
    }
  }
}
