import type { Page } from 'playwright-core'
import { createECDH } from 'node:crypto'
import { browserNotifications } from './notifications.ts'

export async function androidNotifications({
  page,
  port,
  denied = false,
}: {
  page: Page
  port: number
  denied?: boolean
}) {
  await browserNotifications({
    page,
    port,
  })
  const receiver = createECDH('prime256v1')
  receiver.generateKeys()
  await page.addInitScript(
    ({
      p256dh,
      denied,
    }) => {
      Object.defineProperty(
        navigator,
        'userAgent',
        { value: 'Mozilla/5.0 (Linux; Android 16; wv) Chrome/136.0.0.0 Mobile Safari/537.36' },
      )
      const saved = localStorage.getItem('android-notification-test')
      const state = saved ? JSON.parse(saved) : {
        id: crypto.randomUUID(),
        enabled: false,
        permission: false,
        permissionAsked: false,
        available: true,
        key: '',
        failure: '',
      }
      const requests: string[] = []
      let permissionRequests = 0
      let permissionInGesture = false
      const host = {
        // eslint-disable-next-line othrys/object-params -- MessageEvent owns this callback signature.
        onmessage: null as ((event: MessageEvent<string>) => void) | null,
        // eslint-disable-next-line othrys/object-params -- WebMessageListener owns the postMessage argument.
        postMessage(text: string) {
          const request = JSON.parse(text)
          requests.push(request.action)

          if (request.action === 'enable') {
            state.enabled = !denied
            state.permissionAsked = true
            state.permission = !denied
            permissionRequests += 1
            permissionInGesture = navigator.userActivation.isActive
          } else if (request.action === 'register') {
            state.key = request.key
            state.failure = ''
            state.subscription = {
              endpoint: `https://fcm.googleapis.com/fcm/send/${crypto.randomUUID()}`,
              keys: {
                p256dh,
                auth: 'nYnLFqhbGgGvQAYJ3iAKxQ',
              },
            }
          } else if (request.action === 'disable') {
            state.enabled = false
            delete state.subscription
          } else if (request.action === 'opened' && state.pending?.token === request.token) {
            delete state.pending
          } else if (request.action === 'read') {
            state.read = request.ids
          }

          localStorage.setItem(
            'android-notification-test',
            JSON.stringify(state),
          )
          const reply = JSON.stringify({
            id: request.id,
            result: state,
          })
          queueMicrotask(() => host.onmessage?.(new MessageEvent(
            'message',
            { data: reply },
          )))
        },
      }
      Reflect.set(
        window,
        'othrysNotifications',
        host,
      )
      Reflect.set(
        window,
        'androidNotificationTest',
        {
          state: () => state,
          requests,
          permissionRequests: () => permissionRequests,
          permissionInGesture: () => permissionInGesture,
          forgetSubscription: () => {
            delete state.subscription
            localStorage.setItem(
              'android-notification-test',
              JSON.stringify(state),
            )
          },
          open: ({ url }: { url: string }) => {
            state.pending = {
              url,
              token: crypto.randomUUID(),
            }
            localStorage.setItem(
              'android-notification-test',
              JSON.stringify(state),
            )
            host.onmessage?.(new MessageEvent(
              'message',
              { data: JSON.stringify({ type: 'changed' }) },
            ))
          },
        },
      )
    },
    {
      p256dh: receiver.getPublicKey().toString('base64url'),
      denied,
    },
  )
}
