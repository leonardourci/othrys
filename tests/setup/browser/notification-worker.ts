/// <reference lib="webworker" />
import type { Worker } from 'playwright-core'
import { workerClock } from '../clock.ts'

export async function dispatchNotificationPush({
  worker,
  text,
  now,
}: {
  worker: Worker
  text: string
  now: number
}) {
  const clock = await workerClock({
    worker,
    now,
  })

  try {
    await worker.evaluate(
      async ({ text }) => {
        const event = new PushEvent(
          'push',
          { data: text },
        )
        const pending: Promise<unknown>[] = []

        // eslint-disable-next-line othrys/object-params -- ExtendableEvent owns the waitUntil argument.
        const waitUntil: ExtendableEvent['waitUntil'] = work => {
          pending.push(work)
        }

        Object.defineProperty(
          event,
          'waitUntil',
          { value: waitUntil },
        )
        self.dispatchEvent(event)
        await Promise.all(pending)
      },
      { text },
    )
  } finally {
    await clock.restore()
  }
}

export async function workerNotifications({ worker }: { worker: Worker }) {
  return worker.evaluate(async () => {
    const scope = self as unknown as ServiceWorkerGlobalScope

    return (await scope.registration.getNotifications()).map(notice => ({
      title: notice.title,
      body: notice.body,
      tag: notice.tag,
      silent: notice.silent,
      data: notice.data,
    }))
  })
}

export async function clickWorkerNotification({
  worker,
  tag,
}: {
  worker: Worker
  tag: string
}) {
  return worker.evaluate(
    async ({ tag }) => {
      const scope = self as unknown as ServiceWorkerGlobalScope
      const windows = await scope.clients.matchAll({
        type: 'window',
        includeUncontrolled: true,
      })

      if (windows[0]) {
        const focus: WindowClient['focus'] = async () => windows[0]!
        Object.defineProperty(
          Object.getPrototypeOf(windows[0]),
          'focus',
          {
            configurable: true,
            value: focus,
          },
        )
      }

      const opened: string[] = []

      // eslint-disable-next-line othrys/object-params -- Clients owns the openWindow URL argument.
      const openWindow: Clients['openWindow'] = async url => {
        opened.push(String(url))

        return null
      }

      Object.defineProperty(
        scope.clients,
        'openWindow',
        {
          configurable: true,
          value: openWindow,
        },
      )
      const notice = (await scope.registration.getNotifications({ tag }))[0]

      if (!notice) {
        throw new Error('No displayed notification to press')
      }

      const event = new NotificationEvent(
        'notificationclick',
        { notification: notice },
      )
      const pending: Promise<unknown>[] = []

      // eslint-disable-next-line othrys/object-params -- ExtendableEvent owns the waitUntil argument.
      const waitUntil: ExtendableEvent['waitUntil'] = work => {
        pending.push(work)
      }

      Object.defineProperty(
        event,
        'waitUntil',
        { value: waitUntil },
      )
      self.dispatchEvent(event)
      await Promise.all(pending)

      return opened
    },
    { tag },
  )
}
