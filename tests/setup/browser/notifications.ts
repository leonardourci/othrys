import { createECDH } from 'node:crypto'
import { WebSocket } from 'ws'
import type { BrowserContext, Page } from 'playwright-core'
import { onTestFinished } from 'vitest'

interface PushState {
  worker: boolean
  p256dh: string
  endpoint?: string
  serverKey?: number[]
}

// A browser holds one push subscription for all its tabs, and each tab reads it as it is now.
const sharedStates = new WeakMap<BrowserContext, PushState>()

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
  holdEnroll,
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
  holdEnroll?: { release?(): void }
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

        if (holdEnroll && request.name === 'notifications' && request.args?.[0] === 'enroll') {
          holdEnroll.release = () => socket.send(message)
          holdEnroll = undefined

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
  const state: PushState = shared && sharedStates.get(page.context()) || {
    worker: false,
    p256dh: receiver.getPublicKey().toString('base64url'),
  }

  if (shared) {
    sharedStates.set(
      page.context(),
      state,
    )
    await page.exposeFunction(
      'sharedPush',
      ({ change }: { change: Partial<PushState> }) => Object.assign(
        state,
        change,
      ),
    )
  }

  await page.addInitScript(
    ({
      state,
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
      let requests = 0
      let gesture = false
      let holdUnsubscribe = false
      let unsubscribePending = false
      let letUnsubscribe = () => {}

      const push = async ({ change = {} }: { change?: Partial<PushState> } = {}) => {
        if (!shared) {
          return Object.assign(
            state,
            change,
          )
        }

        const { sharedPush } = window as unknown as {
          sharedPush({ change }: { change: Partial<PushState> }): Promise<PushState>
        }

        return sharedPush({ change })
      }

      const messages: unknown[] = []
      const subscriptionOf = ({
        endpoint,
        serverKey,
        p256dh,
      }: PushState) => endpoint ? {
        endpoint,
        options: {
          applicationServerKey: new Uint8Array(serverKey!).buffer,
          userVisibleOnly: true,
        },
        toJSON: () => ({
          endpoint,
          expirationTime: null,
          keys: {
            p256dh,
            auth: 'nYnLFqhbGgGvQAYJ3iAKxQ',
          },
        }),
        unsubscribe: async () => {
          if (holdUnsubscribe) {
            unsubscribePending = true
            await new Promise<void>(resolve => {
              letUnsubscribe = resolve
            })
            unsubscribePending = false
          }

          await push({ change: { endpoint: '' } })

          return true
        },
      } : null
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
          getSubscription: async () => subscriptionOf(await push()),
          subscribe: async ({ applicationServerKey }: PushSubscriptionOptionsInit) => {
            const change = {
              endpoint: `https://fcm.googleapis.com/wp/${crypto.randomUUID()}`,
              serverKey: [...new Uint8Array(applicationServerKey as ArrayBuffer)],
            }

            return subscriptionOf(await push({ change }))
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
            getRegistration: async () => (await push()).worker ? registration : undefined,
            register: async () => {
              if (registrationFails) {
                throw new DOMException(
                  'Private subscription error',
                  'AbortError',
                )
              }

              await push({ change: { worker: true } })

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
          subscribed: async () => Boolean((await push()).endpoint),
          holdUnsubscribe: () => {
            holdUnsubscribe = true
          },
          unsubscribePending: () => unsubscribePending,
          releaseUnsubscribe: () => {
            holdUnsubscribe = false
            letUnsubscribe()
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
      state,
      denied,
      shared,
      failRegistration,
      failArrival,
    },
  )
}
