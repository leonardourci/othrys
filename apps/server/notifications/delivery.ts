import { log } from '#diagnostics/diagnostics.ts'
import { TitanError } from '#store/errors.ts'
import { othrysHome } from '#store/storage.ts'
import { isDeepStrictEqual } from 'node:util'
import { changeNotifications, readNotifications } from './files.ts'
import { held, notificationPageChanged } from './notifications.service.ts'
import { MAX_ATTEMPTS, MAX_RETRY_MS, RETRY_MS, SEND_BATCH, type NotificationState } from './model.ts'
import { sendWebPush } from './send.ts'

const retryAt = ({
  failures,
  now,
}: {
  failures: number
  now: number
}) => new Date(now + Math.min(
  MAX_RETRY_MS,
  RETRY_MS * failures,
)).toISOString()

function pending({
  state,
  titanId,
  now,
}: {
  state: NotificationState
  titanId: string
  now: number
}) {
  return Object.values(state.notices).filter(notice => notice.titanId === titanId && !notice.readAt)
    .flatMap(notice => {
      const hold = state.holds[notice.polis]
      const releaseAt = hold !== undefined && held({
        notice,
        hold,
        now,
      }) ? Date.parse(hold) : now

      return Object.entries(notice.deliveries).filter(([
        , delivery,
      ]) => delivery.status === 'queued')
        .map(([
          device,
          delivery,
        ]) => ({
          id: notice.id,
          device,
          at: Math.min(
            Date.parse(notice.expiresAt),
            Math.max(
              Date.parse(delivery.nextAt),
              releaseAt,
            ),
          ),
        }))
    })
}

const readFailures = new Set<string>()

export function notificationDeadline({ titanId }: { titanId: string }): number | undefined {
  const started = performance.now()
  const key = `${othrysHome()}:${titanId}`

  try {
    const state = readNotifications()
    readFailures.delete(key)

    if (!state) {
      return undefined
    }

    const deadlines = pending({
      state,
      titanId,
      now: Date.now(),
    }).map(item => item.at)

    return deadlines.length ? Math.min(...deadlines) : undefined
  } catch {
    if (!readFailures.has(key)) {
      readFailures.add(key)
      log({
        level: 'error',
        operation: 'notifications.read',
        titanId,
        ms: performance.now() - started,
        error: new TitanError({
          code: 'NOTIFICATIONS_FORMAT',
          message: 'Notification storage is unreadable; notification delivery will retry',
        }),
      })
    }

    return Date.now() + RETRY_MS
  }
}

export async function deliverNotifications({
  titanId,
  closing,
}: {
  titanId: string
  closing: AbortSignal
}): Promise<void> {
  const state = readNotifications()

  if (!state || closing.aborted) {
    return
  }

  const now = Date.now()
  const batch = pending({
    state,
    titanId,
    now,
  }).filter(item => item.at <= now)
    .slice(
      0,
      SEND_BATCH,
    )

  for (const item of batch) {
    if (closing.aborted) {
      return
    }

    const claimed = changeNotifications({
      change: ({ state: current }) => {
        const notice = current.notices[item.id]
        const device = current.devices[item.device]
        const delivery = notice?.deliveries[item.device]

        if (!notice || notice.readAt || delivery?.status !== 'queued') {
          return undefined
        }

        if (Date.parse(notice.expiresAt) <= Date.now()) {
          delivery.status = 'expired'

          return undefined
        }

        if (Date.parse(delivery.nextAt) > Date.now()) {
          return undefined
        }

        if (!device || delivery.attempts >= MAX_ATTEMPTS) {
          delivery.status = 'failed'

          return undefined
        }

        if (held({
          notice,
          hold: current.holds[notice.polis],
          now: Date.now(),
        })) {
          return undefined
        }

        delete delivery.settledAt
        delivery.nextAt = retryAt({
          now: Date.now(),
          failures: Math.max(
            delivery.attempts,
            delivery.networkFailures,
          ) + 1,
        })

        return {
          notice,
          device,
          vapid: current.vapid,
        }
      },
    })

    if (!claimed) {
      continue
    }

    const result = await sendWebPush(claimed)

    if (closing.aborted) {
      return
    }

    changeNotifications({
      change: ({ state: current }) => {
        const notice = current.notices[item.id]
        const delivery = notice?.deliveries[item.device]

        if (!delivery || !isDeepStrictEqual(
          current.devices[item.device],
          claimed.device,
        )) {
          return
        }

        delivery.settledAt = new Date().toISOString()
        delivery.code = result.code
        delivery.failure = result.failure

        if (result.status === 'accepted') {
          delivery.status = 'accepted'
        } else if (Date.parse(notice.expiresAt) <= Date.now()) {
          delivery.status = 'expired'
        } else if (result.status === 'offline') {
          delivery.networkFailures += 1
          delivery.nextAt = retryAt({
            now: Date.now(),
            failures: delivery.networkFailures,
          })
        } else if (result.status === 'retry') {
          delivery.networkFailures = 0
          delivery.attempts += 1

          if (delivery.attempts >= MAX_ATTEMPTS) {
            delivery.status = 'failed'
          } else {
            delivery.nextAt = retryAt({
              now: Date.now(),
              failures: delivery.attempts,
            })

            if (result.retryAt && Date.parse(result.retryAt) > Date.parse(delivery.nextAt)) {
              delivery.nextAt = result.retryAt
            }
          }
        } else {
          delivery.status = 'failed'
        }

        if (result.status === 'gone') {
          delete current.devices[item.device]

          for (const other of Object.values(current.notices)) {
            const otherDelivery = other.deliveries[item.device]

            if (otherDelivery?.status === 'queued') {
              otherDelivery.status = 'failed'
            }
          }
        }
      },
    })

    if (result.status === 'gone') {
      notificationPageChanged()
    }
  }
}
