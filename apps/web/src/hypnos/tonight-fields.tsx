import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { Command } from '#web-connection/connection.ts'
import { useMachines, useReadingMachines } from '#web-machines/use-machines.ts'
import { ErrorBanner } from '#web-shared/ui/status-message.tsx'
import { Input } from '#web-shared/ui/controls.tsx'
import { Icon, ICON_SIZE } from '#web-shared/icons.tsx'
import { formatClockTime, parseClockTime } from '#web-shared/time.ts'
import { nextWakeDay } from './time.ts'
import { changeNight, type HypnosPage, type useHypnos } from './resource.ts'

interface NightActions {
  command: Command
  resource: ReturnType<typeof useHypnos>['resource']
}

function DetailsRow({
  icon,
  label,
  children,
}: {
  icon: string
  label: string
  children: ReactNode
}) {
  return (
    <div className="flex min-w-0 items-start gap-3 py-2.5">
      <span className="mt-0.5 text-muted"><Icon name={icon} size={ICON_SIZE.control} /></span>
      <div className="min-w-0 flex-1 text-ui"><p className="font-medium">{label}</p><div className="mt-0.5 text-muted">{children}</div></div>
    </div>
  )
}

export function Protection({
  page,
  command,
  connected,
}: {
  page: HypnosPage
  command: Command
  connected: boolean
}) {
  const machines = useMachines({ command })
  useReadingMachines({
    machines,
    range: 'hour',
    active: connected,
  })
  const here = machines.machines.find(machine => machine.reach === 'here')
  const battery = here?.state === 'answers' ? here.reading?.battery : undefined
  const batteryLabel = battery && !battery.pluggedIn ? `On battery · ${battery.percent}%` : ''
  const keepAwake = {
    inactive: 'Not active',
    starting: 'Starting sleep protection…',
    active: 'Stays awake',
    unavailable: 'May fall asleep',
    failed: 'May fall asleep',
  }[page.keepAwake.state]
  let held = 'Not held'

  if (page.notificationHold.state === 'unavailable') {
    held = 'Hold unavailable'
  }

  if (page.notificationHold.state === 'held') {
    held = 'Held'
  }

  return (
    <div className="divide-y divide-line border-y border-line">
      <DetailsRow icon="plug" label="Computer"><p>{keepAwake}</p>{batteryLabel && <p className="text-gold">{batteryLabel}</p>}</DetailsRow>
      <DetailsRow icon="bell" label="Agent notifications"><p>{held}</p></DetailsRow>
      <DetailsRow icon="reminder" label="Your reminders"><p>Still ring</p></DetailsRow>
    </div>
  )
}

export function WakeFields({
  page,
  actions,
  disabled,
  time,
  update,
}: {
  page: HypnosPage
  actions: NightActions
  disabled: boolean
  time: string
  update({ time }: { time: string }): void
}) {
  const [
    draft,
    setDraft,
  ] = useState(() => formatClockTime({ time }))
  const [
    error,
    setError,
  ] = useState('')
  const focused = useRef(false)
  useEffect(
    () => {
      if (!focused.current && !error) {
        setDraft(formatClockTime({ time: page.wakeTime }))
        update({ time: page.wakeTime })
      }
    },
    [
      page.wakeTime,
      error,
    ],
  )
  useEffect(
    () => {
      focused.current = false
      setError('')
    },
    [page.night?.id],
  )

  const commit = () => {
    focused.current = false
    const clock = parseClockTime({ text: draft })

    if (!clock) {
      setError('Enter a time such as 7:30.')

      return
    }

    setError('')
    setDraft(formatClockTime({ time: clock }))
    update({ time: clock })

    if (!page.night || clock === page.wakeTime) {
      return
    }

    void changeNight({
      ...actions,
      args: [
        '--wake-time',
        clock,
        '--wake-zone',
        page.timeZone,
      ],
      patch: {
        action: 'wake',
        wakeTime: clock,
      },
    }).catch(() => undefined)
  }

  let day = ''

  if (time) {
    day = time === page.wakeTime ? page.wakeDay : nextWakeDay({
      time,
      current: page.clockNow,
    })
  }

  const name = `Wake · ${page.timeZone}`
  const placeholder = formatClockTime({ time: '07:30' })

  return (
    <div role="group" aria-label={name} className="flex flex-col gap-2">
      <p className="text-ui font-medium">Wake</p>
      <div className="flex items-center gap-3">
        <Input
          className="w-32 shrink-0 tabular-nums"
          aria-label="Wake time"
          value={draft}
          disabled={disabled}
          placeholder={placeholder}
          onFocus={() => {
            focused.current = true
          }}
          onChange={({ target }) => {
            setError('')
            setDraft(target.value)
            update({ time: parseClockTime({ text: target.value }) ?? '' })
          }}
          onBlur={commit}
          onKeyDown={event => {
            if (event.key === 'Enter') {
              event.currentTarget.blur()
            }
          }}
        />
        <span className="min-w-0 flex-1 text-ui wrap-anywhere text-muted">{day && `${day} · `}{page.timeZone}</span>
      </div>
      {error && <ErrorBanner role="alert">{error}</ErrorBanner>}
    </div>
  )
}
