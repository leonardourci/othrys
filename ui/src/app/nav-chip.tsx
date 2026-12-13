import { Button } from '#web-shared/ui/controls.tsx'
import { DisclosureChevron } from '#web-shared/ui/disclosure-chevron.tsx'
import { WaitingCount } from '#web-shared/ui/waiting-count.tsx'
import type { ReactNode } from 'react'

export function NavChip({
  label,
  waiting,
  reveal,
}: {
  label: ReactNode
  waiting: number
  reveal(): void
}) {
  return (
    <header className="topbar-chip fixed top-0 left-3 z-70 flex h-bar-height items-center pt-safe-top" aria-label="Othrys navigation">
      <Button
        variant="surface"
        className="nav-chip gap-1.75 rounded-full border-gold-line bg-gold-wash px-2.5 py-1"
        aria-label="Show the nav"
        onClick={reveal}
      >
        {label}
        <WaitingCount count={waiting} />
        <DisclosureChevron expanded={false} />
      </Button>
    </header>
  )
}
