/// <reference lib="webworker" />
import { notificationTiming } from '#notifications/display.ts'
import { NOTIFICATION_CHECK_MESSAGE, NOTIFICATION_SHOWN_MESSAGE, NOTIFICATION_OPEN_MESSAGE, NOTIFICATION_OPEN_TIMEOUT_MS, NOTIFICATION_READ_MESSAGE, notificationPagePath } from '#notifications/browser-contract.ts'
import { notificationSeen, notificationShown, rememberNotification } from './markers.ts'

const worker = self as unknown as ServiceWorkerGlobalScope
const pending = new Map<string, Promise<void>>()
const showing = new Set<Promise<void>>()

async function inOrder({
  id,
  run,
}: {
  id: string
  run(): Promise<void>
}) {
  const previous = pending.get(id)
  let release = () => {}
  const completion = new Promise<void>(resolve => {
    release = resolve
  })
  pending.set(
    id,
    completion,
  )

  try {
    await previous; await run()
  } finally {
    release()

    if (pending.get(id) === completion) {
      pending.delete(id)
    }
  }
}

async function showNotice({
  title,
  options,
}: {
  title: string
  options: NotificationOptions
}) {
  const shown = worker.registration.showNotification(
    title,
    options,
  )
  showing.add(shown)

  try {
    await shown
  } finally {
    showing.delete(shown)
  }
}

// KEEP: Listing notices makes Chrome forget one it is still putting on the screen; pressing that notice then does nothing.
async function shownNotices() {
  while (showing.size > 0) {
    await Promise.allSettled(showing)
  }

  return worker.registration.getNotifications()
}

function parseUrlOrUndefined({ value }: { value: string }): URL | undefined {
  try {
    return new URL(value)
  } catch {
    return undefined
  }
}

function safeUrl({ value }: { value: unknown }): string | undefined {
  if (typeof value !== 'string') {
    return undefined
  }

  const url = parseUrlOrUndefined({ value })

  if (!url) {
    return undefined
  }

  const sameOrigin = url.origin === worker.location.origin
  const openable = sameOrigin && notificationPagePath({ pathname: url.pathname })

  return openable ? url.href : undefined
}

async function pushNotice({ value }: { value: unknown }) {
  const payload = value as {
    notification?: {
      title?: unknown
      body?: unknown
      navigate?: unknown
      data?: {
        id?: unknown
        dueAt?: unknown
      }
    }
  } | null
  const notice = payload?.notification
  const id = notice?.data?.id
  const url = safeUrl({ value: notice?.navigate })

  if (!notice || typeof id !== 'string' || id.length === 0 || id.length > 200 || typeof notice.title !== 'string' || typeof notice.body !== 'string' || !url) {
    await showNotice({
      title: 'Othrys',
      options: {
        body: 'Open Othrys to see the update.',
        tag: 'othrys-update',
        data: {
          id: 'othrys-update',
          url: worker.location.origin + '/',
        },
      },
    })

    return
  }

  const title = notice.title
  const body = notice.body
  const dueAt = typeof notice.data?.dueAt === 'string' ? notice.data.dueAt : undefined
  await inOrder({
    id,
    run: async () => {
      let seen = false

      try {
        seen = await notificationSeen({ id })
      } catch {
        console.warn('Notification duplicate protection is unavailable')
      }

      const timing = notificationTiming({
        dueAt,
        now: Date.now(),
      })
      await showNotice({
        title,
        options: {
          body: timing ? `${timing}\n${body}` : body,
          tag: id,
          silent: seen,
          data: {
            id,
            url,
          },
        },
      })

      try {
        await rememberNotification({
          id,
          now: Date.now(),
          shown: true,
        })
      } catch {
        console.warn('Notification duplicate protection could not be saved')
      }

      const pages = await worker.clients.matchAll({
        type: 'window',
        includeUncontrolled: true,
      }).catch(() => {
        console.warn('Notification arrival could not reach open pages')

        return []
      })

      for (const page of pages) {
        page.postMessage({
          type: NOTIFICATION_SHOWN_MESSAGE,
          id,
        })
      }
    },
  })
}

