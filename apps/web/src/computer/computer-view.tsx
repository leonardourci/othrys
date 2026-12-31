import { useContext, useRef, useState, type ReactNode } from 'react'
import type { ComputerUse } from '#computer/model.ts'
import type { TaskAction } from '#computer/task-actions.ts'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { Chip } from '#web-shared/ui/chip.tsx'
import { Button } from '#web-shared/ui/controls.tsx'
import { useDisclosure } from '#web-shared/ui/disclosure.ts'
import { IconButton } from '#web-shared/ui/icon-button.tsx'
import { ContextMenu } from '#web-shared/ui/menu.tsx'
import { StateDot } from '#web-tasks/card-state.tsx'
import { AppIcon } from './app-icon.tsx'
import { AnyTaskContext, openComputer } from './open-computer.ts'
import { OwnerWindow, TouchKeys } from './owner-window.tsx'
import { useHands } from './use-hands.ts'
import { usePicture } from './use-picture.ts'
import { useComputerUses } from './uses.ts'
import { inWords, quoted, yesWords } from './words.ts'

type Act = ({ action }: { action: TaskAction }) => void

const sameUse = ({
  one,
  other,
}: {
  one: ComputerUse
  other: ComputerUse
}) => one.titanId === other.titanId && one.task === other.task

function UsePicker({ use }: { use: ComputerUse }) {
  const control = useRef<HTMLButtonElement>(null)
  const { openCard } = useContext(AnyTaskContext)
  const uses = useComputerUses()
  const [
    open,
    toggleOpen,
    closeOpen,
  ] = useDisclosure({ initial: false })

  return (
    <>
      <Button
        ref={control}
        className="min-h-0 min-w-0 shrink border-0 px-1.5 py-1 text-muted max-phone:-ml-1.5"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={toggleOpen}
      >
        <span className="truncate">{use.title}</span>
        <Icon name="chevron_down" size={ICON_SIZE.inline} />
      </Button>
      {open && (
        <ContextMenu
          label="Who controls what"
          anchor={control}
          opener={control}
          close={closeOpen}
        >
          {uses.map(other => (
            <Button
              key={`${other.titanId}/${other.task}`}
              role="menuitem"
              className="justify-start gap-2"
              aria-current={sameUse({
                one: use,
                other,
              }) || undefined}
              onClick={() => {
                openComputer(other)
                openCard({
                  titanId: other.titanId,
                  id: other.task,
                })
              }}
            >
              <AppIcon use={other} />
              <span className="flex min-w-0 flex-col text-left">
                <span className="truncate">{other.title}</span>
                <span className="truncate text-meta text-muted">{inWords({ use: other })}</span>
              </span>
            </Button>
          ))}
        </ContextMenu>
      )}
    </>
  )
}

const ACTIONS = {
  'take-over': {
    icon: 'hand',
    label: 'Take over',
  },
  show: {
    icon: 'client',
    label: 'Open on the Mac',
  },
  stop: {
    icon: 'stop_outline',
    label: 'Stop',
  },
} as const

const actionsOf = ({ phase }: ComputerUse): (keyof typeof ACTIONS)[] => {
  if (phase === 'works' || phase === 'asks') {
    return [
      'take-over',
      'stop',
    ]
  }

  if (phase === 'owner') {
    return ['show']
  }

  return phase === 'waits' ? ['stop'] : []
}

const UseActions = ({
  actions,
  act,
}: {
  actions: (keyof typeof ACTIONS)[]
  act: Act
}) => actions.map(action => (
  <Button
    key={action}
    className={`shrink-0 border-line max-phone:min-h-11 max-phone:px-3 ${action === 'stop' ? 'font-bold text-red' : ''}`}
    onClick={() => act({ action })}
  >
    <Icon name={ACTIONS[action].icon} size={ICON_SIZE.control} />
    {ACTIONS[action].label}
  </Button>
))

const Strip = ({
  state,
  look,
  action,
  children,
}: {
  state?: string
  look?: 'plain' | 'selected'
  action?: ReactNode
  children: ReactNode
}) => (
  <div role="status" className="flex h-10 items-center gap-2.5 border-b border-line px-4 max-phone:px-3">
    {state === undefined
      ? <StateDot tone="bg-current text-green" />
      : <Chip look={look} className="shrink-0">{state}</Chip>}
    <span className="min-w-0 flex-1 truncate">{children}</span>
    {action}
  </div>
)

const Center = ({ children }: { children: ReactNode }) => (
  <div className="flex max-w-floating-card flex-col items-center gap-2.5 text-center text-muted">{children}</div>
)

const NoPicture = ({ missing }: { missing: 'locked' | 'none' }) => (
  <Center>
    <Icon name={missing === 'locked' ? 'lock' : 'client'} size={ICON_SIZE.brand} />
    <b className="text-ink">{missing === 'locked' ? 'The Mac is locked' : 'No window to show'}</b>
  </Center>
)

const Released = () => <Center>Nothing under control now</Center>

