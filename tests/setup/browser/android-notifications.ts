import type { Page } from 'playwright-core'
import { createECDH } from 'node:crypto'
import { browserNotifications } from './notifications.ts'

export async function androidNotifications({
  page,
  port,
  denied = false,
  failStatus = false,
}: {
  page: Page
  port: number
  denied?: boolean
  failStatus?: boolean | { active: boolean }
}) {
  await browserNotifications({
    page,
    port,
    failStatus,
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
      let heldStatusReplies: string[] | undefined
      let arrivalMode: 'normal' | 'unknown' | 'silent' = 'normal'
      const host = {
        // eslint-disable-next-line othrys/object-params -- MessageEvent owns this callback signature.
        onmessage: null as ((event: MessageEvent<string>) => void) | null,
        // eslint-disable-next-line othrys/object-params -- WebMessageListener owns the postMessage argument.
        postMessage(text: string) {
          const request = JSON.parse(text)
          requests.push(request.action)

          if (arrivalMode === 'silent' && request.action === 'shown') {
            return
          }

          if (arrivalMode === 'unknown' && request.action === 'shown') {
            queueMicrotask(() => host.onmessage?.(new MessageEvent(
              'message',
              {
                data: JSON.stringify({
                  id: request.id,
                  error: 'This app received an unknown notification request.',
                }),
              },
            )))

            return
          }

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
          }

          localStorage.setItem(
            'android-notification-test',
            JSON.stringify(state),
          )
          const result = { ...state }

          if (request.action === 'shown') {
            result.shown = localStorage.getItem(`android-notification-shown:${request.notice}`) === 'true'
          }

          const reply = JSON.stringify({
            id: request.id,
            result,
          })

          if (request.action === 'status' && heldStatusReplies) {
            heldStatusReplies.push(reply)

            return
          }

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
              `android-notification-shown:${id}`,
              'true',
            )

            if (!announce) {
              return
            }

            host.onmessage?.(new MessageEvent(
              'message',
              { data: JSON.stringify({ type: 'changed' }) },
            ))
          },
          permissionRequests: () => permissionRequests,
          permissionInGesture: () => permissionInGesture,
          replaceSubscriptionDuringRefresh: () => {
            const replies: string[] = []
            heldStatusReplies = replies
            const changed = () => host.onmessage?.(new MessageEvent(
              'message',
              { data: JSON.stringify({ type: 'changed' }) },
            ))
            changed()

            if (!replies.length || !state.subscription) {
              throw new Error('The native status request must be pending with an existing subscription.')
            }

            state.subscription.endpoint = `https://fcm.googleapis.com/fcm/send/${crypto.randomUUID()}`
            localStorage.setItem(
              'android-notification-test',
              JSON.stringify(state),
            )
            changed()
            heldStatusReplies = undefined
            replies.forEach(reply => host.onmessage?.(new MessageEvent(
              'message',
              { data: reply },
            )))

            return state.subscription.endpoint as string
          },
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
