import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { Button } from '#web-shared/ui/controls.tsx'

const UNDER_THE_MOUSE = 'opacity-0 focus-visible:opacity-100 group-[:hover:not(:has(button:not([data-new]):hover))]/spot:opacity-100'

// Names a spot of the calendar and makes it reachable by keyboard; the spot itself takes the press.
export function SpotButton({
  label,
  className,
}: {
  label: string
  className: string
}) {
  return (
    <Button data-new aria-label={label} className={`min-h-0 gap-1 border-dashed border-control px-2 py-0.75 text-meta text-muted ${UNDER_THE_MOUSE} ${className}`}>
      <Icon name="plus" size={ICON_SIZE.badge} />
      New
    </Button>
  )
}
