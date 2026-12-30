import { useDisclosure } from '#web-shared/ui/disclosure.ts'
import { type ReactNode } from 'react'
import type { PlanWindow } from '#agents/provider.ts'
import { Button } from '#web-shared/ui/controls.tsx'
import { PlanWindowList } from './plan-windows.tsx'

export function TouchPlanWindows({
  windows,
  bar,
}: {
  windows: PlanWindow[]
  bar: ReactNode
}) {
  const [
    open,
    toggleOpen,
  ] = useDisclosure({ initial: false })

  return (
    <>
      <Button
        className="usage-account-bar w-full px-0 py-1 [&>.usage-window-bar]:w-full"
        aria-label="Plan windows"
        aria-expanded={open}
        onClick={() => toggleOpen()}
      >{bar}
      </Button>
      {open && <PlanWindowList windows={windows} className="border-l-2 border-subtle pl-3" />}
    </>
  )
}
