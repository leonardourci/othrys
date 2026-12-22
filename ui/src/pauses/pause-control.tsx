import type { Command } from '#web-app/connection.ts'
import type { PauseScope } from '#pauses/model.ts'
import { Button } from '#web-shared/ui/controls.tsx'
import { Icon, ICON_SIZE } from '#web-shared/icons.tsx'
import { Tooltip } from '#web-shared/ui/tooltip.tsx'
import type { TitanState } from '#core/model.ts'
import { projectPause } from '#pauses/gate.ts'
import { projectFolderName } from '#projects/folder-name.ts'
import { IconButton } from '#web-shared/ui/icon-button.tsx'

// A stopped Titan's Resume stands out in the phone's top bar, where it has no text.
const STOPPED = 'border border-gold-line bg-gold-wash text-gold'

export function PauseControl({
  scope,
  paused,
  command,
  connected,
  notify,
  tooltip,
  compact = false,
}: {
  scope: PauseScope | PauseScope[]
  paused: boolean
  command: Command
  connected: boolean
  notify({ text }: { text: string }): void
  tooltip?: string
  // An icon button even for Titan, for the phone's top bar.
  compact?: boolean
}) {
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

  return (
    <Tooltip content={tooltip ?? hint} asChild>
      {compact || (!titan && !paused) ? (
        <IconButton
          icon={icon}
          label={label}
          disabled={!connected}
          onClick={change}
          className={titan && paused ? STOPPED : ''}
        />
      ) : (
        <Button
          disabled={!connected}
          onClick={change}
          className="shrink-0 font-sans font-normal"
          aria-label={label}
        >
          <Icon name={icon} size={ICON_SIZE.control} />{label}
        </Button>
      )}
    </Tooltip>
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
