import { useCallback, useSyncExternalStore } from 'react'
import { pageHidden } from '#web-app/page-timing.ts'

const TOUCH_SCREEN = '(pointer: coarse) and (hover: none)'

export const isTouch = () => matchMedia(TOUCH_SCREEN).matches

export function usePageShown() {
  const subscribeToVisibility = useCallback<Parameters<typeof useSyncExternalStore>[0]>(
    update => {
      document.addEventListener(
        'visibilitychange',
        update,
      )

      return () => document.removeEventListener(
        'visibilitychange',
        update,
      )
    },
    [],
  )

  return useSyncExternalStore(
    subscribeToVisibility,
    () => !pageHidden(),
  )
}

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
