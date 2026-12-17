import { useCallback, useSyncExternalStore } from 'react'

const FINE_POINTER = '(any-pointer: fine)'
const subscribers = new Set<() => void>()
let own: Range | null = null
let owner: Element | null = null

export const ownRange = () => own
export const ownOwner = () => owner

export function setOwnRange({
  range,
  host = null,
  quiet = false,
}: {
  range: Range | null
  host?: Element | null
  quiet?: boolean
}) {
  if (!own && !range) {
    return
  }

  own = range
  owner = range ? host : null
  subscribers.forEach(notify => notify())

  if (!quiet) {
    document.dispatchEvent(new Event('selectionchange'))
  }
}

export function clearSelections() {
  window.getSelection()?.removeAllRanges()

  if (own) {
    setOwnRange({ range: null })
  }
}

export function useOwnRange() {
  const subscribe = useCallback<Parameters<typeof useSyncExternalStore>[0]>(
    notify => {
      subscribers.add(notify)

      return () => {
        subscribers.delete(notify)
      }
    },
    [],
  )

  return useSyncExternalStore(
    subscribe,
    ownRange,
  )
}

export function useOwnSelectionEnabled() {
  const subscribe = useCallback<Parameters<typeof useSyncExternalStore>[0]>(
    update => {
      const query = matchMedia(FINE_POINTER)
      query.addEventListener(
        'change',
        update,
      )

      return () => query.removeEventListener(
        'change',
        update,
      )
    },
    [],
  )

  return useSyncExternalStore(
    subscribe,
    () => !matchMedia(FINE_POINTER).matches,
  )
}
