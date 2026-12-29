import { NOTIFICATION_MARKER_TTL_MS } from '#notifications/browser-contract.ts'

const DATABASE = 'othrys-notification-markers'
const STORE = 'notices'
const MARKER_TIMEOUT_MS = 1000
let opened: Promise<IDBDatabase> | undefined

async function withMarkerDeadline<T>({ run }: { run(): Promise<T> }): Promise<T> {
  let expire = () => {}
  const timeout = new Promise<T>((
    _resolve,
    reject,
  ) => {
    expire = () => reject(new Error('Notification storage timed out'))
  })
  const timer = setTimeout(
    expire,
    MARKER_TIMEOUT_MS,
  )

  try {
    return await Promise.race([
      run(),
      timeout,
    ])
  } finally {
    clearTimeout(timer)
  }
}

function database(): Promise<IDBDatabase> {
  if (!opened) {
    opened = new Promise((
      resolve,
      reject,
    ) => {
      const request = indexedDB.open(
        DATABASE,
        1,
      )

      request.onupgradeneeded = () => {
        request.result.createObjectStore(
          STORE,
          { keyPath: 'id' },
        ).createIndex(
          'at',
          'at',
        )
      }

      request.onsuccess = () => {
        request.result.onversionchange = () => {
          request.result.close(); opened = undefined
        }

        resolve(request.result)
      }

      request.onerror = () => {
        opened = undefined; reject(request.error)
      }
    })
  }

  return opened
}

async function marker({ id }: { id: string }): Promise<{ shown?: boolean } | undefined> {
  return withMarkerDeadline({
    run: async () => {
      const db = await database()

      return new Promise<{ shown?: boolean } | undefined>((
        resolve,
        reject,
      ) => {
        const request = db.transaction(STORE).objectStore(STORE)
          .get(id)
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
    },
  })
}

export const notificationSeen = async ({ id }: { id: string }) =>
  (await marker({ id })) !== undefined
export const notificationShown = async ({ id }: { id: string }) =>
  (await marker({ id }))?.shown === true

export async function rememberNotification({
  id,
  now,
  shown = false,
}: {
  id: string
  now: number
  shown?: boolean
}): Promise<void> {
  return withMarkerDeadline({
    run: async () => {
      const db = await database()

      return new Promise<void>((
        resolve,
        reject,
      ) => {
        const transaction = db.transaction(
          STORE,
          'readwrite',
        )
        const store = transaction.objectStore(STORE)
        const previous = store.get(id)
        previous.onsuccess = () => store.put({
          id,
          at: now,
          shown: shown || previous.result?.shown === true,
        })
        const expired = store.index('at').openCursor(IDBKeyRange.upperBound(
          now - NOTIFICATION_MARKER_TTL_MS,
          true,
        ))

        expired.onsuccess = () => {
          const cursor = expired.result

          if (cursor) {
            if (cursor.primaryKey !== id) {
              cursor.delete()
            }

            cursor.continue()
          }
        }

        transaction.oncomplete = () => resolve()
        transaction.onerror = () => reject(transaction.error)
        transaction.onabort = () => reject(transaction.error)
      })
    },
  })
}
