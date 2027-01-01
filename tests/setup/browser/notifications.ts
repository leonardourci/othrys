import { createECDH } from 'node:crypto'
import { WebSocket as ServerWebSocket } from 'ws'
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
  failStatus = false,
  testReply,
  holdTest,
  holdEnroll,
  holdRemove,
  delayDeviceChanges = false,
}: {
  page: Page
  port: number
  denied?: boolean
  shared?: boolean
  failRegistration?: boolean
  loseRemove?: boolean
  uncertainOpen?: boolean
  failStatus?: boolean | { active: boolean }
  testReply?: { failure?: 'refused' | 'lost' }
  holdTest?: {
    id?: string
    release?(): void
  }
  holdEnroll?: {
    id?: string
    release?(): void
  }
  holdRemove?: { release?(): void }
  delayDeviceChanges?: boolean
}) {
  const sockets = new Set<ServerWebSocket>()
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
      const socket = new ServerWebSocket(
        `ws://127.0.0.1:${port}${requested.pathname}${requested.search}`,
        { origin: 'https://othrys.example' },
      )
      const pending: (string | Buffer)[] = []
      let lostTestReply: string | undefined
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
          holdEnroll.id = JSON.parse(request.args[1]).id
          holdEnroll.release = () => socket.send(message)
          holdEnroll = undefined

          return
        }

        if (testReply?.failure && request.name === 'notifications' && request.args?.[0] === 'test') {
          const failure = testReply.failure
          testReply.failure = undefined

          if (failure === 'refused') {
            route.send(JSON.stringify({
              type: 'error',
              id: request.id,
              scope: request.scope,
              code: 'VALIDATION_ERROR',
              error: 'Example refused test',
            }))

            return
          }

          lostTestReply = request.id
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

        if (holdRemove && request.name === 'notifications' && request.args?.[0] === 'remove') {
          holdRemove.release = () => socket.send(message)
          holdRemove = undefined

          return
        }

        if (socket.readyState === ServerWebSocket.OPEN) {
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
        message => {
          const response = JSON.parse(String(message))

          if (response.type === 'receipt' && response.id === lostTestReply) {
            route.close()

            return
          }

          route.send(String(message))
        },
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
      delayDeviceChanges,
    }) => {
      if (failRegistration) {
        localStorage.setItem(
          'notification-test-permission',
          'granted',
        )
      }

      let registrationFails = failRegistration
      let arrivalMode: 'normal' | 'unknown' | 'silent' = 'normal'
      let unreadableId: string | undefined
      const storedPermission = localStorage.getItem('notification-test-permission')
      let permission: NotificationPermission = storedPermission === 'granted' || storedPermission === 'denied' ? storedPermission : 'default'
      let requests = 0
      let gesture = false
      let holdUnsubscribe = false
      let unsubscribePending = false
      let letUnsubscribe = () => {}
      let statusRead = false
      let deviceStatusRead = false
      let watchedDevice = ''
      let wantedPresence = false
      let projectedDevice = false
      let holdHomeFrames = false
      let watchGeneration = 0
      let holdDeviceChanges = delayDeviceChanges
      const deviceChanges: (() => void)[] = []

      if (delayDeviceChanges) {
        const DEVICE_CHANNEL = 'othrys:notification-device'
        const HOME_FRAMES = new Set([
          'home.snapshot',
          'home.delta',
          'home.ready',
        ])
        const channels = new Set<DeviceChannel>()
        const heldFrames: (() => void)[] = []

        class DeviceChannel extends BroadcastChannel {
          closed = false

          // eslint-disable-next-line othrys/object-params -- BroadcastChannel owns its constructor arguments.
          constructor(name: string) {
            super(name)

            if (name === DEVICE_CHANNEL) {
              channels.add(this)
            }
          }

          // eslint-disable-next-line othrys/object-params -- BroadcastChannel owns its message argument.
          postMessage(value: unknown) {
            if (this.closed || !holdDeviceChanges || this.name !== DEVICE_CHANNEL) {
              super.postMessage(value)

              return
            }

            const data = structuredClone(value)
            const recipientsAtSend = [...channels].filter(channel => channel !== this)

            if (holdHomeFrames) {
              holdHomeFrames = false
              queueMicrotask(() => heldFrames.splice(0).forEach(deliver => deliver()))
            }

            deviceChanges.push(() => {
              for (const channel of recipientsAtSend) {
                if (!channel.closed) {
                  channel.dispatchEvent(new MessageEvent(
                    'message',
                    { data },
                  ))
                }
              }
            })
          }

          close() {
            this.closed = true
            channels.delete(this)
            super.close()
          }
        }

        class ObservedSocket extends WebSocket {
          // eslint-disable-next-line othrys/object-params -- WebSocket owns its constructor arguments.
          constructor(
            url: string | URL,
            protocols?: string | string[],
          ) {
            super(
              url,
              protocols,
            )
            this.addEventListener(
              'message',
              event => {
                const frame = JSON.parse(String(event.data))
                const holdsFrame = holdHomeFrames && HOME_FRAMES.has(frame.type)
                let devices: unknown

                if (holdsFrame) {
                  event.stopImmediatePropagation()
                  heldFrames.push(() => this.dispatchEvent(new MessageEvent(
                    'message',
                    { data: event.data },
                  )))

                  return
                }

                if (frame.type === 'home.snapshot') {
                  devices = frame.home?.notifications?.devices
                } else if (frame.type === 'home.delta') {
                  const notificationSet = frame.changes?.set?.notifications
                  const notificationPatch = frame.changes?.nested?.notifications
                  devices = notificationSet?.devices ?? notificationPatch?.set?.devices
                }

                if (watchedDevice && Array.isArray(devices)) {
                  projectedDevice = devices.includes(watchedDevice) === wantedPresence
                }
              },
            )
          }
        }

        Reflect.set(
          window,
          'BroadcastChannel',
          DeviceChannel,
        )
        Reflect.set(
          window,
          'WebSocket',
          ObservedSocket,
        )
      }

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
              if (arrivalMode === 'silent') {
                return
              }

              const shown = localStorage.getItem(`notification-test-shown:${message.id}`) === 'true'
              const port = ports?.[0] as MessagePort | undefined
              port?.postMessage(arrivalMode === 'unknown' ? {} : { shown })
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
          getSubscription: async () => {
            const afterProjection = projectedDevice
            const generation = watchGeneration
            const subscription = subscriptionOf(await push())

            if (generation > 0 && generation === watchGeneration) {
              statusRead = true

              if (afterProjection) {
                deviceStatusRead = true
              }
            }

            return subscription
          },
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
          loseWorker: async () => {
            await push({
              change: {
                worker: false,
                endpoint: '',
              },
            })
          },
          holdUnsubscribe: () => {
            holdUnsubscribe = true
          },
          unsubscribePending: () => unsubscribePending,
          releaseUnsubscribe: () => {
            holdUnsubscribe = false
            letUnsubscribe()
          },
          holdDeviceChanges: () => {
            holdDeviceChanges = true
            holdHomeFrames = true
          },
          deviceChangePending: () => deviceChanges.length > 0,
          releaseDeviceChanges: () => {
            holdDeviceChanges = false
            deviceChanges.splice(0).forEach(deliver => deliver())
          },
          watchDevice: ({
            id,
            present,
          }: {
            id: string
            present: boolean
          }) => {
            watchedDevice = id
            wantedPresence = present
            projectedDevice = false
            deviceStatusRead = false
            watchGeneration += 1
          },
          watchStatusRead: () => {
            watchGeneration += 1
            statusRead = false
          },
          statusRead: () => statusRead,
          deviceStatusRead: () => deviceStatusRead,
          arrivalMode: ({ mode }: { mode: 'normal' | 'unknown' | 'silent' }) => {
            arrivalMode = mode
          },
          shown: ({
            id,
            announce = true,
          }: {
            id: string
            announce?: boolean
          }) => {
            localStorage.setItem(
              `notification-test-shown:${id}`,
              'true',
            )

            if (!announce) {
              return
            }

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
      delayDeviceChanges,
    },
  )
}