function UseStrip({
  use,
  watched,
  unwatch,
  act,
}: {
  use: ComputerUse
  watched?: ComputerUse
  unwatch(): void
  act: Act
}) {
  if (use.phase === 'owner') {
    return (
      <Strip
        state="Yours"
        look="selected"
        action={<Button variant="primary" className="shrink-0" onClick={() => act({ action: 'give-back' })}>Give it back</Button>}
      >The agent sees nothing
      </Strip>
    )
  }

  if (use.phase === 'asks') {
    return <Strip state="Needs your yes" look="selected">{quoted({ text: use.asks ?? '' })}</Strip>
  }

  if (use.phase === 'waits' && watched) {
    return (
      <Strip
        state="Waiting"
        action={<Button className="shrink-0 border-line" onClick={unwatch}>Stop watching</Button>}
      >{quoted({ text: watched.title })}: {inWords({ use: watched })}
      </Strip>
    )
  }

  if (use.phase !== 'works' && use.phase !== 'rests') {
    return null
  }

  return (
    <Strip
      action={use.yes && (
        <Chip
          look="selected"
          className="shrink-0"
          remove={{
            label: 'Take the yes back',
            run: () => act({ action: 'take-yes-back' }),
          }}
        >{yesWords({ yes: use.yes })}
        </Chip>
      )}
    >{use.phase === 'rests' ? 'Your yes still stands' : inWords({ use })}
    </Strip>
  )
}

function Stage({
  use,
  watching,
  watch,
  act,
  refused,
}: {
  use: ComputerUse
  watching: boolean
  watch(): void
  act: Act
  refused({ reason }: { reason: string }): void
}) {
  const waits = use.phase === 'waits'
  const isTheirs = use.phase === 'owner'
  const seen = usePicture({
    titanId: use.titanId,
    task: use.task,
    watched: use.phase !== 'stopped' && use.phase !== 'rests' && (!waits || watching),
  })
  const does = useHands({
    titanId: use.titanId,
    task: use.task,
    refused,
  })

  if (use.phase === 'stopped') {
    return (
      <Center>
        <b className="text-pane text-ink">You stopped it</b>
        <Button variant="primary" onClick={() => act({ action: 'go-on' })}>Let it go on</Button>
      </Center>
    )
  }

  if (use.phase === 'rests') {
    return <Released />
  }

  if (waits && !watching) {
    const holder = use.waitsFor && quoted({ text: use.waitsFor.title })

    return (
      <Center>
        <b className="text-pane text-ink">Waits for its turn</b>
        <span className="flex items-center gap-2"><AppIcon use={use} />{holder ? `${holder} is using this window.` : 'The window is free again.'}</span>
        {holder && <Button variant="primary" onClick={watch}>Watch {holder}</Button>}
      </Center>
    )
  }

  const missing = seen && 'missing' in seen ? <NoPicture missing={seen.missing} /> : undefined
  const address = seen && 'address' in seen ? seen.address : undefined

  // KEEP: It stays in place while a picture is missing: put up again it would take the keys from where they are typing.
  if (isTheirs) {
    return (
      <>
        <OwnerWindow address={address} app={use.app ?? 'The window'} does={does}>{missing}</OwnerWindow>
        <TouchKeys does={does} />
      </>
    )
  }

  return address
    ? <img src={address} alt={`${use.app ?? 'The window'} now`} className="max-h-full max-w-full rounded-md shadow-notice" />
    : missing
}

export function ComputerView({
  title,
  use,
  phone,
  notify,
  showChat,
  close,
}: {
  title: string
  use?: ComputerUse
  phone: boolean
  notify({ text }: { text: string }): void
  showChat(): void
  close(): void
}) {
  const [
    watching,
    setWatching,
  ] = useState(false)
  const uses = useComputerUses()
  const { actOnComputer } = useContext(AnyTaskContext)
  const watched = watching ? uses.find(({
    titanId,
    task,
  }) => titanId === use?.waitsFor?.titanId && task === use.waitsFor.task) : undefined
  const isStoppable = watched && actionsOf(watched).includes('stop')

  const act: Act = ({ action }) => use && actOnComputer({
    titanId: use.titanId,
    task: use.task,
    action,
  })

  // KEEP: Stop is for the agent in the picture, which is another task's while the owner watches that one.
  const actions = use && (watched ? (
    <UseActions
      actions={isStoppable ? ['stop'] : []}
      act={({ action }) => actOnComputer({
        titanId: watched.titanId,
        task: watched.task,
        action,
      })}
    />
  ) : <UseActions actions={actionsOf(use)} act={act} />)

  return (
    <section aria-label={`Computer: ${title}`} className="flex min-w-0 flex-1 flex-col bg-surface">
      <header className="flex min-h-12 items-center gap-2 border-b border-line py-1.5 pr-2 pl-4 max-phone:pl-3">
        <div className="flex min-w-0 flex-1 items-center gap-2 max-phone:flex-col max-phone:items-start max-phone:gap-0">
          <h2 className="m-0 flex min-w-0 items-center gap-2 text-ui font-bold">
            {use && <AppIcon use={use} />}
            <span className="truncate">{use?.app ?? 'Computer'}</span>
          </h2>
          {use ? <UsePicker use={use} /> : <span className="truncate text-muted">{title}</span>}
        </div>
        {!phone && actions}
        <IconButton
          icon="close"
          label="Close computer view"
          aria-keyshortcuts="Escape"
          onClick={close}
        />
      </header>
      {use && (
        <UseStrip
          use={use}
          watched={watched}
          unwatch={() => setWatching(false)}
          act={act}
        />
      )}
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-hidden bg-raised p-4 max-phone:px-0">
        {use ? (
          <Stage
            use={use}
            watching={watched !== undefined}
            watch={() => setWatching(true)}
            act={act}
            refused={({ reason }) => notify({ text: reason })}
          />
        ) : <Released />}
      </div>
      {phone && (
        <footer className="flex items-center gap-2 border-t border-line px-3 pt-2 pb-screen-card-bottom">
          {actions}
          <Button className="ml-auto min-h-11 px-3" aria-label="Chat" onClick={showChat}><Icon name="comments" size={ICON_SIZE.control} /></Button>
        </footer>
      )}
    </section>
  )
}
