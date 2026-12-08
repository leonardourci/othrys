import { newerDraft, type ComposerDraft } from '#titan/drafts/model.ts'

let database: Promise<IDBDatabase> | undefined

function openCache() {
  if (database) {
    return database
  }

  database = new Promise<IDBDatabase>((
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
  }).catch(error => {
    database = undefined
    throw error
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
    const request = store.get(key)
    let retained: ComposerDraft | undefined

    request.onsuccess = () => {
      const previous: ComposerDraft | undefined = request.result
      retained = previous

      if (!draft) {
        return
      }

      const sameEdit = draft.edited === previous?.edited && draft.id === previous.id

      if (sameEdit || newerDraft({
        incoming: draft,
        current: previous,
      })) {
        store.put(
          draft,
          key,
        )
        retained = draft
      }
    }

    transaction.oncomplete = () => resolve(retained)
    transaction.onerror = () => reject(transaction.error)
    transaction.onabort = () => reject(transaction.error)
  })
}
