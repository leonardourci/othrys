import { disclosureValue } from '#web-shared/ui/disclosure.ts'
import type { Command } from '#web-connection/connection.ts'
import { Button } from '#web-shared/ui/controls.tsx'
import { Icon, ICON_SIZE } from '#web-shared/icons.tsx'
import { Tooltip } from '#web-shared/ui/tooltip.tsx'
import type { TitanState } from '#store/model.ts'
import { projectPause, workToResume } from '#pauses/gate.ts'
import { projectFolderName } from '#projects/folder-name.ts'
import { IconButton } from '#web-shared/ui/icon-button.tsx'
import { ConfirmDialog } from '#web-shared/ui/confirm-dialog.tsx'
import { TITAN_CARD } from '#titan/identity.ts'
import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'

const STOPPED = 'border border-gold-line bg-gold-wash text-gold'

function titanConfirmation({
  paused,
  cards,
}: {
  paused: boolean
  cards: TitanState['cards']
}) {
  const workers = Object.values(cards).filter(card => card.id !== TITAN_CARD && (paused
    ? workToResume({ card })
    : (card.sessionActivity ?? card.activity) === 'working')).length
  const plural = workers === 1 ? 'worker' : 'workers'

  if (paused) {
    return {
      title: 'Resume everything?',
      confirm: 'Resume',
      text: workers ? `Titan and ${workers} stopped ${plural} start again.` : 'Titan starts again.',
    }
  }

  return {
    title: 'Stop everything?',
    confirm: 'Stop everything',
    text: `${workers ? `Titan and ${workers} ${plural} stop now, with their jobs.` : 'Titan stops now.'} Queued messages stay.`,
  }
}

async function changePause({
  paused,
  scopes,
  command,
  notify,
}: {
  paused: boolean
  scopes: string[][]
  command: Command
  notify({ text }: { text: string }): void
}) {
  try {
    for (const scope of scopes) {
      await command({
        name: paused ? 'resume' : 'pause',
        args: [
          ...scope,
          '--event-id',
          crypto.randomUUID(),
        ],
      })
    }
  } catch (error) {
    notify({ text: (error as Error).message })
  }
}

export function useStopEverything({
  paused,
  cards,
  command,
  available,
  notify,
}: {
  paused: boolean
  cards: TitanState['cards']
  command: Command
  available: boolean
  notify({ text }: { text: string }): void
}) {
  const [
    confirming,
    setConfirming,
  ] = useState<boolean>()
  useEffect(
    () => {
      if (confirming !== undefined && (confirming !== paused || !available)) {
        setConfirming(undefined)
      }
    },
    [
      confirming,
      paused,
      available,
    ],
  )
  const confirmation = confirming === paused && available && titanConfirmation({
    paused,
    cards,
  })

  const question = confirmation && createPortal(
    <ConfirmDialog
      title={confirmation.title}
      confirm={confirmation.confirm}
      cancel="Cancel"
      focusConfirm
      onConfirm={() => void changePause({
        paused,
        scopes: [[]],
        command,
        notify,
      })}
      close={() => setConfirming(undefined)}
    >
      {confirmation.text}
    </ConfirmDialog>,
    document.body,
  )

  return {
    label: paused ? 'Resume' : 'Stop everything',
    icon: paused ? 'play' : 'stop',
    ask: () => setConfirming(disclosureValue({
      current: confirming,
      opened: paused,
      closed: undefined,
    })),
    question,
  }
}

type StopEverything = Pick<ReturnType<typeof useStopEverything>, 'label' | 'icon' | 'ask'>

export function StopEverythingButton({
  label,
  icon,
  ask,
  paused,
  connected,
}: StopEverything & {
  paused: boolean
  connected: boolean
}) {
  return (
    <Tooltip content={paused ? label : 'Stop Titan, its workers and their jobs'} asChild>
      <IconButton
        icon={icon}
        label={label}
        disabled={!connected}
        onClick={ask}
        className={paused ? STOPPED : ''}
      />
    </Tooltip>
  )
}

export function StopEverythingRow({
  label,
  icon,
  ask,
  connected,
}: StopEverything & { connected: boolean }) {
  return (
    <Button
      variant="menu-choice"
      className="min-h-11"
      disabled={!connected}
      onClick={ask}
    >
      <Icon name={icon} size={ICON_SIZE.control} />
      <span>{label}</span>
    </Button>
  )
}

export function ProjectPauseControl({
  projects,
  pauses,
  command,
  connected,
  notify,
}: {
  projects: string[]
  pauses: TitanState['projectPauses']
  command: Command
  connected: boolean
  notify({ text }: { text: string }): void
}) {
  if (!projects.length) {
    return null
  }

  const stopped = projects.filter(project => projectPause({
    pauses,
    project,
  }))
  const allPaused = stopped.length === projects.length
  const remaining = allPaused ? projects : projects.filter(project => !projectPause({
    pauses,
    project,
  }))
  const targets = [...new Set(remaining.map(name => projectFolderName({ name })))]
  const label = allPaused ? 'Resume' : 'Pause'
  const tooltip = !allPaused && stopped.length ? `Already paused: ${stopped.join(', ')}` : label

  const change = () => changePause({
    paused: allPaused,
    scopes: targets.map(project => [
      '--project',
      project,
    ]),
    command,
    notify,
  })

  return (
    <Tooltip content={tooltip} asChild>
      {allPaused ? (
        <Button
          disabled={!connected}
          onClick={change}
          className="shrink-0 font-sans font-normal"
          aria-label={label}
        >
          <Icon name="play" size={ICON_SIZE.control} />{label}
        </Button>
      ) : (
        <IconButton
          icon="pause"
          label={label}
          disabled={!connected}
          onClick={change}
        />
      )}
    </Tooltip>
  )
}
