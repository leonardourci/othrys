import { z } from 'zod'
import { TitanError } from '#store/errors.ts'
import type { CommandRequest } from '#connection/commands/dispatch.ts'
import { deviceSchema } from './model.ts'
import { notificationDeviceEnabled, notificationKey, notificationPage, notificationTestStatus, readNotification, removeNotificationDevice, saveNotificationDevice, testNotification } from './notifications.service.ts'

const enrollment = z.strictObject({
  id: z.uuid(),
  subscription: deviceSchema.shape.subscription.extend({
    expirationTime: z.number().nullable()
      .optional(),
  }),
})

export function notificationsCommand({
  ws,
  id,
  args,
  send,
  titanId,
}: Omit<CommandRequest, 'fail'> & { titanId: string }) {
  const [
    action,
    first,
    second,
  ] = args

  const refuse = (): never => {
    throw new TitanError({
      code: 'VALIDATION_ERROR',
      message: 'Invalid device notification request',
    })
  }

  let result: Record<string, unknown>

  if (action === 'key' && args.length === 1) {
    result = {
      key: notificationKey(),
      devices: notificationPage()?.devices ?? [],
    }
  } else if (action === 'open' && args.length === 2 && z.uuid().safeParse(first).success) {
    result = readNotification({
      titanId,
      id: first!,
    })
  } else {
    const origin = ws.origin

    if (!origin || new URL(origin).protocol !== 'https:') {
      throw new TitanError({
        code: 'VALIDATION_ERROR',
        message: 'Open your HTTPS Othrys address to enable notifications',
      })
    }

    if (action === 'enroll' && args.length === 2) {
      let input: unknown

      try {
        input = JSON.parse(first!)
      } catch {
        return refuse()
      }

      const checked = enrollment.safeParse(input)

      if (!checked.success) {
        return refuse()
      }

      const device = checked.data
      saveNotificationDevice({
        titanId,
        id: device.id,
        origin,
        subscription: {
          endpoint: device.subscription.endpoint,
          keys: device.subscription.keys,
        },
      })
      result = { device: device.id }
    } else if (action === 'remove' && args.length === 2 && z.uuid().safeParse(first).success) {
      removeNotificationDevice({
        titanId,
        id: first!,
      })
      result = { device: first }
    } else if (action === 'test-status' && args.length === 3 && z.uuid().safeParse(first).success && z.uuid().safeParse(second).success) {
      result = notificationTestStatus({
        id: first!,
        deviceId: second!,
        origin,
      })
    } else if (action === 'test' && args.length === 3 && z.uuid().safeParse(second).success) {
      if (!notificationDeviceEnabled({
        id: second!,
        origin,
      })) {
        return refuse()
      }

      const queued = testNotification({
        titanId,
        id: first!,
        deviceId: second!,
      })
      result = {
        notice: queued.id,
        status: queued.status,
      }
    } else {
      return refuse()
    }
  }

  send({
    ws,
    message: {
      ...result,
      type: 'receipt',
      id,
    },
  })
}
