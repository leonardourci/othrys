import { useDisclosure } from '#web-shared/ui/disclosure.ts'
import type { Schedule } from '#schedules/model.ts'
import { useState } from 'react'
import { MOST_HOURS } from '#schedules/names.ts'
import { Input } from '#web-shared/ui/controls.tsx'
import { AddChip } from '#web-shared/ui/chip.tsx'
import { ChipOptions, ChipPicker } from '#web-shared/ui/chip-picker.tsx'
import { IconButton } from '#web-shared/ui/icon-button.tsx'
import { Tooltip } from '#web-shared/ui/tooltip.tsx'
import { Calendar, TimeList } from '#web-shared/ui/date-time.tsx'
import { dayName, formatClockTime, localFields, nextDay, wallPassed, WEEKDAYS, type WallMoment } from '#web-shared/time.ts'
import { dayIntervalText, daysText, intervalText } from './format.ts'

const EVERY_DAY = WEEKDAYS.map((
  _,
  day,
) => day)
const ADDED_TIME = '11:00'
const USUAL_HOURS = '6'
const CHOSEN_DAYS = 'Every chosen day'
const LONGER = `For more than ${MOST_HOURS} hours, use “${CHOSEN_DAYS}”. With all days chosen, it runs once a day.`

interface Slot {
  days: number[]
  time: string
}

const everyDay = ({ slots }: { slots: Slot[] }) =>
  slots.length === 1 && slots[0]!.days.length === WEEKDAYS.length

export interface WhenDraft {
  repeat: 'once' | 'days' | 'interval' | 'every-days'
  date: string
  time: string
  hours: string
  dayInterval: string
  slots: Slot[]
}

interface WhenChipsProps {
  draft: WhenDraft
  start?: WallMoment
  timezone: string
  change({ patch }: { patch: Partial<WhenDraft> }): void
  // The owner is done with one change: a panel closed, or a time was added or removed.
  commit(): void
}

export function draftOf({
  when,
  timezone,
  start,
}: {
  when?: Schedule['when']
  timezone: string
  start: WallMoment
}): WhenDraft {
  const startingAt = ({
    date,
    time,
  }: {
    date: string
    time: string
  }): WhenDraft => ({
    repeat: 'once',
    date,
    time,
    hours: USUAL_HOURS,
    dayInterval: '3',
    slots: [
      {
        days: EVERY_DAY,
        time,
      },
    ],
  })

  switch (when?.kind) {
    case undefined: return startingAt(start)
    case 'once': return startingAt(localFields({
      at: when.at,
      timezone,
    }))
    case 'interval': return {
      ...startingAt(localFields({
        at: when.firstAt,
        timezone,
      })),
      repeat: 'interval',
      hours: String(when.hours),
    }
    case 'every-days': return {
      ...startingAt({
        date: when.firstDate,
        time: when.time,
      }),
      repeat: 'every-days',
      dayInterval: String(when.days),
    }
    case 'daily': return {
      ...startingAt({
        date: when.firstDate,
        time: when.time,
      }),
      repeat: 'days',
    }
    case 'weekdays': return {
      ...startingAt({
        date: when.firstDate,
        time: when.time,
      }),
      repeat: 'days',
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

function repeating({
  draft,
  repeat,
  timezone,
  start,
}: {
  draft: WhenDraft
  repeat: WhenDraft['repeat']
} & Pick<WhenChipsProps, 'timezone' | 'start'>): Partial<WhenDraft> {
  if (repeat === draft.repeat) {
    return {}
  }

  const time = draft.repeat === 'days' ? draft.slots[0]!.time : draft.time

  if (repeat === 'every-days') {
    return {
      repeat,
      time,
      date: draft.date,
    }
  }

  if (start) {
    return {
      repeat,
      time,
      date: draft.date,
      slots: [
        {
          days: [new Date(`${draft.date}T12:00:00Z`).getUTCDay()],
          time,
        },
      ],
    }
  }

  const now = Date.now()
  const { date: today } = localFields({
    at: new Date(now).toISOString(),
    timezone,
  })
  const passed = wallPassed({
    date: today,
    time,
    now,
    timezone,
  })

  return {
    repeat,
    time,
    date: repeat === 'once' && passed ? nextDay({ date: today }) : today,
    slots: [
      {
        days: EVERY_DAY,
        time,
      },
    ],
  }
}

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

  if (repeat === 'every-days') {
    return {
      kind: 'every-days',
      date,
      time,
      days: Number(draft.dayInterval),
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

  if (everyDay({ slots })) {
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

function typedHours({ text }: { text: string }): string {
  const digits = text.replace(
    /\D/g,
    '',
  )

  return digits && String(Math.min(
    MOST_HOURS,
    Math.max(
      1,
      Number(digits),
    ),
  ))
}

function RepeatChip({
  draft,
  timezone,
  start,
  change,
  commit,
  openDays,
}: WhenChipsProps & { openDays(): void }) {
  const hours = Number(draft.hours)
  const repeated = ({ repeat }: { repeat: WhenDraft['repeat'] }) => repeating({
    draft,
    repeat,
    timezone,
    start,
  })
  const texts = {
    'every-days': dayIntervalText({ days: Number(draft.dayInterval) }),
    once: 'Once',
    days: everyDay({ slots: draft.slots }) ? daysText({ days: EVERY_DAY }) : CHOSEN_DAYS,
    interval: intervalText({ hours }),
  }

  return (
    <ChipPicker
      label="Repeat"
      icon="repeat"
      text={texts[draft.repeat]}
      closed={commit}
    >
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
                label: CHOSEN_DAYS,
              },
            ]}
            choose={({ value }) => {
              change({ patch: repeated({ repeat: value as WhenDraft['repeat'] }) })
              close()

              if (value === 'days') {
                openDays()
              }
            }}
          />
          <label className={`flex min-h-9 items-center gap-2 rounded-md px-1.75 ${draft.repeat === 'every-days' ? 'bg-gold-wash' : ''}`} onClick={() => change({ patch: repeated({ repeat: 'every-days' }) })}>
            Every
            <Input
              aria-label="Days between runs"
              className="w-11 px-0! py-0.75! text-center"
              inputMode="numeric"
              value={draft.dayInterval}
              onFocus={event => event.target.select()}
              onChange={event => change({
                patch: {
                  ...repeated({ repeat: 'every-days' }),
                  dayInterval: event.target.value.replace(
                    /\D/g,
                    '',
                  ),
                },
              })}
              onKeyDown={event => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  change({ patch: repeated({ repeat: 'every-days' }) })
                  close()
                }
              }}
            />
            {Number(draft.dayInterval) === 1 ? 'day' : 'days'}
          </label>
          <div className={`flex min-h-9 items-center gap-2 rounded-md px-1.75 ${draft.repeat === 'interval' ? 'bg-gold-wash' : ''}`}>
            <label className="flex flex-1 items-center gap-2" onClick={() => change({ patch: repeated({ repeat: 'interval' }) })}>
              Every
              <Input
                aria-label={`Hours between runs, ${MOST_HOURS} at most`}
                className="w-11 px-0! py-0.75! text-center"
                inputMode="numeric"
                value={draft.hours}
                onFocus={event => event.target.select()}
                onChange={event => change({
                  patch: {
                    ...repeated({ repeat: 'interval' }),
                    hours: typedHours({ text: event.target.value }),
                  },
                })}
                onKeyDown={event => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    change({ patch: repeated({ repeat: 'interval' }) })
                    close()
                  }
                }}
              />
              {hours === 1 ? 'hour' : 'hours'}
            </label>
            <Tooltip asChild pressable content={LONGER}>
              <IconButton size="small" icon="about" label={`More than ${MOST_HOURS} hours`} />
            </Tooltip>
          </div>
        </>
      )}
    </ChipPicker>
  )
}

