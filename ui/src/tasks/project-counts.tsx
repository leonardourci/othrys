import { WaitingCount } from '#web-shared/ui/waiting-count.tsx'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'

export function ProjectCounts({
  asks = 0,
  running = 0,
}: {
  asks?: number
  running?: number
}) {
  return (
    <span className="project-counts inline-flex shrink-0 items-center gap-1 text-meta whitespace-nowrap">
      <WaitingCount count={asks} />
      {running > 0 && <span className="running-count inline-flex shrink-0 items-center gap-1 text-meta whitespace-nowrap text-gold" aria-label={`${running} running`}><Icon name="play" size={ICON_SIZE.badge} /><span className="writing-horizontal">{running}</span></span>}
    </span>
  )
}

export function ProjectRowLabel({
  title,
  asks,
  running,
  cards,
}: {
  title: string
  asks?: number
  running?: number
  cards: number
}) {
  return (
    <>
      <span>{title}</span>
      <span className="flex flex-none! items-center gap-2">
        <ProjectCounts asks={asks} running={running} />
        <span className="text-meta text-muted">{cards}</span>
      </span>
    </>
  )
}
