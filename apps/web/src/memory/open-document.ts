import { useCallback, useSyncExternalStore } from 'react'

interface OpenedDocument {
  titanId: string
  file: string
  name: string
}

let current: OpenedDocument | undefined
const changes = new EventTarget()

const show = ({ next }: { next?: OpenedDocument }) => {
  current = next
  changes.dispatchEvent(new Event('change'))
}

export const openDocument = ({ ...opened }: OpenedDocument) => show({ next: opened })
export const closeDocument = () => show({})

export function useOpenedDocument() {
  const subscribe = useCallback<Parameters<typeof useSyncExternalStore>[0]>(
    update => {
      changes.addEventListener(
        'change',
        update,
      )

      return () => changes.removeEventListener(
        'change',
        update,
      )
    },
    [],
  )

  return useSyncExternalStore(
    subscribe,
    () => current,
  )
}
