import { disclosureValue } from '#web-shared/ui/disclosure.ts'
import { useSyncExternalStore } from 'react'

interface UsageOpen {
  open: boolean
  moment?: number
}

let current: UsageOpen = { open: false }
const listeners = new Set<() => void>()

const show = ({ next }: { next: UsageOpen }) => {
  current = next

  for (const listener of listeners) {
    listener()
  }
}

export const openUsage = () => show({
  next: {
    open: disclosureValue({
      current: current.open,
      opened: true,
      closed: false,
    }),
  },
})
export const closeUsage = () => show({ next: { open: false } })

export const openMachineAt = ({ at }: { at: string }) => show({
  next: {
    open: true,
    moment: Date.parse(at),
  },
})

// eslint-disable-next-line othrys/object-params -- React owns the subscribe signature.
const subscribe: Parameters<typeof useSyncExternalStore>[0] = listener => {
  listeners.add(listener)

  return () => {
    listeners.delete(listener)
  }
}

export const useUsageOpen = () => useSyncExternalStore(
  subscribe,
  () => current,
)
