import type { RefObject } from 'react'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { Button } from '#web-shared/ui/controls.tsx'
import { ContextMenu } from '#web-shared/ui/menu.tsx'
import { formatClockTime } from '#web-shared/time.ts'

export interface PressedSpot {
  key: string
  date: string
  time: string
}

export function SpotMenu({
  spot,
  opener,
  day,
  create,
  openDay,
  close,
}: {
  spot: PressedSpot
  opener: RefObject<HTMLElement | null>
  day: string
  create(): void
  openDay?(): void
  close(): void
}) {
  return (
    <ContextMenu
      label={day}
      anchor={opener}
      opener={opener}
      close={close}
    >
      <p className="px-2.5 pt-1.75 pb-1 text-meta text-muted">{day}</p>
      <Button role="menuitem" onClick={create}>
        <Icon name="plus" size={ICON_SIZE.inline} />
        New schedule
        <span className="ml-auto pl-4.5 text-meta text-muted">{formatClockTime(spot)}</span>
      </Button>
      {openDay && (
        <Button role="menuitem" onClick={openDay}>
          <Icon name="calendar" size={ICON_SIZE.inline} />
          Open day
        </Button>
      )}
    </ContextMenu>
  )
}
