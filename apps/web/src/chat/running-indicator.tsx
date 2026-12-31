import type { CardStatus } from '#tasks/card-status.ts'
import { statusColor } from '#web-tasks/status-color.ts'
import type { TitanState } from '#store/model.ts'
import { knownCards } from '#tasks/select.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import type { QueuedUpdate } from '#titan/wakes.ts'
import { Chip } from '#web-shared/ui/chip.tsx'
import { LiveLabel } from '#web-shared/ui/live-label.tsx'
import { Tooltip,TooltipPanel,TooltipSection } from '#web-shared/ui/tooltip.tsx'
import { useEffect,useState,type ReactNode } from 'react'
import { clock } from '#web-shared/time.ts'
import { duration } from './chat.ts'
import { WorkingDots } from './streaming.tsx'

export function Running({
  since,
  running,
  label,
  status,
  statusName: labelName,
  reading,
  waiting,
  state,
  children,
}: {
  since: string | null
  running: boolean
  label?: string
  status: CardStatus
  statusName?: string
  reading: QueuedUpdate[]
  waiting: QueuedUpdate[]
  state: TitanState
  children?: ReactNode
}) {
  const [
    now,
    setNow,
  ] = useState(() => Date.now())
  useEffect(
    () => {
      if (!running || !since) {
        return
      }

      setNow(Date.now())
      const timer = setInterval(
        () => setNow(Date.now()),
        1000,
      )

      return () => clearInterval(timer)
    },
    [
      running,
      since,
    ],
  )

  const words = queueWords({
    reading: reading.length,
    waiting: waiting.length,
    tasks: new Set(reading.map(update => update.card).filter(card => card !== TITAN_CARD)).size,
  })
  const cards = knownCards({ state })
  const color = statusColor({ status })
  const queueCount = `+${reading.length + waiting.length}`

  if (!label && !words) {
    return null
  }

  return (
    <Tooltip
      asChild
      content={running && since ? `Started ${clock({
        at: since,
        seconds: true,
      })}` : undefined}
    >
      <div
        className="chat-running absolute bottom-1.5 left-4 z-3 flex max-w-running min-w-0 flex-nowrap items-center gap-2 overflow-hidden rounded-card bg-surface py-0.5 pr-2 pl-0 text-meta whitespace-nowrap text-muted tabular-nums in-[.chat-frame]:static in-[.chat-frame]:mx-(--chat-inset) in-[.chat-frame]:max-w-running-chat in-[.chat-frame]:flex-none in-[.chat-frame]:bg-(--chat-ground) in-[.chat-frame]:px-0 in-[.chat-frame]:py-1 [&_.working-dots_i]:size-1.25"
      >
        <span
          className={`chat-running-status ${color} inline-flex max-w-full min-w-0 flex-1 flex-nowrap items-center gap-1 overflow-hidden [&>*]:min-w-0 [&>*]:truncate [&>.action-bubble]:flex-initial [&>.working-animation]:shrink-0 [&>.working-time]:shrink-0 max-phone:[&>:not(.working-animation,.working-time)]:px-1.5`}
        >
          {running && <span className={`working-animation inline-flex ${color}`}><WorkingDots /></span>}
          {running && since && (
            <span className="working-time" aria-hidden="true">{duration({
              ms: Math.max(
                0,
                now - Date.parse(since),
              ),
            })}
            </span>
          )}
          {label && (
            <Chip
              className="chat-status-label shrink-0 text-inherit!"
              role="status"
              aria-label={labelName}
              data-status={label}
            >{label}
            </Chip>
          )}
          {children}
          {words && (
            <Tooltip
              asChild
              content={(
                <TooltipPanel>
                  {[
                    {
                      label: 'Reading',
                      updates: reading,
                    },
                    {
                      label: 'Waiting',
                      updates: waiting,
                    },
                  ].filter(group => group.updates.length).map(group => (
                    <TooltipSection key={group.label}>
                      <strong>{group.label} {group.updates.length} {group.updates.length === 1 ? 'update' : 'updates'}</strong>
                      {group.updates.map(update => (
                        <span key={update.seq}>
                          {cards[update.card]?.title ?? 'Titan'} · {update.kind ?? 'update'}
                        </span>
                      ))}
                    </TooltipSection>
                  ))}
                </TooltipPanel>
              )}
            >
              <Chip className="queue-count shrink-0" tabIndex={0}>
                <span className="max-phone:sr-only">
                  <LiveLabel
                    value={words}
                    keyOf={({ value }) => value}
                    render={({ value }) => value}
                  />
                </span>
                <span className="hidden max-phone:inline" aria-hidden="true">{queueCount}</span>
              </Chip>
            </Tooltip>
          )}
        </span>
      </div>
    </Tooltip>
  )
}

function queueWords({
  reading,
  waiting,
  tasks,
}: {
  reading: number
  waiting: number
  tasks: number
}): string | null {
  const count = waiting > 0 ? `+${waiting} waiting` : null
  const read = `Reading ${reading} ${reading === 1 ? 'update' : 'updates'}${tasks > 1 ? ` across ${tasks} tasks` : ''}`

  if (reading > 0 && waiting > 0) {
    return `${read} · ${count}`
  }

  if (reading > 0) {
    return read
  }

  if (waiting > 0) {
    return count
  }

  return null
}
