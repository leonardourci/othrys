import { useState, type ReactNode } from 'react'
import type { PlanWindow } from '#workers/provider.ts'
import { Button } from '#web-shared/ui/controls.tsx'
import { PlanWindowList } from './plan-windows.tsx'

// On a touch screen a tap on the bar lists every plan window right below it.
export function TouchPlanWindows({
  windows,
  bar,
}: {
  windows: PlanWindow[]
  bar: ReactNode
}) {
  const [
    open,
    setOpen,
  ] = useState(false)

  return (
    <>
      <Button
        className="usage-account-bar w-full py-1 [&>.usage-window-bar]:w-full"
        aria-label="Plan windows"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >{bar}
      </Button>
      {open && <PlanWindowList windows={windows} className="border-l-2 border-subtle pl-3" />}
    </>
  )
}
