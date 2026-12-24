import { ChipButton } from '#web-shared/ui/chip.tsx'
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
      <ChipButton
        look="selected"
        className="nav-chip"
        aria-label="Show the nav"
        onClick={reveal}
      >
        {label}
        <WaitingCount count={waiting} />
        <DisclosureChevron expanded={false} />
      </ChipButton>
    </header>
  )
}
