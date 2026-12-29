import { useLayoutEffect, type ReactNode } from 'react'
import type { SkyTime } from '#hypnos/sky-time.ts'

export function SkyAppearance({
  active,
  appearance,
  children,
}: {
  active: boolean
  appearance?: SkyTime
  children: ReactNode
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

      return () => document.documentElement.removeAttribute('data-hypnos-sky')
    },
    [
      active,
      appearance?.phase,
    ],
  )

  return <div className="hypnos-appearance" data-sky={active ? appearance?.phase : undefined}>{children}</div>
}
