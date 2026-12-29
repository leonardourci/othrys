import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { formatClockTime, parseClockTime, WEEKDAYS } from '#web-shared/time.ts'
import { Button, Input } from './controls.tsx'
import { IconButton } from './icon-button.tsx'

function isoDay({ day }: { day: Date }) {
  return day.toISOString().slice(
    0,
    10,
  )
}

export function Calendar({
  value,
  change,
}: {
  value: string
  change({ value }: { value: string }): void
}) {
  const [
    month,
    setMonth,
  ] = useState(() => value.slice(
    0,
    7,
  ))
  const first = new Date(`${month}-01T12:00:00Z`)
  const heading = first.toLocaleDateString(
    undefined,
    {
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    },
  )
  const start = new Date(first)
  start.setUTCDate(1 - first.getUTCDay())
  const days = Array.from(
    { length: 42 },
    (
      _,
      index,
    ) => {
      const day = new Date(start)
      day.setUTCDate(start.getUTCDate() + index)

      return {
        value: isoDay({ day }),
        day: day.getUTCDate(),
        current: day.getUTCMonth() === first.getUTCMonth(),
      }
    },
  )

  const move = ({ months }: { months: number }) => {
    const next = new Date(first)
    next.setUTCMonth(next.getUTCMonth() + months)
    setMonth(isoDay({ day: next }).slice(
      0,
      7,
    ))
  }

  return (
    <div className="w-64 p-2 max-phone:w-57 max-phone:px-1">
      <div className="flex items-center justify-between gap-2 pb-2">
        <IconButton icon="chevron_left" label="Previous month" onClick={() => move({ months: -1 })} />
        <span aria-live="polite">{heading}</span>
        <IconButton icon="chevron_right" label="Next month" onClick={() => move({ months: 1 })} />
      </div>
      <div className="grid grid-cols-7 gap-0.5" role="group" aria-label="Calendar">
        {WEEKDAYS.map(day => (
          <span key={day} className="py-1 text-center text-meta text-muted" aria-hidden="true">{day.slice(
            0,
            1,
          )}
          </span>
        ))}
        {days.map(day => (
          <Button
            key={day.value}
            aria-label={day.value}
            aria-pressed={day.value === value}
            variant={day.value === value ? 'primary' : 'quiet'}
            className={day.current ? '' : 'text-muted'}
            onClick={() => change({ value: day.value })}
          >{day.day}
          </Button>
        ))}
      </div>
    </div>
  )
}

function TimeField({
  value,
  timezone,
  change,
  commit,
}: {
  value: string
  timezone: string
  change({ value }: { value: string }): void
  commit?(): void
}) {
  const [
    draft,
    setDraft,
  ] = useState(() => formatClockTime({ time: value }))
  const editing = useRef(false)
  useEffect(
    () => {
      if (!editing.current && value) {
        setDraft(formatClockTime({ time: value }))
      }
    },
    [value],
  )

  return (
    <Input
      className="h-9.5 w-full tabular-nums"
      aria-label={`Time in ${timezone}`}
      value={draft}
      onChange={event => {
        editing.current = true
        setDraft(event.target.value)
        change({ value: parseClockTime({ text: event.target.value }) ?? '' })
      }}
      onBlur={() => {
        editing.current = false
        const parsed = parseClockTime({ text: draft })

        if (parsed) {
          setDraft(formatClockTime({ time: parsed }))
        }

        commit?.()
      }}
      onKeyDown={event => {
        if (event.key === 'Enter') {
          event.currentTarget.blur()
        }
      }}
    />
  )
}

const QUARTER_MINUTES = 15
const DAY_QUARTERS = 24 * 60 / QUARTER_MINUTES
const twoDigits = ({ value }: { value: number }) => String(value).padStart(
  2,
  '0',
)
const QUARTERS = Array.from(
  { length: DAY_QUARTERS },
  (
    _,
    index,
  ) => {
    const minutes = index * QUARTER_MINUTES

    return `${twoDigits({ value: Math.floor(minutes / 60) })}:${twoDigits({ value: minutes % 60 })}`
  },
)

export function TimeList({
  value,
  timezone,
  change,
}: {
  value: string
  timezone: string
  // done: picked from the list, not still being typed.
  change({
    value,
    done,
  }: {
    value: string
    done: boolean
  }): void
}) {
  const list = useRef<HTMLDivElement>(null)
  const times = QUARTERS.includes(value) || !value ? QUARTERS : [
    ...QUARTERS,
    value,
  ].sort()

  useLayoutEffect(
    () => {
      const element = list.current
      const chosen = element?.querySelector<HTMLElement>('[aria-selected=true]')

      if (element && chosen) {
        element.scrollTop = chosen.offsetTop - (element.clientHeight - chosen.offsetHeight) / 2
      }
    },
    [value],
  )

  return (
    <div className="flex w-32 flex-col gap-1.25 max-phone:w-24">
      <TimeField
        value={value}
        timezone={timezone}
        change={({ value }) => {
          if (value) {
            change({
              value,
              done: false,
            })
          }
        }}
      />
      <div
        ref={list}
        role="listbox"
        aria-label="Time"
        className="relative h-52 overflow-y-auto overscroll-contain"
      >
        {times.map(time => (
          <Button
            key={time}
            variant="menu-choice"
            role="option"
            aria-selected={time === value}
            className="w-full tabular-nums enabled:hover:bg-hover aria-selected:bg-gold-wash"
            onClick={() => change({
              value: time,
              done: true,
            })}
          >{formatClockTime({ time })}
          </Button>
        ))}
      </div>
    </div>
  )
}
