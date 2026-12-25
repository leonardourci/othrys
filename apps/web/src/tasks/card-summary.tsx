import type { ReactNode } from 'react'
import type { Card, SavedLabelColor } from '#tasks/model.ts'
import { Label } from '#web-shared/ui/label.tsx'
import { Icon } from '#web-shared/icons.tsx'
import { REST_DELAY, Tooltip } from '#web-shared/ui/tooltip.tsx'
import { harnessName } from '#web-agents/view.ts'
import type { ObservedStatus } from './observed-status.ts'
import { CardState } from './card-state.tsx'
import { CardTitle } from './card-title.tsx'
import { CardHeading } from './card-shell.tsx'
import { cardLaunchLevel, LevelBars } from '#web-accounts/level-bars.tsx'

export function cardTint({
  card,
  colors,
}: {
  card: Card
  colors?: SavedLabelColor[]
}) {
  const label = colors?.find(entry => entry.label === card.project)
    ?? colors?.find(entry => card.tags.includes(entry.label))

  return label?.color
}

export function TaskLabels({
  card,
  colors,
}: {
  card: Card
  colors?: SavedLabelColor[]
}) {
  const tags = card.tags.filter(tag => tag !== card.project)

  if (!tags.length) {
    return null
  }

  return (
    <div className="card-labels flex shrink-0 flex-wrap gap-1">
      {tags.map(tag => (
        <Label
          key={tag}
          label={tag}
          colors={colors}
          wrap
          compact
        />
      ))}
    </div>
  )
}

export function CardSummary({
  card,
  status,
  now,
  colors,
  progress,
  hasChildren,
  childrenOpen,
  toggleChildren,
  open,
  agentDetails,
  heading,
  expanded = false,
  tabIndex = -1,
}: {
  card: Card
  status: ObservedStatus
  now: number
  colors?: SavedLabelColor[]
  progress?: string
  hasChildren?: boolean
  childrenOpen?: boolean
  toggleChildren?(): void
  open?({ pointer }: { pointer: boolean }): void
  agentDetails?: ReactNode
  heading?: ReactNode
  expanded?: boolean
  tabIndex?: number
}) {
  const level = cardLaunchLevel({ card })
  const agentName = card.agent && harnessName({ provider: card.agent.provider })
  const agentLabel = level ? `${agentName}, level ${level}` : agentName
  const agent = card.agent && (
    <span className="card-agent ml-auto inline-flex items-center gap-1.25 text-muted" tabIndex={agentDetails ? 0 : undefined} aria-label={agentLabel}>
      {level && <LevelBars level={level} />}
      <Icon name={card.agent.provider} />
    </span>
  )

  return (
    <>
      <CardState
        card={card}
        status={status}
        now={now}
        tooltips={!!open}
        compact
        progress={progress}
      >
        {agentDetails ? (
          <Tooltip
            delay={REST_DELAY}
            under=".card"
            content={agentDetails}
            interactive
            label="Agent details"
          >{agent}
          </Tooltip>
        ) : agent}
      </CardState>
      <CardHeading
        title={card.title}
        hasChildren={hasChildren}
        childrenOpen={childrenOpen}
        toggleChildren={toggleChildren}
      >
        {heading ?? (
          <CardTitle
            title={card.title}
            expanded={expanded}
            open={open ?? (() => {})}
            data-card={card.id}
            tabIndex={tabIndex}
          />
        )}
      </CardHeading>
      <TaskLabels
        card={card}
        colors={colors}
      />
    </>
  )
}
