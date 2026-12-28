import { createECDH } from 'node:crypto'
import { WebSocket } from 'ws'
import type { Page } from 'playwright-core'
import { onTestFinished } from 'vitest'

export async function browserNotifications({
  page,
  port,
  denied = false,
  shared = false,
  failRegistration = false,
  loseRemove = false,
  uncertainOpen = false,
  failArrival = false,
  failStatus = false,
  failTest,
  holdTest,
}: {
  page: Page
  port: number
  denied?: boolean
  shared?: boolean
  failRegistration?: boolean
  loseRemove?: boolean
  uncertainOpen?: boolean
  failArrival?: boolean
  failStatus?: boolean | { active: boolean }
  failTest?: 'refused' | 'unknown'
  holdTest?: {
    id?: string
    release?(): void
  }
}) {
  const sockets = new Set<WebSocket>()
  onTestFinished(() => {
    sockets.forEach(socket => socket.close())
  })
  await page.route(
    'https://othrys.example/**',
    async route => {
      const requested = new URL(route.request().url())
      const response = await route.fetch({ url: `http://127.0.0.1:${port}${requested.pathname}${requested.search}` })
      await route.fulfill({ response })
    },
  )
  await page.routeWebSocket(
    'wss://othrys.example/**',
    route => {
      const requested = new URL(route.url())
      const socket = new WebSocket(
        `ws://127.0.0.1:${port}${requested.pathname}${requested.search}`,
        { origin: 'https://othrys.example' },
      )
      const pending: (string | Buffer)[] = []
      sockets.add(socket)
      route.onMessage(message => {
        const request = JSON.parse(String(message))

        if (holdTest && request.name === 'notifications' && request.args?.[0] === 'test') {
          const held = holdTest
          holdTest = undefined
          held.id = request.args[1]
          held.release = () => route.send(JSON.stringify({
            type: 'error',
            id: request.id,
            scope: request.scope,
            code: 'VALIDATION_ERROR',
            error: 'Example held test refused',
          }))

          return
        }

        if (failTest && request.name === 'notifications' && request.args?.[0] === 'test') {
          if (failTest === 'refused') {
            route.send(JSON.stringify({
              type: 'error',
              id: request.id,
              scope: request.scope,
              code: 'VALIDATION_ERROR',
              error: 'Example refused test',
            }))
          }

          return
        }

        const statusBlocked = typeof failStatus === 'object' ? failStatus.active : failStatus

        if (statusBlocked && request.name === 'notifications' && request.args?.[0] === 'test-status') {
          route.send(JSON.stringify({
            type: 'error',
            id: request.id,
            scope: request.scope,
            code: 'TIMEOUT',
            error: 'Example unavailable status',
          }))

          return
        }

        if (uncertainOpen && request.name === 'notifications' && request.args?.[0] === 'open') {
          uncertainOpen = false
          route.send(JSON.stringify({
            type: 'error',
            id: request.id,
            scope: request.scope,
            code: 'TIMEOUT',
            error: 'Opening this notice could not be confirmed.',
          }))

          return
        }

        if (loseRemove && request.name === 'notifications' && request.args?.[0] === 'remove') {
          loseRemove = false
          route.send(JSON.stringify({
            type: 'error',
            id: request.id,
            scope: request.scope,
            code: 'DISCONNECTED',
            error: 'The device removal could not be confirmed.',
          }))

          return
        }

        if (socket.readyState === WebSocket.OPEN) {
          socket.send(message)
        } else {
          pending.push(message)
        }
      })
      socket.on(
        'open',
        () => pending.forEach(message => socket.send(message)),
      )
      socket.on(
        'message',
        message => route.send(String(message)),
      )
      route.onClose(() => socket.close())
      socket.on(
        'close',
        () => {
          sockets.delete(socket); route.close()
        },
      )
    },
  )
  const receiver = createECDH('prime256v1')
  receiver.generateKeys()
  await page.addInitScript(
    ({
      p256dh,
      denied,
      shared,
      failRegistration,
      failArrival,
    }) => {
      if (failRegistration) {
        localStorage.setItem(
          'notification-test-permission',
          'granted',
        )
      }

      let registrationFails = failRegistration
      let unreadableId: string | undefined
      const storedPermission = localStorage.getItem('notification-test-permission')
      let permission: NotificationPermission = storedPermission === 'granted' || storedPermission === 'denied' ? storedPermission : 'default'
      let subscribed = false
      let registered = false
      let applicationServerKey: ArrayBuffer | null = null
      let requests = 0
      let gesture = false
      let holdUnsubscribe = false
      let unsubscribePending = false
      const registeredNow = () => shared ? localStorage.getItem('notification-test-worker') === 'true' : registered
      const subscribedNow = () => shared ? localStorage.getItem('notification-test-subscribed') === 'true' : subscribed
      const messages: unknown[] = []
      const initialEndpoint = `https://fcm.googleapis.com/wp/${crypto.randomUUID()}`
      const endpoint = () => shared ? localStorage.getItem('notification-test-endpoint') ?? initialEndpoint : initialEndpoint

      if (shared && !localStorage.getItem('notification-test-key')) {
        localStorage.setItem(
          'notification-test-key',
          p256dh,
        )
      }

      const subscription = {
        get endpoint() {
          return endpoint()
        },
        get options() {
          return {
            applicationServerKey: shared ? new Uint8Array(JSON.parse(localStorage.getItem('notification-test-server-key') ?? '[]')).buffer : applicationServerKey,
            userVisibleOnly: true,
          }
        },
        toJSON: () => ({
          endpoint: endpoint(),
          expirationTime: null,
          keys: {
            p256dh: shared ? localStorage.getItem('notification-test-key')! : p256dh,
            auth: 'nYnLFqhbGgGvQAYJ3iAKxQ',
          },
        }),
        unsubscribe: async () => {
          if (shared ? localStorage.getItem('notification-test-hold-unsubscribe') === 'true' : holdUnsubscribe) {
            unsubscribePending = true

            if (shared) {
              localStorage.setItem(
                'notification-test-unsubscribe-pending',
                'true',
              )
            }

            await new Promise<void>(resolve => {
              const released = () => {
                const held = shared ? localStorage.getItem('notification-test-hold-unsubscribe') === 'true' : holdUnsubscribe

                if (held) {
                  return
                }

                removeEventListener(
                  'storage',
                  released,
                )
                removeEventListener(
                  'notification-test-release',
                  released,
                )
                resolve()
              }

              addEventListener(
                'storage',
                released,
              )
              addEventListener(
                'notification-test-release',
                released,
              )
              released()
            })
            unsubscribePending = false

            if (shared) {
              localStorage.removeItem('notification-test-unsubscribe-pending')
            }
          }

          subscribed = false

          if (shared) {
            localStorage.setItem(
              'notification-test-subscribed',
              'false',
            )
          }

          return true
        },
      }
      const registration = {
        active: {
          state: 'activated',
          scriptURL: 'https://othrys.example/notifications-worker.js',
          // eslint-disable-next-line othrys/object-params -- ServiceWorker owns the positional transfer list.
          postMessage: (
            value: unknown,
            ports?: Transferable[],
          ) => {
            const message = value as {
              type?: string
              id?: string
            }

            if (message.type === 'othrys:notification-check') {
              (ports?.[0] as MessagePort | undefined)?.postMessage(failArrival ? {} : { shown: localStorage.getItem(`notification-test-shown:${message.id}`) === 'true' })
            }

            if (unreadableId && JSON.stringify(value).includes(unreadableId)) {
              throw new DOMException(
                'Private subscription error',
                'AbortError',
              )
            }

            messages.push(value)
          },
        },
        pushManager: {
          getSubscription: async () => subscribedNow() ? subscription : null,
          subscribe: async ({ applicationServerKey: key }: PushSubscriptionOptionsInit) => {
            applicationServerKey = new Uint8Array(key as ArrayBuffer).buffer
            subscribed = true

            if (shared) {
              localStorage.setItem(
                'notification-test-endpoint',
                `https://fcm.googleapis.com/wp/${crypto.randomUUID()}`,
              )
              localStorage.setItem(
                'notification-test-subscribed',
                'true',
              )
              localStorage.setItem(
                'notification-test-server-key',
                JSON.stringify([...new Uint8Array(applicationServerKey!)]),
              )
            }

            return subscription
          },
        },
      }
      const events = new EventTarget()
      Object.defineProperty(
        Notification,
        'permission',
        { get: () => permission },
      )

      Notification.requestPermission = async () => {
        requests += 1
        gesture = navigator.userActivation.isActive
        permission = denied ? 'denied' : 'granted'
        localStorage.setItem(
          'notification-test-permission',
          permission,
        )

        return permission
      }

      Object.defineProperty(
        window,
        'PushManager',
        { value: class {} },
      )
      Object.defineProperty(
        navigator,
        'serviceWorker',
        {
          value: {
            getRegistration: async () => registeredNow() ? registration : undefined,
            register: async () => {
              if (registrationFails) {
                throw new DOMException(
                  'Private subscription error',
                  'AbortError',
                )
              }

              registered = true

              if (shared) {
                localStorage.setItem(
                  'notification-test-worker',
                  'true',
                )
              }

              return registration
            },
            addEventListener: events.addEventListener.bind(events),
            removeEventListener: events.removeEventListener.bind(events),
          },
        },
      )
      Reflect.set(
        window,
        'notificationTest',
        {
          allowRegistration: () => {
            registrationFails = false
          },
          failRead: ({ id }: { id: string }) => {
            unreadableId = id
          },
          permissionRequests: () => requests,
          permissionInGesture: () => gesture,
          subscribed: subscribedNow,
          holdUnsubscribe: () => {
            holdUnsubscribe = true

            if (shared) {
              localStorage.setItem(
                'notification-test-hold-unsubscribe',
                'true',
              )
            }
          },
          unsubscribePending: () => shared ? localStorage.getItem('notification-test-unsubscribe-pending') === 'true' : unsubscribePending,
          releaseUnsubscribe: () => {
            holdUnsubscribe = false
            localStorage.removeItem('notification-test-hold-unsubscribe')
            dispatchEvent(new Event('notification-test-release'))
          },
          shown: ({ id }: { id: string }) => {
            localStorage.setItem(
              `notification-test-shown:${id}`,
              'true',
            )
            const event = new MessageEvent(
              'message',
              {
                data: {
                  type: 'othrys:notification-shown',
                  id,
                },
              },
            )
            Object.defineProperty(
              event,
              'source',
              { value: registration.active },
            )
            events.dispatchEvent(event)
          },
          messages,
        },
      )
    },
    {
      p256dh: receiver.getPublicKey().toString('base64url'),
      denied,
      shared,
      failRegistration,
      failArrival,
    },
  )
}
