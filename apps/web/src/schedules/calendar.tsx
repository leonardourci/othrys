import { useEffect, useState, type ReactNode } from 'react'
import type { CalendarRun, ScheduleCalendar as CalendarEntries } from '#schedules/calendar.ts'
import type { ScheduleView } from '#schedules/schedules.service.ts'
import type { Command } from '#web-connection/connection.ts'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { ChipButton } from '#web-shared/ui/chip.tsx'
import { Button } from '#web-shared/ui/controls.tsx'
import { IconButton } from '#web-shared/ui/icon-button.tsx'
import { Segmented } from '#web-shared/ui/segmented.tsx'
import { ErrorBanner } from '#web-shared/ui/status-message.tsx'
import { Tooltip } from '#web-shared/ui/tooltip.tsx'
import { clock, dayName, formatClockTime, localFields, WEEKDAYS } from '#web-shared/time.ts'
import type { ScheduleTitan } from './editor.tsx'
import { DELETED, passes } from './filters.tsx'
import { repeatText } from './format.ts'
import { runLabel, runTone } from './runs.tsx'

type CalendarSpan = 'day' | 'week' | 'month'

export interface CalendarPlace {
  span: CalendarSpan
  date?: string
}

const SPANS = [
  {
    value: 'day',
    label: 'Day',
    icon: 'rows',
  },
  {
    value: 'week',
    label: 'Week',
    icon: 'columns',
  },
  {
    value: 'month',
    label: 'Month',
    icon: 'grid',
  },
]

const WEEK = 7
const DAY_MS = 24 * 60 * 60_000
const HOURS = 24
const SHOWN_IN_MONTH = 3
const DOTS = 4

type OpenTask = ({
  id,
  titan,
}: {
  id: string
  titan: string
}) => void

interface Item extends CalendarRun {
  entry: ScheduleView
  deleted: boolean
  runsThatDay: number
}

const noon = ({ date }: { date: string }) => new Date(`${date}T12:00:00Z`)
const isoDate = ({ day }: { day: Date }) => day.toISOString().slice(
  0,
  10,
)

function shift({
  date,
  days = 0,
  months = 0,
}: {
  date: string
  days?: number
  months?: number
}): string {
  const day = noon({ date })

  if (months) {
    day.setUTCMonth(
      day.getUTCMonth() + months,
      1,
    )
  }

  day.setUTCDate(day.getUTCDate() + days)

  return isoDate({ day })
}

const weekStart = ({ date }: { date: string }) => shift({
  date,
  days: -noon({ date }).getUTCDay(),
})
const monthStart = ({ date }: { date: string }) => `${date.slice(
  0,
  8,
)}01`

function daysOf({
  span,
  date,
}: {
  span: CalendarSpan
  date: string
}): string[] {
  const from = {
    day: date,
    week: weekStart({ date }),
    month: weekStart({ date: monthStart({ date }) }),
  }[span]
  const end = weekStart({
    date: shift({
      date,
      months: 1,
      days: -1,
    }),
  })
  const count = {
    day: 1,
    week: WEEK,
    month: (noon({ date: end }).getTime() - noon({ date: from }).getTime()) / DAY_MS + WEEK,
  }[span]

  return Array.from(
    { length: count },
    (
      _,
      index,
    ) => shift({
      date: from,
      days: index,
    }),
  )
}

function heading({
  span,
  date,
  timezone,
}: {
  span: CalendarSpan
  date: string
  timezone: string
}): string {
  const short = ({ date }: { date: string }) => noon({ date }).toLocaleDateString(
    undefined,
    {
      month: 'short',
      day: 'numeric',
      timeZone: 'UTC',
    },
  )

  switch (span) {
    case 'day': return dayName({
      date,
      timezone,
    })
    case 'week': {
      const from = weekStart({ date })

      return `${short({ date: from })} – ${short({
        date: shift({
          date: from,
          days: WEEK - 1,
        }),
      })}`
    }
    case 'month': return noon({ date }).toLocaleDateString(
      undefined,
      {
        month: 'long',
        year: 'numeric',
        timeZone: 'UTC',
      },
    )
  }
}

// In a week or a month, a schedule that runs every few hours stands once in a day.
function gathered({ items }: { items: Item[] }): Item[] {
  const seen = new Map<string, Item>()
  const kept: Item[] = []

  for (const item of items) {
    const interval = item.entry.schedule?.when.kind === 'interval' && !item.run
    const first = seen.get(item.entry.id)

    if (interval && first) {
      first.runsThatDay++
    } else {
      kept.push(item)

      if (interval) {
        seen.set(
          item.entry.id,
          item,
        )
      }
    }
  }

  return kept
}

