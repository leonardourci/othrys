import { useEffect, useState, type ReactNode } from 'react'
import type { ComputerStatus } from '#computer/control.ts'
import { BANKS, PASSWORDS, type BrowserProfiles } from '#computer/model.ts'
import type { TitanSummary } from '#connection/server-titans.ts'
import type { Settings } from '#settings/model.ts'
import { titanTitle } from '#web-app/view.ts'
import type { Command } from '#web-connection/connection.ts'
import { receiveValue, useCachedList } from '#web-shared/cached-list.ts'
import { AddMenu } from '#web-shared/ui/add-menu.tsx'
import { Chip, ChipButton } from '#web-shared/ui/chip.tsx'
import { Select, Switch } from '#web-shared/ui/controls.tsx'
import { NameChips } from '#web-shared/ui/name-chips.tsx'
import { usePageTitans } from './shared-settings.ts'
import type { Save } from './titan-settings.tsx'

const KEY = 'computer-use'
const LOOK_AGAIN_MS = 1_000
const MEGABYTE = 1_000_000
const GROUPS: Record<string, string> = {
  [PASSWORDS]: 'Password managers',
  [BANKS]: 'Banks',
}

const inMegabytes = ({ bytes }: { bytes: number }) => Math.round(bytes / MEGABYTE)

const Line = ({
  name,
  children,
}: {
  name: string
  children: ReactNode
}) => (
  <div className="flex min-h-11 w-full items-center justify-between gap-3 border-t border-subtle first:border-t-0">
    <span className="min-w-0 truncate text-ui">{name}</span>
    {children}
  </div>
)

function SetUpLines({
  status: {
    state,
    driver,
    permissions,
  },
  disabled,
  setUp,
}: {
  status: ComputerStatus
  disabled: boolean
  setUp(): void
}) {
  const size = inMegabytes({ bytes: driver.bytes })
  const installed = state !== 'missing' && state !== 'downloading'
  const steps = [
    {
      name: `Cua Driver ${driver.version}`,
      done: installed,
      action: 'Set up',
      busy: state === 'downloading' ? `${inMegabytes({ bytes: driver.downloaded ?? 0 })} of ${size} MB` : undefined,
    },
    {
      name: 'Accessibility',
      done: installed && permissions?.accessibility,
      action: 'Allow',
      busy: state === 'asking' ? 'Waiting on the Mac' : undefined,
    },
    {
      name: 'Screen recording',
      done: installed && permissions?.screenRecording,
      action: 'Allow',
      busy: state === 'asking' ? 'Waiting on the Mac' : undefined,
    },
  ]
  const next = steps.find(({ done }) => !done)

  return steps.map(step => (
    <Line key={step.name} name={step.name}>
      {step.done && <Chip icon="check" look="selected">Ready</Chip>}
      {step === next && (step.busy
        ? <Chip icon="waiting">{step.busy}</Chip>
        : <ChipButton look="primary" disabled={disabled} onClick={setUp}>{step.action}</ChipButton>)}
    </Line>
  ))
}

const useComputerStatus = ({
  command,
  connected,
}: {
  command: Command
  connected: boolean
}) => useCachedList<ComputerStatus>({
  key: KEY,
  connected,
  open: true,
  // KEEP: Any Titan knows it, and this page's own is the one that is connected.
  fetch: async () => await command({
    name: 'computer',
    args: [],
  }) as unknown as ComputerStatus,
})

