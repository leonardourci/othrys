import { useSyncExternalStore } from 'react'

const NO_FINE_POINTER = '(any-pointer: fine)'
const subscribers = new Set<() => void>()
let own: Range | null = null
let owner: Element | null = null

export const ownRange = () => own
export const ownOwner = () => owner

// `quiet` skips the document-wide selectionchange, which a drag only needs once, when it ends.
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
  return useSyncExternalStore(
    // eslint-disable-next-line othrys/object-params -- React owns the subscribe signature.
    notify => {
      subscribers.add(notify)

      return () => {
        subscribers.delete(notify)
      }
    },
    ownRange,
  )
}

// eslint-disable-next-line othrys/object-params -- React owns the subscribe signature.
const subscribeToPointer = (update: () => void) => {
  const query = matchMedia(NO_FINE_POINTER)
  query.addEventListener(
    'change',
    update,
  )

  return () => query.removeEventListener(
    'change',
    update,
  )
}

// Our own selection stands in for the native one only where no mouse or trackpad exists.
export const useOwnSelectionEnabled = () =>
  useSyncExternalStore(
    subscribeToPointer,
    () => !matchMedia(NO_FINE_POINTER).matches,
  )
