import { useSyncExternalStore } from 'react'

let open = false
const listeners = new Set<() => void>()

const setOpen = ({ value }: { value: boolean }) => {
  open = value

  for (const listener of listeners) {
    listener()
  }
}

export const openUsage = () => setOpen({ value: true })
export const closeUsage = () => setOpen({ value: false })

const subscribe: Parameters<typeof useSyncExternalStore>[0] = listener => {
  listeners.add(listener)

  return () => {
    listeners.delete(listener)
  }
}

export const useUsageOpen = () => useSyncExternalStore(
  subscribe,
  () => open,
)
