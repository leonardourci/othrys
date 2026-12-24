import { useCallback, useSyncExternalStore } from 'react'

const TOUCH_SCREEN = '(pointer: coarse) and (hover: none)'

const isTouch = () => matchMedia(TOUCH_SCREEN).matches

export function useTouch() {
  const subscribeToTouch = useCallback<Parameters<typeof useSyncExternalStore>[0]>(
    update => {
      const query = matchMedia(TOUCH_SCREEN)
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
    subscribeToTouch,
    isTouch,
  )
}
