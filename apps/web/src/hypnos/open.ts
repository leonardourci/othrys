import { useSyncExternalStore } from 'react'

interface NightWindow {
  titanId: string
  request: string
  activate: boolean
  open: boolean
}
let current: NightWindow | null = null
const listeners = new Set<() => void>()
const publish = () => listeners.forEach(listener => listener())

export function openHypnos({ titanId }: { titanId: string }) {
  current = {
    titanId,
    request: crypto.randomUUID(),
    activate: true,
    open: true,
  }
  publish()
}

export function showTonight({ request }: { request?: string } = {}) {
  if (current && (request === undefined || request === current.request)) {
    current = {
      ...current,
      activate: false,
      open: true,
    }
  }

  publish()
}

export function closeHypnos({ request }: { request?: string } = {}) {
  if (current && (request === undefined || current.request === request)) {
    current = {
      ...current,
      open: false,
    }
  }

  publish()
}

// eslint-disable-next-line othrys/object-params -- React owns the subscription signature.
const subscribe: Parameters<typeof useSyncExternalStore>[0] = listener => {
  listeners.add(listener)

  return () => {
    listeners.delete(listener)
  }
}

export const useHypnosOpen = () => useSyncExternalStore(
  subscribe,
  () => current,
)

export function hypnosIsOpen({ request }: { request: string }) {
  return current?.request === request && current.open
}
