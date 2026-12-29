import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import type { CalendarRun, ScheduleCalendar as CalendarEntries } from '#schedules/calendar.ts'
import type { ScheduleView } from '#schedules/schedules.service.ts'
import type { Command } from '#web-connection/connection.ts'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { ChipButton } from '#web-shared/ui/chip.tsx'
import { Button } from '#web-shared/ui/controls.tsx'
import { IconButton } from '#web-shared/ui/icon-button.tsx'
import { Segmented } from '#web-shared/ui/segmented.tsx'
import { menuPoint } from '#web-shared/ui/menu.tsx'
import { ErrorBanner } from '#web-shared/ui/status-message.tsx'
import { Tooltip } from '#web-shared/ui/tooltip.tsx'
import { clock, dayName, formatClockTime, localFields, nextWholeHour, wallPassed, WEEKDAYS, type WallMoment } from '#web-shared/time.ts'
import { useTouch } from '#web-shared/screen.ts'
import type { ScheduleTitan } from './editor.tsx'
import { DELETED, passes } from './filters.tsx'
import { repeatText } from './format.ts'
import { runLabel, runTone, type OpenTask } from './runs.tsx'
import { SpotButton } from './spot-button.tsx'
import { SpotMenu, type PressedSpot } from './spot-menu.tsx'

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
const USUAL_TIME = '09:00'
const CLOCK_WATCH_MS = 10_000
const LIT_UP = 'animate-lit-up motion-reduce:animate-none'
const FIRST_HOUR = 8
const wholeHour = ({ hour }: { hour: number }) => `${String(hour).padStart(
  2,
  '0',
)}:00`
const longDay = ({ date }: { date: string }) => noon({ date }).toLocaleDateString(
  undefined,
  {
    weekday: 'long',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  },
)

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
  lit,
  open,
  openTask,
}: {
  item: Item
  titans: ScheduleTitan[]
  timezone: string
  span: CalendarSpan
  lit: boolean
  open({
    id,
    at,
  }: {
    id: string
    at: string
  }): void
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
        className={`${lit ? LIT_UP : ''} ${span === 'day' ? 'max-w-full' : 'w-full'} min-w-0 justify-start gap-1.25 border-line px-1.5 py-0.5 text-left text-meta ${run ? `bg-transparent ${runTone({ run })}` : 'bg-raised'} ${span === 'week' ? 'flex-none flex-wrap max-phone:flex-nowrap' : ''} ${span === 'month' ? 'min-h-0 max-phone:hidden' : ''}`}
        onClick={event => {
          event.stopPropagation()

          if (taskId) {
            openTask({
              id: taskId,
              titan: schedule.titanId,
            })
          } else {
            open({
              id: entry.id,
              at,
            })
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
  near,
  lit,
  go,
  create,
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
  near?: WallMoment
  lit?: string
  go({ place }: { place: CalendarPlace }): void
  create({ start }: { start: WallMoment }): void
  open({
    id,
    at,
  }: {
    id: string
    at: string
  }): void
  openTask: OpenTask
}) {
  const [
    now,
    setNow,
  ] = useState(Date.now)
  const today = localFields({
    at: new Date(now).toISOString(),
    timezone,
  }).date
  const soonest = nextWholeHour({
    now,
    timezone,
  })
  const touch = useTouch()
  const nearby = useRef<HTMLDivElement>(null)
  const menuBefore = useRef<string>(undefined)
  const [
    menu,
    setMenu,
  ] = useState<PressedSpot>()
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

  useEffect(
    () => {
      const timer = setInterval(
        () => setNow(Date.now()),
        CLOCK_WATCH_MS,
      )

      return () => clearInterval(timer)
    },
    [],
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
      lit={span !== 'month' && item.entry.id === lit}
      open={open}
      openTask={openTask}
    />
  )

  const firstTime = ({ date }: { date: string }) => {
    if (date === soonest.date && date === today) {
      return soonest.time
    }

    return date > today ? USUAL_TIME : undefined
  }

  const openDay = ({ date }: { date: string }) => go({
    place: {
      span: 'day',
      date,
    },
  })

  const spotOf = ({
    date,
    time,
  }: {
    date: string
    time?: string
  }) => {
    const key = `${date} ${time}`

    const press = ({
      clientX,
      clientY,
      currentTarget,
    }: MouseEvent) => {
      if (!time) {
        if (span !== 'day') {
          openDay({ date })
        }
      } else if (!touch) {
        create({
          start: {
            date,
            time,
          },
        })
      } else if (menuBefore.current !== key) {
        setMenu({
          key,
          at: menuPoint({
            event: {
              clientX,
              clientY,
              currentTarget,
            },
          }),
          date,
          time,
        })
      }
    }

    return {
      name: time && `New schedule, ${longDay({ date })} at ${formatClockTime({ time })}`,
      look: menu?.key === key ? 'bg-gold-wash inset-ring inset-ring-gold-line' : 'hover:bg-hover',
      // The menu closes at the start of a press, so a second press on its spot only closes it.
      onPointerDownCapture: () => {
        menuBefore.current = menu?.key
      },
      onClick: press,
    }
  }

  const loaded = titanIds.every(id => entries[id])
  const firstHour = date === today ? Number(localFields({
    at: new Date(now).toISOString(),
    timezone,
  }).time.slice(
    0,
    2,
  )) : FIRST_HOUR
  const nearHour = near?.date === date ? Number(near.time.slice(
    0,
    2,
  )) : firstHour

  useLayoutEffect(
    () => {
      nearby.current?.scrollIntoView({ block: span === 'day' ? 'start' : 'nearest' })
    },
    [
      span,
      date,
      loaded,
    ],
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
            ) => {
              const time = wholeHour({ hour })
              const past = wallPassed({
                date,
                time,
                now,
                timezone,
              })
              const {
                name,
                look,
                ...spot
              } = spotOf({
                date,
                time: past ? undefined : time,
              })

              const items = (byDay.get(date) ?? []).filter(item => hourOf({ item }) === hour)
              const row = past ? '' : `cursor-pointer ${look}`

              return (
                <div
                  key={hour}
                  ref={hour === nearHour ? nearby : undefined}
                  role="listitem"
                  className={`group/spot grid min-h-10.5 grid-cols-hour items-center border-b border-line pr-4 last:border-0 ${row}`}
                  {...spot}
                >
                  <span className={`pl-4 text-meta text-muted ${past ? 'opacity-55' : ''}`}>{formatClockTime({ time })}</span>
                  <div className="flex min-w-0 flex-wrap items-center gap-1 py-1">
                    {items.map(item => drawn({ item }))}
                    {name && <SpotButton label={name} className={touch ? 'sr-only' : ''} />}
                  </div>
                </div>
              )
            },
          )}
        </div>
      ) : (
        <div className={`grid min-h-0 flex-1 grid-cols-7 overflow-y-auto ${span === 'week' ? 'auto-rows-auto max-phone:auto-rows-min max-phone:grid-cols-1' : 'auto-rows-fr'}`}>
          {days.map((
            day,
            index,
          ) => {
            const all = gathered({ items: byDay.get(day) ?? [] })
            const litDay = span === 'month' && all.some(item => item.entry.id === lit)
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

            const {
              name,
              look,
              ...spot
            } = spotOf({
              date: day,
              time: firstTime({ date: day }),
            })
            let place = span === 'week' ? 'self-stretch' : 'absolute top-1.25 right-1.25 bg-surface'

            if (touch) {
              place = 'sr-only'
            }

            return (
              <div
                key={day}
                ref={day === near?.date ? nearby : undefined}
                role="group"
                aria-label={day}
                className={`group/spot relative flex min-w-0 cursor-pointer flex-col gap-0.5 border-r border-b border-line p-1.25 nth-[7n]:border-r-0 ${look} ${span === 'week' ? 'max-phone:border-r-0 max-phone:px-4' : 'min-h-18 max-phone:items-center'} ${outside ? 'opacity-55' : ''} ${litDay ? LIT_UP : ''}`}
                {...spot}
              >
                <span className={`flex items-center gap-1.25 text-meta text-muted ${span === 'week' ? 'w-full' : ''}`}>
                  <Button
                    className={`size-5.5 min-h-0 rounded-full p-0 text-meta ${day === today ? 'bg-gold-fill text-gold-ink enabled:hover:bg-gold-fill enabled:hover:brightness-108' : ''}`}
                    aria-label={`Open ${longDay({ date: day })}`}
                    onClick={event => {
                      event.stopPropagation()
                      openDay({ date: day })
                    }}
                  >{Number(day.slice(8))}
                  </Button>
                  {(span === 'week' || index < WEEK) && (
                    <span className={span === 'month' ? 'max-phone:hidden' : ''}>{WEEKDAYS[noon({ date: day }).getUTCDay()]!.slice(
                      0,
                      3,
                    )}
                    </span>
                  )}
                  {name && touch && span === 'week' && (
                    <IconButton
                      className="-my-1 ml-auto"
                      icon="plus"
                      iconSize={ICON_SIZE.inline}
                      label={name}
                    />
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
                {name && !(touch && span === 'week') && <SpotButton label={name} className={place} />}
              </div>
            )
          })}
        </div>
      )}
      {menu && (
        <SpotMenu
          spot={menu}
          day={longDay(menu)}
          create={() => create({ start: menu })}
          openDay={span === 'day' ? undefined : () => openDay(menu)}
          close={() => setMenu(undefined)}
        />
      )}
    </>
  )
}
