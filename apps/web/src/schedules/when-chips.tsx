import type { Schedule } from '#schedules/model.ts'
import { MOST_HOURS } from '#schedules/names.ts'
import { Input } from '#web-shared/ui/controls.tsx'
import { AddChip } from '#web-shared/ui/chip.tsx'
import { ChipOptions, ChipPicker } from '#web-shared/ui/chip-picker.tsx'
import { Calendar, TimeList } from '#web-shared/ui/date-time.tsx'
import { dayName, formatClockTime, localFields, WEEKDAYS } from '#web-shared/time.ts'
import { daysText, intervalText } from './format.ts'

const EVERY_DAY = WEEKDAYS.map((
  _,
  day,
) => day)
const ADDED_TIME = '11:00'

export interface Slot {
  days: number[]
  time: string
}

export interface WhenDraft {
  repeat: 'once' | 'days' | 'interval'
  date: string
  time: string
  hours: string
  slots: Slot[]
}

export function draftOf({
  when,
  timezone,
  start,
}: {
  when?: Schedule['when']
  timezone: string
  start: {
    date: string
    time: string
  }
}): WhenDraft {
  const fresh: WhenDraft = {
    repeat: 'once',
    ...start,
    hours: '1',
    slots: [
      {
        days: EVERY_DAY,
        time: start.time,
      },
    ],
  }

  switch (when?.kind) {
    case undefined: return fresh
    case 'once': return {
      ...fresh,
      ...localFields({
        at: when.at,
        timezone,
      }),
    }
    case 'interval': return {
      ...fresh,
      ...localFields({
        at: when.firstAt,
        timezone,
      }),
      repeat: 'interval',
      hours: String(when.hours),
    }
    case 'daily': return {
      ...fresh,
      repeat: 'days',
      date: when.firstDate,
      slots: [
        {
          days: EVERY_DAY,
          time: when.time,
        },
      ],
    }
    case 'weekdays': return {
      ...fresh,
      repeat: 'days',
      date: when.firstDate,
      slots: [
        {
          days: when.days,
          time: when.time,
        },
        ...when.also ?? [],
      ],
    }
  }
}

// What the server's preview takes, in the computer's own date and time.
export function previewOf({ draft }: { draft: WhenDraft }) {
  const {
    repeat,
    date,
    time,
    hours,
    slots,
  } = draft

  if (repeat === 'once') {
    return {
      kind: 'once',
      date,
      time,
    }
  }

  if (repeat === 'interval') {
    return {
      kind: 'interval',
      date,
      time,
      hours: Number(hours),
    }
  }

  const [
    first,
    ...also
  ] = slots
  const everyDay = !also.length && first!.days.length === WEEKDAYS.length

  if (everyDay) {
    return {
      kind: 'daily',
      date,
      time: first!.time,
    }
  }

  return {
    kind: 'weekdays',
    date,
    ...first!,
    ...also.length ? { also } : {},
  }
}

const atMost = ({ hours }: { hours: string }) =>
  Number(hours) > MOST_HOURS ? String(MOST_HOURS) : hours

function RepeatChip({
  draft,
  change,
}: {
  draft: WhenDraft
  change({ patch }: { patch: Partial<WhenDraft> }): void
}) {
  const hours = Number(draft.hours)
  const texts = {
    once: 'Once',
    days: 'Every',
    interval: intervalText({ hours }),
  }

  return (
    <ChipPicker label="Repeat" icon="repeat" text={texts[draft.repeat]}>
      {({ close }) => (
        <>
          <ChipOptions
            label="Repeat"
            chosen={[draft.repeat]}
            options={[
              {
                value: 'once',
                label: 'Once',
              },
              {
                value: 'days',
                label: 'Every chosen day',
              },
            ]}
            choose={({ value }) => {
              change({ patch: { repeat: value as WhenDraft['repeat'] } })
              close()
            }}
          />
          <label className={`flex items-center gap-2 rounded-md px-1.75 py-0.5 ${draft.repeat === 'interval' ? 'bg-gold-wash' : ''}`}>
            Every
            <Input
              aria-label="Hours between runs"
              className="w-12 text-center"
              inputMode="numeric"
              value={draft.hours}
              onFocus={event => event.target.select()}
              onChange={event => change({
                patch: {
                  repeat: 'interval',
                  hours: atMost({ hours: event.target.value }),
                },
              })}
              onKeyDown={event => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  change({ patch: { repeat: 'interval' } })
                  close()
                }
              }}
            />
            {hours === 1 ? 'hour' : 'hours'}
          </label>
        </>
      )}
    </ChipPicker>
  )
}