async function readNotices({ ids }: { ids: string[] }) {
  await Promise.all(ids.map(id => inOrder({
    id,
    run: async () => {
      try {
        await rememberNotification({
          id,
          now: Date.now(),
        })
      } catch {
        console.warn('Notification read marker could not be saved')
      }
    },
  })))
  const read = new Set(ids)

  const shown = await shownNotices().catch(() => {
    console.warn('Displayed Othrys notifications could not be cleared')

    return []
  })

  for (const notice of shown) {
    if (read.has(notice.tag)) {
      notice.close()
    }
  }
}

async function askPage({
  client,
  url,
  signal,
}: {
  client: WindowClient
  url: string
  signal: AbortSignal
}): Promise<boolean> {
  if (signal.aborted) {
    return false
  }

  return new Promise(resolve => {
    const channel = new MessageChannel()
    let finished = false

    const abort = () => finish({ accepted: false })

    const finish = ({ accepted }: { accepted: boolean }) => {
      if (finished) {
        return
      }

      finished = true
      signal.removeEventListener(
        'abort',
        abort,
      )
      channel.port1.close()
      channel.port2.close()
      resolve(accepted)
    }

    signal.addEventListener(
      'abort',
      abort,
      { once: true },
    )
    channel.port1.onmessage = event => finish({ accepted: event.data?.accepted === true })
    client.focus().then(() => {
      if (finished) {
        return
      }

      client.postMessage(
        {
          type: NOTIFICATION_OPEN_MESSAGE,
          url,
        },
        [channel.port2],
      )
    })
      .catch(() => {
        console.warn('An existing Othrys window could not open the notification')
        finish({ accepted: false })
      })
  })
}

async function openNotice({ url }: { url: string }) {
  const deadline = new AbortController()
  const timer = setTimeout(
    () => deadline.abort(),
    NOTIFICATION_OPEN_TIMEOUT_MS,
  )

  try {
    const windows = await worker.clients.matchAll({
      type: 'window',
      includeUncontrolled: true,
    }).catch(() => {
      console.warn('Existing Othrys windows could not be listed')

      return []
    })

    for (const client of windows) {
      if (deadline.signal.aborted) {
        break
      }

      if (client.frameType !== 'top-level') {
        continue
      }

      if (await askPage({
        client,
        url,
        signal: deadline.signal,
      })) {
        return
      }
    }

    if (windows.length > 0) {
      return
    }
  } finally {
    clearTimeout(timer)
  }

  await worker.clients.openWindow(url)
}

worker.addEventListener(
  'install',
  event => {
    event.waitUntil(worker.skipWaiting())
  },
)
worker.addEventListener(
  'activate',
  event => {
    event.waitUntil(worker.clients.claim())
  },
)
worker.addEventListener(
  'push',
  event => {
    let value: unknown

    try {
      value = event.data?.json()
    } catch {
      value = undefined
    }

    event.waitUntil(pushNotice({ value }))
  },
)
worker.addEventListener(
  'message',
  event => {
    if (event.data?.type === NOTIFICATION_CHECK_MESSAGE && typeof event.data.id === 'string' && event.data.id.length <= 200 && event.ports[0]) {
      event.waitUntil(notificationShown({ id: event.data.id }).then(shown => {
        event.ports[0]!.postMessage({ shown })
      })
        .catch(() => {
          event.ports[0]!.postMessage({})
          console.warn('Notification arrival could not be read')
        }))

      return
    }

    if (event.data?.type !== NOTIFICATION_READ_MESSAGE || !Array.isArray(event.data.ids)) {
      return
    }

    const ids = event.data.ids.filter((id: unknown): id is string => typeof id === 'string' && id.length <= 200)
    event.waitUntil(readNotices({ ids }))
  },
)
worker.addEventListener(
  'notificationclick',
  event => {
    const {
      id,
      url: value,
    } = event.notification.data ?? {}
    const url = safeUrl({ value })
    event.notification.close()

    if (typeof id !== 'string' || !url) {
      return
    }

    event.waitUntil(Promise.all([
      readNotices({ ids: [id] }),
      openNotice({ url }),
    ]))
  },
)
