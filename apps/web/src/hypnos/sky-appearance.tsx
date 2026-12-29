import { useLayoutEffect } from 'react'
import { publishWindowControlsColor } from '#web-preferences/view-theme.ts'
import type { SkyTime } from '#hypnos/sky-time.ts'

export function useSkyAppearance({
  active,
  appearance,
}: {
  active: boolean
  appearance?: SkyTime
}) {
  useLayoutEffect(
    () => {
      if (active && appearance) {
        document.documentElement.setAttribute(
          'data-hypnos-sky',
          appearance.phase,
        )
      } else {
        document.documentElement.removeAttribute('data-hypnos-sky')
      }

      publishWindowControlsColor()

      return () => {
        document.documentElement.removeAttribute('data-hypnos-sky')
        publishWindowControlsColor()
      }
    },
    [
      active,
      appearance?.phase,
    ],
  )
}
