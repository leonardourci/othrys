import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { Command } from '#web-connection/connection.ts'
import { useMachines, useReadingMachines } from '#web-machines/use-machines.ts'
import { Input } from '#web-shared/ui/controls.tsx'
import { ErrorBanner } from '#web-shared/ui/status-message.tsx'
import { Icon, ICON_SIZE } from '#web-shared/icons.tsx'
import { nightClock } from './time.ts'
import { changeNight, type HypnosPage, type useHypnos } from './resource.ts'

export interface NightActions {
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
    active: 'Idle sleep prevented',
    unavailable: 'Not available on this computer',
    failed: 'Sleep protection unavailable',
  }[page.keepAwake.state]
  let held = 'Not held'

  if (page.notificationHold.state === 'unavailable') {
    held = 'Hold unavailable'
  }

  if (page.notificationHold.state === 'held') {
    const until = nightClock({
      at: page.notificationHold.until!,
      timeZone: page.timeZone,
    })
    held = `Held until ${until}`
  }

  return (
    <div className="divide-y divide-line border-y border-line">
      <DetailsRow icon="plug" label="Computer"><p>{keepAwake}</p>{batteryLabel && <p className="text-gold">{batteryLabel}</p>}</DetailsRow>
      <DetailsRow icon="bell" label="Agent notifications"><p>{held}</p></DetailsRow>
      <DetailsRow icon="reminder" label="Your reminders"><p>Not held</p></DetailsRow>
    </div>
  )
}

export function WakeFields({
  page,
  actions,
  disabled,
  wake,
  update,
}: {
  wake: {
    date: string
    time: string
  }
  page: HypnosPage
  actions: NightActions
  disabled: boolean
  update({
    date,
    time,
  }: {
    date: string
    time: string
  }): void
}) {
  const {
    date,
    time,
  } = wake
  const [
    error,
    setError,
  ] = useState('')
  const focused = useRef(false)
  useEffect(
    () => {
      if (!focused.current && !error) {
        update({
          date: page.wakeDate,
          time: page.wakeTime,
        })
      }
    },
    [
      page.wakeDate,
      page.wakeTime,
      error,
    ],
  )

  useEffect(
    () => {
      setError('')
      focused.current = false
      update({
        date: page.wakeDate,
        time: page.wakeTime,
      })
    },
    [page.night?.id],
  )

  const commit = () => {
    focused.current = false

    if (!page.night || (date === page.wakeDate && time === page.wakeTime)) {
      return
    }

    setError('')
    void changeNight({
      ...actions,
      args: [
        '--wake-local',
        `${date}T${time}`,
        '--wake-zone',
        page.timeZone,
      ],
      patch: {
        action: 'wake',
        wakeDate: date,
        wakeTime: time,
      },
    })
      .catch((failure: Error) => setError(failure.message))
  }

  const changed = ({
    date: nextDate,
    time: nextTime,
  }: {
    date: string
    time: string
  }) => {
    setError(''); update({
      date: nextDate,
      time: nextTime,
    })
  }

  const name = `Wake · ${page.timeZone}`

  return (
    <div role="group" aria-label={name} className="flex flex-col gap-2">
      <p className="text-ui font-medium">Wake <span className="text-meta font-normal text-muted">· {page.timeZone}</span></p>
      <div className="grid grid-cols-2 gap-2">
        <Input
          aria-label="Wake date"
          value={date}
          disabled={disabled}
          onFocus={() => {
            focused.current = true
          }}
          onChange={({ target }) => changed({
            date: target.value,
            time,
          })}
          onBlur={commit}
          onKeyDown={event => {
            if (event.key === 'Enter') {
              event.currentTarget.blur()
            }
          }}
        />
        <Input
          aria-label="Wake time"
          value={time}
          disabled={disabled}
          placeholder="HH:mm"
          inputMode="numeric"
          onFocus={() => {
            focused.current = true
          }}
          onChange={({ target }) => changed({
            date,
            time: target.value,
          })}
          onBlur={commit}
          onKeyDown={event => {
            if (event.key === 'Enter') {
              event.currentTarget.blur()
            }
          }}
        />
      </div>
      {error && <ErrorBanner role="alert">{error}</ErrorBanner>}
    </div>
  )
}