export function ComputerUseSettings({
  titans,
  command,
  commandFor,
  connected,
  notify,
}: {
  titans: TitanSummary[]
  command: Command
  commandFor({ id }: { id: string }): Command
  connected: boolean
  notify({ text }: { text: string }): void
}) {
  const settings = usePageTitans()
  const on = titans.filter(({ id }) => settings[id]?.computer)
  const {
    value: status,
    error,
    reloading,
    reload,
  } = useComputerStatus({
    command,
    connected,
  })
  const underWay = status?.state === 'downloading' || status?.state === 'asking'
  // KEEP: It was switched on since, here or in a terminal, and the state from before knows nothing of what the Mac allows.
  const isStaleOff = status?.state === 'off' && on.length > 0
  const looksAgain = underWay || isStaleOff

  useEffect(
    () => {
      if (!looksAgain || reloading) {
        return
      }

      const timer = setTimeout(
        reload,
        LOOK_AGAIN_MS,
      )

      return () => clearTimeout(timer)
    },
    [
      looksAgain,
      reloading,
    ],
  )

  const change = async ({
    id,
    value,
  }: {
    id: string
    value: boolean
  }) => {
    try {
      receiveValue({
        key: KEY,
        value: await commandFor({ id })({
          name: 'computer',
          args: [value ? '--on' : '--off'],
        }),
      })
    } catch (failure) {
      notify({ text: failure instanceof Error ? failure.message : String(failure) })
    }
  }

  return (
    <div role="group" aria-label="Computer use">
      {titans.map(titan => (
        <Line key={titan.id} name={titanTitle(titan)}>
          <Switch
            label={titanTitle(titan)}
            quiet
            checked={settings[titan.id]?.computer ?? false}
            disabled={!connected}
            blocked={status?.state === 'unsupported' ? 'Only on a Mac for now' : undefined}
            onChange={({ value }) => change({
              id: titan.id,
              value,
            })}
          />
        </Line>
      ))}
      {status && on.length > 0 && !isStaleOff && status.state !== 'unsupported' && (
        <SetUpLines
          status={status}
          disabled={!connected}
          setUp={() => void change({
            id: on[0].id,
            value: true,
          })}
        />
      )}
      {(status?.failure ?? error) && <p role="alert" className="m-0 text-meta text-red">{status?.failure ?? error}</p>}
    </div>
  )
}

export function NeverOpen({
  settings,
  save,
  connected,
}: {
  settings: Settings
  save: Save
  connected: boolean
}) {
  const [
    query,
    setQuery,
  ] = useState('')
  const { neverOpen } = settings
  const typed = query.trim()
  const change = ({ names }: { names: string[] }) => void save({ patch: { neverOpen: names } })
  const labelOf = ({ name }: { name: string }) => GROUPS[name] ?? name
  const groups = Object.keys(GROUPS).filter(group =>
    !neverOpen.includes(group) && labelOf({ name: group }).toLowerCase()
      .includes(typed.toLowerCase()))
  const choices = [
    ...groups,
    ...typed ? [typed] : [],
  ]

  return (
    <NameChips
      label="Never open"
      names={neverOpen}
      labelOf={labelOf}
      icon="lock"
      remove={({ name }) => change({ names: neverOpen.filter(entry => entry !== name) })}
    >
      <AddMenu
        label="Add an app or a site"
        field="App or site"
        icon="lock"
        placeholder="App or site"
        items={choices.map(name => {
          const listed = neverOpen.includes(name)

          return {
            key: name,
            title: labelOf({ name }),
            detail: listed ? 'here' : '',
            icons: ['lock'],
            disabled: listed,
          }
        })}
        query={query}
        empty=""
        disabled={!connected}
        change={({ query }) => setQuery(query)}
        add={({ key }) => change({
          names: [
            ...neverOpen,
            key,
          ],
        })}
      />
    </NameChips>
  )
}

function BrowserLine({
  browser: {
    app,
    profiles,
  },
  agentProfiles,
  save,
  connected,
}: {
  browser: BrowserProfiles
  agentProfiles: Settings['agentProfiles']
  save: Save
  connected: boolean
}) {
  const isChosen = profiles.some(({ id }) => id === agentProfiles[app])

  if (profiles.length === 1) {
    return (
      <Line name={app}>
        <Chip look="empty">One profile</Chip>
      </Line>
    )
  }

  return (
    <Line name={app}>
      {/* KEEP: At the right edge a menu that opens to the right would be cut off. */}
      <div className="[&_.select-menu]:right-0 [&_.select-menu]:left-auto">
        <Select
          label={`Profile of ${app}`}
          value={agentProfiles[app] ?? ''}
          display={isChosen ? undefined : 'Choose'}
          options={profiles.map(({
            id,
            name,
          }) => ({
            value: id,
            label: name,
          }))}
          disabled={!connected}
          onChange={({ value }) => void save({
            patch: {
              agentProfiles: {
                ...agentProfiles,
                [app]: value,
              },
            },
          })}
        />
      </div>
    </Line>
  )
}

export function BrowserProfile({
  settings: { agentProfiles },
  save,
  command,
  connected,
}: {
  settings: Settings
  save: Save
  command: Command
  connected: boolean
}) {
  const { value: status } = useComputerStatus({
    command,
    connected,
  })

  if (status && !status.browsers.length) {
    return <Chip look="empty">No browser with profiles</Chip>
  }

  return status?.browsers.map(browser => (
    <BrowserLine
      key={browser.app}
      browser={browser}
      agentProfiles={agentProfiles}
      save={save}
      connected={connected}
    />
  ))
}
