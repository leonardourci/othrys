import { useSyncExternalStore } from 'react'

interface OpenedDocument {
  titanId: string
  file: string
  name: string
}

let current: OpenedDocument | undefined
const listeners = new Set<() => void>()

const show = ({ next }: { next?: OpenedDocument }) => {
  current = next
  listeners.forEach(listener => listener())
}

// eslint-disable-next-line othrys/object-params -- React owns the subscribe signature.
const subscribe = (listener: () => void) => {
  listeners.add(listener)

  return () => {
    listeners.delete(listener)
  }
}

export const openDocument = ({ ...document }: OpenedDocument) => show({ next: document })
export const closeDocument = () => show({})
export const useOpenedDocument = () => useSyncExternalStore(
  subscribe,
  () => current,
)
