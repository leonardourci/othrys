import type { ComputerUse } from '#computer/model.ts'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { Button } from '#web-shared/ui/controls.tsx'
import { AppIcon } from './app-icon.tsx'
import { inWords } from './words.ts'

// On a card: what its agent does with the computer, and the way to watch it.
export function ComputerRow({
  use,
  open,
}: {
  use: ComputerUse
  open(): void
}) {
  return (
    <Button
      className="-mx-1 w-full justify-start gap-2 px-1 text-left"
      aria-label={`Watch ${use.app ?? 'the computer'}`}
      onClick={open}
    >
      <AppIcon use={use} />
      <span className="min-w-0 flex-1 truncate">{inWords({ use })}</span>
      <Icon name="chevron_right" size={ICON_SIZE.inline} />
    </Button>
  )
}
