/// <reference lib="webworker" />
import type { Page, Worker } from 'playwright-core'
import { NOTIFICATION_WORKER_PATH } from '#notifications/browser-contract.ts'
import { workerClock } from '../clock.ts'

export async function registerNotificationWorker({ page }: { page: Page }): Promise<Worker> {
  await page.context().grantPermissions(['notifications'])
  await page.evaluate(
    async path => {
      await navigator.serviceWorker.register(
        path,
        {
          type: 'module',
          scope: '/',
        },
      )
      await navigator.serviceWorker.ready
    },
    NOTIFICATION_WORKER_PATH,
  )
  const worker = page.context().serviceWorkers()[0]

  if (!worker) {
    throw new Error('Notification worker did not start')
  }

  return worker
}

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

      const changes: {
        target: object
        key: string
        descriptor?: PropertyDescriptor
      }[] = []

      const patch = ({
        target,
        key,
        value,
      }: {
        target: object
        key: string
        value: unknown
      }) => {
        changes.push({
          target,
          key,
          descriptor: Object.getOwnPropertyDescriptor(
            target,
            key,
          ),
        })
        Object.defineProperty(
          target,
          key,
          {
            configurable: true,
            value,
          },
        )
      }

      const opened: string[] = []

      try {
        if (windows[0]) {
          const focused = new Set<string>()
          const deliver = windows[0].postMessage

          // eslint-disable-next-line othrys/object-params -- Client owns postMessage's positional overloads.
          const postMessage: Client['postMessage'] = function (
            this: Client,
            message: unknown,
            transfer?: Transferable[] | StructuredSerializeOptions,
          ) {
            if (focused.has(this.id)) {
              Reflect.apply(
                deliver,
                this,
                [
                  message,
                  transfer,
                ],
              )
            }
          }

          // eslint-disable-next-line othrys/object-params -- WindowClient owns the focus method receiver.
          const focus: WindowClient['focus'] = async function (this: WindowClient) {
            focused.add(this.id)

            return this
          }

          const prototype = Object.getPrototypeOf(windows[0])
          patch({
            target: prototype,
            key: 'focus',
            value: focus,
          })
          patch({
            target: prototype,
            key: 'postMessage',
            value: postMessage,
          })
        }

        // eslint-disable-next-line othrys/object-params -- Clients owns the openWindow URL argument.
        const openWindow: Clients['openWindow'] = async url => {
          opened.push(String(url))

          return null
        }

        patch({
          target: scope.clients,
          key: 'openWindow',
          value: openWindow,
        })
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
      } finally {
        for (const {
          target,
          key,
          descriptor,
        } of changes.reverse()) {
          if (descriptor) {
            Object.defineProperty(
              target,
              key,
              descriptor,
            )
          } else {
            Reflect.deleteProperty(
              target,
              key,
            )
          }
        }
      }
    },
    { tag },
  )
}
