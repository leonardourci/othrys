import { useCallback, useSyncExternalStore } from 'react'

const FINE_POINTER = '(any-pointer: fine)'
const changes = new EventTarget()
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
  changes.dispatchEvent(new Event('change'))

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