function SlotChip({
  slot,
  text,
  timezone,
  defaultOpen,
  change,
  commit,
  remove,
}: {
  slot: Slot
  text: string
  timezone: string
  defaultOpen: boolean
  change({ slot }: { slot: Slot }): void
  commit(): void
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
      text={text}
      remove={remove}
      closed={commit}
      defaultOpen={defaultOpen}
    >
      {({ close }) => (
        <div className="flex gap-1.25">
          <ChipOptions
            several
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
  commit,
}: WhenChipsProps) {
  const time = formatClockTime({ time: draft.time })
  const day = dayName({
    date: draft.date,
    timezone,
  })
  const calendar = draft.repeat === 'once' || draft.repeat === 'every-days'
  const once = draft.repeat === 'once'

  return (
    <ChipPicker
      label={once ? 'Date and time' : 'First run'}
      icon={once ? 'calendar' : 'schedules'}
      text={calendar ? `${day} ${time}` : `from ${time}`}
      closed={commit}
    >
      {({ close }) => (
        <div className="flex gap-1.25">
          {calendar && (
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
  start,
  change,
  commit,
}: WhenChipsProps) {
  const { slots } = draft
  const [
    daysAsked,
    setDaysAsked,
  ] = useState(0)
  const [
    opensDays,
    toggleOpensDays,
    closeOpensDays,
  ] = useDisclosure({ initial: false })
  const time = {
    draft,
    timezone,
    change,
    commit,
  }

  return (
    <>
      <RepeatChip
        {...time}
        start={start}
        openDays={() => {
          setDaysAsked(asked => asked + 1)
          toggleOpensDays()
        }}
      />
      {draft.repeat !== 'days' && <StartChip {...time} />}
      {draft.repeat === 'days' && slots.map((
        slot,
        index,
      ) => (
        <SlotChip
          key={index ? index : `first:${daysAsked}`}
          defaultOpen={!index && opensDays}
          slot={slot}
          text={everyDay({ slots }) ? formatClockTime(slot) : `${daysText(slot)} ${formatClockTime(slot)}`}
          timezone={timezone}
          change={({ slot }) => change({
            patch: {
              slots: slots.map((
                saved,
                at,
              ) => at === index ? slot : saved),
            },
          })}
          commit={() => {
            closeOpensDays()
            commit()
          }}
          remove={slots.length > 1 ? () => {
            change({
              patch: {
                slots: slots.filter((
                  _,
                  at,
                ) => at !== index),
              },
            })
            commit()
          } : undefined}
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
            commit()
          }}
        />
      )}
    </>
  )
}
