import type { ComposerDraft } from '#titan/drafts/model.ts'

let database: Promise<IDBDatabase> | undefined

function openCache() {
  database ??= new Promise<IDBDatabase>((
    resolve,
    reject,
  ) => {
    const request = indexedDB.open(
      'othrys-composer-drafts',
      1,
    )
    request.onupgradeneeded = () => request.result.createObjectStore('drafts')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })

  return database
}

export async function cachedDraft({
  key,
  draft,
}: {
  key: string
  draft?: ComposerDraft
}): Promise<ComposerDraft | undefined> {
  const database = await openCache()

  return new Promise((
    resolve,
    reject,
  ) => {
    const transaction = database.transaction(
      'drafts',
      draft ? 'readwrite' : 'readonly',
    )
    const store = transaction.objectStore('drafts')
    const request = draft ? store.put(
      draft,
      key,
    ) : store.get(key)
    transaction.oncomplete = () => resolve(draft ?? request.result)
    transaction.onerror = () => reject(transaction.error)
    transaction.onabort = () => reject(transaction.error)
  })
}
