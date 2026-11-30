import { useSyncExternalStore } from 'react'

const TOUCH_SCREEN = '(pointer: coarse) and (hover: none)'

// eslint-disable-next-line othrys/object-params -- React owns the subscription callback signature.
const subscribeToTouch = (changed: () => void) => {
  const query = matchMedia(TOUCH_SCREEN)
  query.addEventListener(
    'change',
    changed,
  )

  return () => query.removeEventListener(
    'change',
    changed,
  )
}

const touchScreen = () => matchMedia(TOUCH_SCREEN).matches

export const useTouch = () => useSyncExternalStore(
  subscribeToTouch,
  touchScreen,
)