function SlotChip({
  slot,
  timezone,
  change,
  remove,
}: {
  slot: Slot
  timezone: string
  change({ slot }: { slot: Slot }): void
  remove?(): void
}) {
  const toggled = ({ day }: { day: number }) => {
    const days = slot.days.includes(day) ? slot.days.filter(chosen => chosen !== day) : [
      ...slot.days,
      day,
    ].sort()

    return days.length ? days : slot.days
  }

  return (
    <ChipPicker
      label="Days and time"
      icon="calendar"
      text={`${daysText({ days: slot.days })} ${formatClockTime({ time: slot.time })}`}
      remove={remove}
    >
      {({ close }) => (
        <div className="flex gap-1.25">
          <ChipOptions
            label="Days"
            chosen={slot.days.map(String)}
            options={WEEKDAYS.map((
              label,
              day,
            ) => ({
              value: String(day),
              label,
            }))}
            choose={({ value }) => change({
              slot: {
                ...slot,
                days: toggled({ day: Number(value) }),
              },
            })}
          />
          <TimeList
            value={slot.time}
            timezone={timezone}
            change={({
              value,
              done,
            }) => {
              change({
                slot: {
                  ...slot,
                  time: value,
                },
              })

              if (done) {
                close()
              }
            }}
          />
        </div>
      )}
    </ChipPicker>
  )
}

function StartChip({
  draft,
  timezone,
  change,
}: {
  draft: WhenDraft
  timezone: string
  change({ patch }: { patch: Partial<WhenDraft> }): void
}) {
  const time = formatClockTime({ time: draft.time })
  const day = dayName({
    date: draft.date,
    timezone,
  })
  const once = draft.repeat === 'once'

  return (
    <ChipPicker
      label={once ? 'Date and time' : 'First run'}
      icon={once ? 'calendar' : 'reminder'}
      text={once ? `${day} ${time}` : `from ${time}`}
    >
      {({ close }) => (
        <div className="flex gap-1.25">
          {once && (
            <Calendar
              value={draft.date}
              change={({ value }) => change({ patch: { date: value } })}
            />
          )}
          <TimeList
            value={draft.time}
            timezone={timezone}
            change={({
              value,
              done,
            }) => {
              change({ patch: { time: value } })

              if (done) {
                close()
              }
            }}
          />
        </div>
      )}
    </ChipPicker>
  )
}

export function WhenChips({
  draft,
  timezone,
  change,
}: {
  draft: WhenDraft
  timezone: string
  change({ patch }: { patch: Partial<WhenDraft> }): void
}) {
  const { slots } = draft

  return (
    <>
      <RepeatChip draft={draft} change={change} />
      {draft.repeat !== 'days' && (
        <StartChip draft={draft} timezone={timezone} change={change} />
      )}
      {draft.repeat === 'days' && slots.map((
        slot,
        index,
      ) => (
        <SlotChip
          key={index}
          slot={slot}
          timezone={timezone}
          change={({ slot }) => change({
            patch: {
              slots: slots.map((
                saved,
                at,
              ) => at === index ? slot : saved),
            },
          })}
          remove={slots.length > 1 ? () => change({
            patch: {
              slots: slots.filter((
                _,
                at,
              ) => at !== index),
            },
          }) : undefined}
        />
      ))}
      {draft.repeat === 'days' && (
        <AddChip
          aria-label="Add another time"
          title="Add another time"
          onClick={() => {
            const taken = slots.flatMap(slot => slot.days)
            const free = EVERY_DAY.filter(day => !taken.includes(day))
            change({
              patch: {
                slots: [
                  ...slots,
                  {
                    days: free.length ? free : EVERY_DAY,
                    time: ADDED_TIME,
                  },
                ],
              },
            })
          }}
        />
      )}
    </>
  )
}
