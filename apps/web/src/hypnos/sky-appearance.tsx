import type { ReactNode } from 'react'
import type { SkyTime } from '#hypnos/sky-time.ts'

export function SkyAppearance({
  active,
  appearance,
  children,
}: {
  active: boolean
  appearance: SkyTime
  children: ReactNode
}) {
  return <div className="hypnos-appearance" data-sky={active ? appearance.phase : undefined}>{children}</div>
}
