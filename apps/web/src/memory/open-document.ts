import { useCallback, useSyncExternalStore } from 'react'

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

export const openDocument = ({ ...opened }: OpenedDocument) => show({ next: opened })
export const closeDocument = () => show({})

export function useOpenedDocument() {
  const subscribe = useCallback<Parameters<typeof useSyncExternalStore>[0]>(
    listener => {
      listeners.add(listener)

      return () => {
        listeners.delete(listener)
      }
    },
    [],
  )

  return useSyncExternalStore(
    subscribe,
    () => current,
  )
}
