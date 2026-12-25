import { useSyncExternalStore } from 'react'

const listeners = new Set<() => void>()
let waits = false

export const newerVersionWaits = () => {
  waits = true
  listeners.forEach(changed => changed())
}

const subscribe: Parameters<typeof useSyncExternalStore>[0] = changed => {
  listeners.add(changed)

  return () => {
    listeners.delete(changed)
  }
}

export const useNewerVersion = () => useSyncExternalStore(
  subscribe,
  () => waits,
)
