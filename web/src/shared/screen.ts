import { useSyncExternalStore } from 'react'

const TOUCH_SCREEN = '(pointer: coarse) and (hover: none)'

const isTouch = () => matchMedia(TOUCH_SCREEN).matches

function subscribeToTouch(update: () => void) {
  const query = matchMedia(TOUCH_SCREEN)
  query.addEventListener(
    'change',
    update,
  )

  return () => query.removeEventListener(
    'change',
    update,
  )
}

export function useTouch() {
  return useSyncExternalStore(
    subscribeToTouch,
    isTouch,
  )
}
