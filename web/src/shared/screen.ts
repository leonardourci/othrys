import { useSyncExternalStore } from 'react'

const TOUCH_SCREEN = '(pointer: coarse) and (hover: none)'

const isTouch = () => matchMedia(TOUCH_SCREEN).matches

const subscribeToTouch: Parameters<typeof useSyncExternalStore>[0] = update => {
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
