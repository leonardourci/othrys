import type { Drawing } from '#drawings/model.ts'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { Button } from '#web-shared/ui/controls.tsx'
import { relativeTime } from '#web-tasks/brief.ts'
import { shownScheme } from './drawing-bar.tsx'
import { DrawingPage } from './drawing-page.tsx'

export function DrawingTile({
  drawing,
  address,
  now,
  open,
}: {
  drawing: Drawing
  address?: string
  now: number
  open(): void
}) {
  const newest = drawing.versions.at(-1)!
  const shown = `Version ${newest.number} · ${relativeTime({
    at: newest.at,
    now,
  })}`

  return (
    <Button
      variant="surface"
      className="w-full justify-start gap-2.5 rounded-lg p-1.75 text-left"
      aria-label={`Open drawing ${drawing.title}`}
      onClick={open}
    >
      <span aria-hidden="true" className="pointer-events-none relative h-drawing-tile-height w-drawing-tile flex-none overflow-hidden rounded-sm border border-line">
        {address && (
          <DrawingPage
            base={{ scheme: newest.onlyIn ?? shownScheme() }}
            still
            title={drawing.title}
            address={address}
            className="absolute top-0 left-0 h-drawing-tile-page-height w-drawing-tile-page origin-top-left scale-drawing-tile"
          />
        )}
      </span>
      <span className="flex min-w-0 flex-col gap-0.5">
        <b className="wrap-anywhere">{drawing.title}</b>
        <span className="text-meta text-muted">{shown}</span>
      </span>
      <span className="ml-auto text-muted"><Icon name="chevron_right" size={ICON_SIZE.inline} /></span>
    </Button>
  )
}
