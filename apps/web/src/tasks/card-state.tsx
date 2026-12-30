import type { ReactNode } from 'react'
import { statusLabel } from '#tasks/card-status.ts'
import type { Card } from '#tasks/model.ts'
import { WorkingDots } from '#web-chat/streaming.tsx'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { REST_DELAY, Tooltip } from '#web-shared/ui/tooltip.tsx'
import { momentText } from '#web-shared/time.ts'
import { relativeTime } from './brief.ts'
import type { ObservedStatus } from './observed-status.ts'
import { statusColor } from './status-color.ts'

export const StateDot = ({ tone = '' }: { tone?: string }) => <i className={`size-1.75 shrink-0 rounded-full border border-current ${tone}`} aria-hidden="true" />

const PinMark = () => <span className="card-pin -my-1 inline-flex size-3.5 shrink-0 rotate-30 items-center justify-center overflow-visible text-gold" aria-hidden="true"><Icon name="pinned" size={ICON_SIZE.toolbar} /></span>

// The card and the Oracle's preview share it so their status never drifts apart.
function StatePill({
  status,
  cancelled,
  text,
  compact,
  pinned,
  progress,
  now,
  focusable = false,
}: {
  status: ObservedStatus
  cancelled: boolean
  text: string
  compact: boolean
  pinned: boolean
  progress?: string
  now: number
  focusable?: boolean
}) {
  const late = status.until !== undefined && status.until <= now
  const color = statusColor({
    status,
    cancelled,
  })
  const label = [
    text,
    status.reason,
    pinned && 'pinned',
  ].filter(Boolean).join(' · ')

  return (
    <span className={`agent-activity activity-${status.kind} flex max-w-full min-w-0 items-center overflow-hidden rounded-full bg-activity-fill py-0.5 text-meta font-bold whitespace-nowrap ${color} ${compact ? 'gap-1 px-1.25' : 'gap-1.5 px-1.75'}`} aria-label={label} tabIndex={focusable ? 0 : undefined}>
      {pinned && <PinMark />}
      {status.kind === 'working' && <WorkingDots />}
      {status.kind !== 'working' && !pinned && <StateDot />}
      <span className="activity-text flex min-w-0 whitespace-pre">
        <span className="shrink-0">{text}</span>
        {status.reason && <span className="min-w-0 truncate font-normal whitespace-pre">{` · ${status.reason}`}</span>}
        {status.until !== undefined && (
          <span className="shrink-0 font-normal tabular-nums">
            {`, ${late ? 'late ' : ''}${momentText({
              at: status.until,
              now,
            })}`}
          </span>
        )}
      </span>
      {progress && <span className="task-progress shrink-0 border-l border-current pl-1 tabular-nums">{progress}</span>}
    </span>
  )
}

export function CardState({
  card,
  progress,
  status,
  now,
  tooltips = false,
  compact = false,
  children,
}: {
  card: Card
  progress?: string
  status: ObservedStatus
  now: number
  // The card explains status and age in tooltips; a preview shows them plain, out of the Tab order.
  tooltips?: boolean
  compact?: boolean
  children?: ReactNode
}) {
  const text = statusLabel({
    status,
  })
  const at = status.at || card.updatedAt
  const created = card.createdAt
  const createdText = created ? `Created ${new Date(created).toLocaleString()}` : 'Creation time not recorded'
  const age = relativeTime({
    at,
    now,
    compact,
  })
  const pill = (
    <StatePill
      status={status}
      cancelled={status.kind === 'done' && card.outcome?.state === 'cancelled'}
      text={text}
      compact={compact}
      pinned={card.pinned === true}
      progress={progress}
      now={now}
      focusable={tooltips}
    />
  )
  const since = (
    <time className="card-since text-meta whitespace-nowrap text-muted" dateTime={at} tabIndex={tooltips ? 0 : undefined}>
      {age}
    </time>
  )

  return (
    <div className={`card-state flex min-h-5 min-w-0 items-center gap-y-1 text-meta [&>*]:shrink-0 [&>.tooltip-anchor:has(.agent-activity)]:shrink [&>.tooltip-anchor:has(.card-agent)]:ml-auto ${compact ? 'flex-nowrap gap-x-1.5 whitespace-nowrap' : 'flex-wrap gap-x-2'} ${tooltips ? 'touch:pr-7' : ''}`}>
      {tooltips ? <Tooltip delay={REST_DELAY} under=".card" content={status.details}>{pill}</Tooltip> : pill}
      {tooltips ? <Tooltip delay={REST_DELAY} under=".card" content={createdText}>{since}</Tooltip> : since}
      {children}
    </div>
  )
}
