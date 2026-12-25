import { useSyncExternalStore } from 'react'

const listeners = new Set<() => void>()
let waits = false

// The server runs a newer build, and this page still holds something unsaved.
export const newerVersionWaits = () => {
  waits = true
  listeners.forEach(changed => changed())
}

export const useNewerVersion = () => useSyncExternalStore(
  // eslint-disable-next-line othrys/object-params -- useSyncExternalStore owns subscription callbacks.
  changed => {
    listeners.add(changed)

    return () => {
      listeners.delete(changed)
    }
  },
  () => waits,
)
