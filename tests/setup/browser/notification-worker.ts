/// <reference lib="webworker" />
import type { Page, Worker } from 'playwright-core'
import { NOTIFICATION_CHECK_MESSAGE, NOTIFICATION_READ_MESSAGE, NOTIFICATION_WORKER_PATH } from '#notifications/browser-contract.ts'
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

        Object.defineProperty(
          event,
          'waitUntil',
          { value: pending.push.bind(pending) },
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

export async function holdWorkerDisplay({ worker }: { worker: Worker }) {
  const hold = await worker.evaluateHandle(() => {
    const { registration } = self as unknown as ServiceWorkerGlobalScope
    const show = registration.showNotification.bind(registration)
    const list = registration.getNotifications.bind(registration)
    const progress = {
      started: false,
    }
    let held = true
    let lostData = false
    let release = () => {}
    const released = new Promise<void>(resolve => {
      release = () => {
        held = false
        resolve()
        Object.assign(
          registration,
          {
            showNotification: show,
            getNotifications: list,
          },
        )
      }
    })

    // eslint-disable-next-line othrys/object-params -- ServiceWorkerRegistration owns showNotification's positional arguments.
    const showNotification: typeof show = async (
      title,
      options,
    ) => {
      progress.started = true
      await released
      const displayed = { ...options }

      if (lostData) {
        delete displayed.data
      }

      await show(
        title,
        displayed,
      )
    }

    // eslint-disable-next-line othrys/object-params -- ServiceWorkerRegistration owns getNotifications' filter argument.
    const getNotifications: typeof list = async filter => {
      // Chrome can lose an arriving notice's data when listing overlaps its display.
      if (held) {
        lostData = true
      }

      return list(filter)
    }

    Object.assign(
      registration,
      {
        showNotification,
        getNotifications,
      },
    )

    return {
      progress,
      release: () => release(),
    }
  })

  return {
    progress: () => hold.evaluate(({ progress }) => progress),
    release: () => hold.evaluate(({ release }) => release()),
  }
}

export async function markWorkerNotificationRead({
  page,
  id,
}: {
  page: Page
  id: string
}) {
  await page.evaluate(
    async ({
      path,
      readMessage,
      checkMessage,
      id,
    }) => {
      const registration = await navigator.serviceWorker.getRegistration(path)
      const active = registration?.active

      if (!active) {
        throw new Error('Notification worker is not active')
      }

      const channel = new MessageChannel()
      const answered = new Promise<void>(resolve => {
        channel.port1.onmessage = () => resolve()
      })

      try {
        active.postMessage({
          type: readMessage,
          ids: [id],
        })
        // KEEP: The following check waits behind the read's marker transaction.
        active.postMessage(
          {
            type: checkMessage,
            id,
          },
          [channel.port2],
        )
        await answered
      } finally {
        channel.port1.close()
      }
    },
    {
      path: NOTIFICATION_WORKER_PATH,
      readMessage: NOTIFICATION_READ_MESSAGE,
      checkMessage: NOTIFICATION_CHECK_MESSAGE,
      id,
    },
  )
}

export async function clickWorkerNotification({
  worker,
  tag,
  silent = false,
  holdFocus = false,
  failWindowList = false,
  failReadClearing = false,
}: {
  worker: Worker
  tag: string
  silent?: boolean
  holdFocus?: boolean
  failWindowList?: boolean
  failReadClearing?: boolean
}) {
  return worker.evaluate(
    async ({
      tag,
      silent,
      holdFocus,
      failWindowList,
      failReadClearing,
    }) => {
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
      const held: (() => void)[] = []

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
            if (!silent && focused.has(this.id)) {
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
            if (holdFocus) {
              await new Promise<void>(resolve => held.push(resolve))
            }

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

        if (failWindowList) {
          patch({
            target: scope.clients,
            key: 'matchAll',
            value: async () => {
              throw new DOMException(
                'Window lookup unavailable',
                'InvalidStateError',
              )
            },
          })
        }

        const notice = (await scope.registration.getNotifications({ tag }))[0]

        if (!notice) {
          throw new Error('No displayed notification to press')
        }

        if (failReadClearing) {
          patch({
            target: scope.registration,
            key: 'getNotifications',
            value: async () => {
              throw new DOMException(
                'Read clearing unavailable',
                'InvalidStateError',
              )
            },
          })
        }

        const event = new NotificationEvent(
          'notificationclick',
          { notification: notice },
        )
        const pending: Promise<unknown>[] = []

        Object.defineProperty(
          event,
          'waitUntil',
          { value: pending.push.bind(pending) },
        )
        self.dispatchEvent(event)
        await Promise.all(pending)

        for (const release of held) {
          release()
        }

        await Promise.resolve()
        await Promise.resolve()

        return {
          opened,
        }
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
    {
      tag,
      silent,
      holdFocus,
      failWindowList,
      failReadClearing,
    },
  )
}
