import { WaitingCount } from '#web-shared/ui/waiting-count.tsx'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'

export function ProjectCounts({
  needsYou = 0,
  running = 0,
}: {
  needsYou?: number
  running?: number
}) {
  return (
    <span className="project-counts inline-flex shrink-0 items-center gap-1 text-meta whitespace-nowrap">
      <WaitingCount count={needsYou} />
      {running > 0 && <span className="running-count inline-flex shrink-0 items-center gap-1 text-meta whitespace-nowrap text-gold" aria-label={`${running} running`}><Icon name="play" size={ICON_SIZE.badge} /><span className="writing-horizontal">{running}</span></span>}
    </span>
  )
}

export function ProjectRowLabel({
  title,
  needsYou,
  running,
  cards,
}: {
  title: string
  needsYou?: number
  running?: number
  cards: number
}) {
  return (
    <>
      <span>{title}</span>
      <div className="flex items-center gap-2">
        <ProjectCounts needsYou={needsYou} running={running} />
        <span className="text-meta text-muted">{cards}</span>
      </div>
    </>
  )
}