function CalendarItem({
  item,
  titans,
  timezone,
  span,
  open,
  openTask,
}: {
  item: Item
  titans: ScheduleTitan[]
  timezone: string
  span: CalendarSpan
  open({ id }: { id: string }): void
  openTask: OpenTask
}) {
  const {
    entry,
    run,
    at,
    runsThatDay,
    deleted,
  } = item
  const { schedule } = entry

  if (!schedule) {
    return null
  }

  const titan = titans.find(titan => titan.id === schedule.titanId)
  const icon = schedule.action.kind === 'worker' ? 'agent' : titan?.icon ?? 'titan'
  const time = runsThatDay > 1 ? repeatText({ when: schedule.when }) : clock({
    at,
    timezone,
  })
  const outcome = run && runLabel({
    run,
    titanName: titan?.name ?? schedule.titanId,
  })
  const label = [
    schedule.title,
    time,
    outcome,
  ].filter(Boolean).join(' · ')
  const taskId = run?.taskId

  return (
    <Tooltip asChild content={label}>
      <Button
        aria-label={label}
        disabled={deleted && !taskId}
        data-run={run ? run.status : 'expected'}
        className={`w-full min-w-0 justify-start gap-1.25 border-line px-1.5 py-0.5 text-left text-meta ${run ? `bg-transparent ${runTone({ run })}` : 'bg-raised'} ${span === 'week' ? 'flex-wrap max-phone:flex-nowrap' : ''} ${span === 'month' ? 'min-h-0 max-phone:hidden' : ''}`}
        onClick={event => {
          event.stopPropagation()

          if (taskId) {
            openTask({
              id: taskId,
              titan: schedule.titanId,
            })
          } else {
            open({ id: entry.id })
          }
        }}
      >
        {span !== 'month' && <Icon name={icon} size={ICON_SIZE.badge} />}
        <span className="flex-none">{time}</span>
        <span className={span === 'week' ? 'w-full wrap-anywhere max-phone:w-auto max-phone:truncate' : 'truncate'}>{schedule.title}</span>
      </Button>
    </Tooltip>
  )
}

