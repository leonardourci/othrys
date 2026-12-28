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

export async function notificationSeen({ id }: { id: string }): Promise<boolean> {
  return withMarkerDeadline({
    run: async () => {
      const db = await database()

      return new Promise<boolean>((
        resolve,
        reject,
      ) => {
        const request = db.transaction(STORE).objectStore(STORE)
          .getKey(id)
        request.onsuccess = () => resolve(request.result !== undefined)
        request.onerror = () => reject(request.error)
      })
    },
  })
}

export async function rememberNotification({
  id,
  now,
}: {
  id: string
  now: number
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
        store.put({
          id,
          at: now,
        })
        const expired = store.index('at').openCursor(IDBKeyRange.upperBound(
          now - NOTIFICATION_MARKER_TTL_MS,
          true,
        ))

        expired.onsuccess = () => {
          const cursor = expired.result

          if (cursor) {
            cursor.delete(); cursor.continue()
          }
        }

        transaction.oncomplete = () => resolve()
        transaction.onerror = () => reject(transaction.error)
        transaction.onabort = () => reject(transaction.error)
      })
    },
  })
}
