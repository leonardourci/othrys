import type { Command } from '#web-app/connection.ts'
import type { PauseScope } from '#pauses/model.ts'
import { Button } from '#web-shared/ui/controls.tsx'
import { Icon, ICON_SIZE } from '#web-shared/icons.tsx'
import { Tooltip } from '#web-shared/ui/tooltip.tsx'
import type { TitanState } from '#core/model.ts'
import { projectPause } from '#pauses/gate.ts'
import { projectFolderName } from '#projects/folder-name.ts'
import { IconButton } from '#web-shared/ui/icon-button.tsx'
import { ConfirmDialog } from '#web-shared/ui/confirm-dialog.tsx'
import { TITAN_CARD } from '#titan/identity.ts'
import { useEffect, useState } from 'react'

const STOPPED = 'border border-gold-line bg-gold-wash text-gold'

// What Stop everything or its Resume does now, with the workers it touches; a count of zero is left out.
function titanConfirmation({
  paused,
  cards,
}: {
  paused: boolean
  cards: TitanState['cards']
}) {
  const workers = Object.values(cards).filter(card => card.id !== TITAN_CARD && (paused
    ? card.interruptedWork
    : (card.sessionActivity ?? card.activity) === 'working')).length
  const plural = workers === 1 ? 'worker' : 'workers'

  if (paused) {
    return {
      title: 'Resume everything?',
      confirm: 'Resume',
      text: workers ? `Titan and the ${workers} ${plural} that ${workers === 1 ? 'was' : 'were'} stopped start again.` : 'Titan starts again.',
    }
  }

  return {
    title: 'Stop everything?',
    confirm: 'Stop everything',
    text: `${workers ? `Titan and ${workers} ${plural} stop now, with their jobs.` : 'Titan stops now.'} Queued messages stay.`,
  }
}

export function PauseControl({
  scope,
  paused,
  command,
  connected,
  notify,
  tooltip,
  compact = false,
  cards,
}: {
  scope: PauseScope | PauseScope[]
  paused: boolean
  command: Command
  connected: boolean
  notify({ text }: { text: string }): void
  tooltip?: string
  compact?: boolean
  // Titan's cards, so Stop everything and its Resume ask first and name the workers they touch.
  cards?: TitanState['cards']
}) {
  // The state the open confirmation was asked for; it closes when that state or the connection changes.
  const [
    confirming,
    setConfirming,
  ] = useState<boolean>()
  useEffect(
    () => {
      if (confirming !== undefined && (confirming !== paused || !connected)) {
        setConfirming(undefined)
      }
    },
    [
      confirming,
      paused,
      connected,
    ],
  )
  const scopes = Array.isArray(scope) ? scope : [scope]
  const titan = scopes.some(scope => 'titan' in scope)
  let label = 'Pause'
  let icon = 'pause'
  let hint = label

  if (titan) {
    label = 'Stop everything'
    icon = 'stop'
    hint = 'Stop Titan, its workers and their jobs'
  }

  if (paused) {
    label = 'Resume'
    icon = 'play'
    hint = label
  }

  const change = async () => {
    try {
      for (const scope of scopes) {
        let args: string[] = []

        if ('task' in scope) {
          args = [
            '--task',
            scope.task,
          ]
        } else if ('project' in scope) {
          args = [
            '--project',
            scope.project,
          ]
        }

        await command({
          name: paused ? 'resume' : 'pause',
          args: [
            ...args,
            '--event-id',
            crypto.randomUUID(),
          ],
        })
      }
    } catch (error) {
      notify({ text: (error as Error).message })
    }
  }

  const press = cards ? () => setConfirming(paused) : change
  const confirmation = cards && confirming === paused && connected && titanConfirmation({
    paused,
    cards,
  })

  return (
    <>
      <Tooltip content={tooltip ?? hint} asChild>
        {compact || (!titan && !paused) ? (
          <IconButton
            icon={icon}
            label={label}
            disabled={!connected}
            onClick={press}
            className={titan && paused ? STOPPED : ''}
          />
        ) : (
          <Button
            disabled={!connected}
            onClick={press}
            className="shrink-0 font-sans font-normal"
            aria-label={label}
          >
            <Icon name={icon} size={ICON_SIZE.control} />{label}
          </Button>
        )}
      </Tooltip>
      {confirmation && (
        <ConfirmDialog
          title={confirmation.title}
          confirm={confirmation.confirm}
          focusConfirm
          onConfirm={() => void change()}
          close={() => setConfirming(undefined)}
        >
          {confirmation.text}
        </ConfirmDialog>
      )}
    </>
  )
}

export function ProjectPauseControl({
  projects,
  pauses,
  ...control
}: Omit<Parameters<typeof PauseControl>[0], 'scope' | 'paused' | 'tooltip'> & {
  projects: string[]
  pauses: TitanState['projectPauses']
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
  const tooltip = !allPaused && stopped.length ? `Already paused: ${stopped.join(', ')}` : undefined

  return (
    <PauseControl
      {...control}
      scope={targets.map(project => ({ project }))}
      paused={allPaused}
      tooltip={tooltip}
    />
  )
}
