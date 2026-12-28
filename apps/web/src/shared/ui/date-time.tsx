import { useEffect, useRef, useState, type ComponentProps } from 'react'
import { formatClockTime, parseClockTime } from '#web-shared/time.ts'
import { Button, Input } from './controls.tsx'
import { IconButton } from './icon-button.tsx'
import { Popover } from './popover.tsx'

const WEEK = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
]

function isoDay({ day }: { day: Date }) {
  return day.toISOString().slice(
    0,
    10,
  )
}

function Calendar({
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
    <div className="w-64 p-2">
      <div className="flex items-center justify-between gap-2 pb-2">
        <IconButton icon="chevron_left" label="Previous month" onClick={() => move({ months: -1 })} />
        <span aria-live="polite">{heading}</span>
        <IconButton icon="chevron_right" label="Next month" onClick={() => move({ months: 1 })} />
      </div>
      <div className="grid grid-cols-7 gap-0.5" role="group" aria-label="Calendar">
        {WEEK.map(day => (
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

function DateTrigger({ ...props }: ComponentProps<typeof Button>) {
  return <Button {...props} variant="surface" className="h-9.5 px-2.25 py-1.75" />
}

export function DateField({
  value,
  timezone,
  change,
}: {
  value: string
  timezone: string
  change({ value }: { value: string }): void
}) {
  const date = new Date(`${value}T12:00:00Z`)
  const label = Number.isFinite(date.getTime()) ? date.toLocaleDateString(
    undefined,
    {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      timeZone: 'UTC',
    },
  ) : 'Choose date'

  return (
    <Popover
      label={`Date in ${timezone}`}
      as={DateTrigger}
      trigger={label}
      below
    >
      {({ close }) => (
        <Calendar
          value={value}
          change={({ value }) => {
            change({ value })
            close()
          }}
        />
      )}
    </Popover>
  )
}

export function TimeField({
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
      className="h-9.5 w-28 tabular-nums"
      aria-label={`Time in ${timezone}`}
      value={draft}
      onFocus={() => {
        editing.current = true
      }}
      onChange={event => {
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
