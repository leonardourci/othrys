import { z } from 'zod'

export const NOTICE_TTL_MS = 7 * 24 * 60 * 60 * 1000
export const NOTICE_RETENTION_MS = 30 * 24 * 60 * 60 * 1000
export const SEND_TIMEOUT_MS = 10_000
export const RETRY_MS = 60_000
export const MAX_RETRY_MS = 5 * 60_000
export const MAX_ATTEMPTS = 8
export const SEND_BATCH = 16

const id = z.uuid()
const at = z.iso.datetime({ offset: true })
const targetSchema = z.strictObject({
  kind: z.enum([
    'task',
    'schedule',
  ]),
  id: z.string().min(1)
    .max(200),
})
export const noticeInput = z.strictObject({
  titanId: z.string().min(1)
    .max(100),
  id,
  title: z.string().min(1)
    .max(120),
  body: z.string().min(1)
    .max(1000),
  source: z.enum([
    'agent',
    'reminder',
  ]),
  target: targetSchema,
  dueAt: at.optional(),
})
export const deviceSchema = z.strictObject({
  id,
  origin: z.url().max(300),
  subscription: z.strictObject({
    endpoint: z.url(),
    keys: z.strictObject({
      p256dh: z.string().min(1)
        .max(100),
      auth: z.string().min(1)
        .max(50),
    }),
  }),
})
const deliverySchema = z.strictObject({
  status: z.enum([
    'queued',
    'accepted',
    'failed',
    'expired',
  ]),
  attempts: z.number().int()
    .nonnegative(),
  networkFailures: z.number().int()
    .nonnegative()
    .default(0),
  failure: z.literal('invalid-request').optional(),
  nextAt: at,
  settledAt: at.optional(),
  code: z.number().optional(),
})
const noticeSchema = noticeInput.extend({
  // KEEP: the version before does not read a notice without it.
  polis: z.string().default(''),
  createdAt: at,
  expiresAt: at,
  heldUntil: at.optional(),
  readAt: at.optional(),
  deliveries: z.record(
    z.string(),
    deliverySchema,
  ),
})
export const notificationState = z.strictObject({
  version: z.literal(1),
  vapid: z.strictObject({
    publicKey: z.string(),
    privateKey: z.string(),
  }),
  devices: z.record(
    z.string(),
    deviceSchema,
  ),
  notices: z.record(
    z.string(),
    noticeSchema,
  ),
  // KEEP: only the version before holds notices back, and it needs the list.
  holds: z.unknown().transform(() => ({})),
})
export type NotifyInput = z.infer<typeof noticeInput>
export type NotificationDevice = z.infer<typeof deviceSchema>
export type Notification = z.infer<typeof noticeSchema>
export type NotificationState = z.infer<typeof notificationState>

export interface NotificationPage {
  devices: string[]
  read: string[]
}
