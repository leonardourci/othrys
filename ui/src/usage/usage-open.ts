import { useSyncExternalStore } from 'react'

// The top bar, the composer's usage ring and Settings all open the same window.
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

export const useUsageOpen = () => useSyncExternalStore(
  // eslint-disable-next-line othrys/object-params -- React owns the subscribe signature.
  listener => {
    listeners.add(listener)

    return () => {
      listeners.delete(listener)
    }
  },
  () => open,
)