export function ScheduleCalendar({
  titans,
  filters,
  filter,
  timezone,
  commandFor,
  connected,
  changes,
  place,
  go,
  open,
  openTask,
}: {
  titans: ScheduleTitan[]
  filters: string[]
  filter: ReactNode
  timezone: string
  commandFor({ id }: { id: string }): Command
  connected: boolean
  // Read again when a schedule or its latest run changes.
  changes: ScheduleView[]
  place: CalendarPlace
  go({ place }: { place: CalendarPlace }): void
  open({ id }: { id: string }): void
  openTask: OpenTask
}) {
  const today = localFields({
    at: new Date().toISOString(),
    timezone,
  }).date
  const {
    span,
    date = today,
  } = place
  const [
    entries,
    setEntries,
  ] = useState<Record<string, CalendarEntries>>({})
  const [
    error,
    setError,
  ] = useState('')
  const days = daysOf({
    span,
    date,
  })
  const from = days[0] ?? date
  const titanIds = titans.map(titan => titan.id)

  useEffect(
    () => {
      if (!connected) {
        return
      }

      let current = true

      const read = async ({ id }: { id: string }) => {
        try {
          const receipt = await commandFor({ id })({
            name: 'schedule',
            args: [
              '--from',
              from,
              '--days',
              String(days.length),
            ],
          })

          if (current) {
            setEntries(shown => ({
              ...shown,
              [id]: receipt.calendar as CalendarEntries,
            }))
          }
        } catch (failure) {
          if (current) {
            setError((failure as Error).message)
          }
        }
      }

      setError('')

      for (const id of titanIds) {
        void read({ id })
      }

      return () => {
        current = false
      }
    },
    [
      from,
      days.length,
      titanIds.join(' '),
      connected,
      changes,
    ],
  )

  const byDay = new Map<string, Item[]>()
  const oneOfEachEntry = new Map(titanIds.flatMap(id => entries[id] ?? []).map(item => [
    item.entry.id,
    item,
  ]))
  const items = [...oneOfEachEntry.values()].filter(({
    entry,
    deleted,
  }) => (!deleted || filters.includes(DELETED)) && passes({
    entry,
    filters,
    titans,
  })).flatMap(({
    entry,
    deleted,
    runs,
  }) => runs.map(run => ({
    ...run,
    entry,
    deleted,
    runsThatDay: 1,
  })))
    .sort((
      left,
      right,
    ) => left.at.localeCompare(right.at))

  for (const item of items) {
    const { date } = localFields({
      at: item.at,
      timezone,
    })
    byDay.set(
      date,
      [
        ...byDay.get(date) ?? [],
        item,
      ],
    )
  }

  const move = ({ by }: { by: -1 | 1 }) => go({
    place: {
      span,
      date: shift({
        date,
        ...{
          day: { days: by },
          week: { days: by * WEEK },
          month: { months: by },
        }[span],
      }),
    },
  })
  const drawn = ({ item }: { item: Item }) => (
    <CalendarItem
      key={`${item.entry.id}:${item.at}`}
      item={item}
      titans={titans}
      timezone={timezone}
      span={span}
      open={open}
      openTask={openTask}
    />
  )
  const hourOf = ({ item }: { item: Item }) => Number(localFields({
    at: item.at,
    timezone,
  }).time.slice(
    0,
    2,
  ))

  return (
    <>
      <div className="flex flex-wrap items-center gap-1 border-b border-line px-3 py-2">
        <IconButton icon="chevron_left" label="Earlier" onClick={() => move({ by: -1 })} />
        <IconButton icon="chevron_right" label="Later" onClick={() => move({ by: 1 })} />
        <h3 aria-live="polite" className="font-medium first-letter:uppercase">{heading({
          span,
          date,
          timezone,
        })}
        </h3>
        <ChipButton className="ml-2" onClick={() => go({ place: { span } })}>Today</ChipButton>
        <span className="ml-auto flex items-center gap-2 max-phone:ml-0 max-phone:w-full">
          <Segmented
            chips
            label="Days shown"
            value={span}
            options={SPANS}
            onChange={({ value }) => go({
              place: {
                ...place,
                span: value as CalendarSpan,
              },
            })}
          />
          <span className="max-phone:ml-auto">{filter}</span>
        </span>
      </div>
      {error && <div className="px-4 pt-2"><ErrorBanner role="alert">{error}</ErrorBanner></div>}
      {span === 'day' ? (
        <div className="min-h-0 flex-1 overflow-y-auto" role="list" aria-label="Hours">
          {Array.from(
            { length: HOURS },
            (
              _,
              hour,
            ) => (
              <div key={hour} role="listitem" className="grid min-h-9 grid-cols-hour items-center border-b border-line pr-4 last:border-0">
                <span className="pl-4 text-meta text-muted">{formatClockTime({
                  time: `${String(hour).padStart(
                    2,
                    '0',
                  )}:00`,
                })}
                </span>
                <div className="flex flex-col gap-1 py-1">{(byDay.get(date) ?? []).filter(item => hourOf({ item }) === hour).map(item => drawn({ item }))}</div>
              </div>
            ),
          )}
        </div>
      ) : (
        <div className={`grid min-h-0 flex-1 auto-rows-fr grid-cols-7 overflow-y-auto ${span === 'week' ? 'max-phone:auto-rows-min max-phone:grid-cols-1' : ''}`}>
          {days.map((
            day,
            index,
          ) => {
            const all = gathered({ items: byDay.get(day) ?? [] })
            const crowded = span === 'month' && all.length > SHOWN_IN_MONTH
            const shown = crowded ? all.slice(
              0,
              SHOWN_IN_MONTH - 1,
            ) : all
            const outside = span === 'month' && day.slice(
              0,
              7,
            ) !== date.slice(
              0,
              7,
            )

            return (
              <div
                key={day}
                role="group"
                aria-label={day}
                className={`flex min-h-18 min-w-0 cursor-pointer flex-col gap-0.5 border-r border-b border-line p-1.25 hover:bg-hover nth-[7n]:border-r-0 ${span === 'week' ? 'max-phone:min-h-0 max-phone:border-r-0 max-phone:px-4' : 'max-phone:items-center'} ${outside ? 'opacity-55' : ''}`}
                onClick={() => go({
                  place: {
                    span: 'day',
                    date: day,
                  },
                })}
              >
                <span className="flex items-center gap-1.25 text-meta text-muted">
                  <span className={`inline-flex size-5.5 items-center justify-center rounded-full ${day === today ? 'bg-gold-fill text-gold-ink' : ''}`}>{Number(day.slice(8))}</span>
                  {(span === 'week' || index < WEEK) && (
                    <span className={span === 'month' ? 'max-phone:hidden' : ''}>{WEEKDAYS[noon({ date: day }).getUTCDay()]!.slice(
                      0,
                      3,
                    )}
                    </span>
                  )}
                </span>
                {shown.map(item => drawn({ item }))}
                {all.length > shown.length && <span className="text-meta text-muted max-phone:hidden">{all.length - shown.length} more</span>}
                {span === 'month' && (
                  <span aria-hidden="true" className="hidden gap-0.5 max-phone:flex">{all.slice(
                    0,
                    DOTS,
                  ).map(item => <span key={`${item.entry.id}:${item.at}`} className="size-1.25 rounded-full bg-gold" />)}
                  </span>
                )}
              </div>
            )
          })}
        </div>
      )}
    </>
  )
}
