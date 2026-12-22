import type { Command } from '#web-app/connection.ts'
import type { PauseScope } from '#pauses/model.ts'
import { Button } from '#web-shared/ui/controls.tsx'
import { Icon, ICON_SIZE } from '#web-shared/icons.tsx'
import { Tooltip } from '#web-shared/ui/tooltip.tsx'
import type { TitanState } from '#core/model.ts'

export function PauseControl({
  scope,
  paused,
  command,
  connected,
  notify,
  tooltip,
}: {
  scope: PauseScope | PauseScope[]
  paused: boolean
  command: Command
  connected: boolean
  notify({ text }: { text: string }): void
  tooltip?: string
}) {
  const scopes = Array.isArray(scope) ? scope : [scope]
  const titan = scopes.some(scope => 'titan' in scope)
  const label = paused ? 'Resume' : titan ? 'Stop everything' : 'Pause'
  const icon = paused ? 'play' : titan ? 'stop' : 'pause'

  const change = async () => {
    try {
      for (const scope of scopes) {
        const args = 'task' in scope ? [
          '--task',
          scope.task,
        ] : 'project' in scope ? [
          '--project',
          scope.project,
        ] : []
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
    <Tooltip content={tooltip} asChild>
      <Button
        disabled={!connected}
        onClick={change}
        className="shrink-0 font-sans font-normal"
        aria-label={label}
      >
        <Icon name={icon} size={ICON_SIZE.control} />{label}
      </Button>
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

  const stopped = projects.filter(project => pauses?.[project])
  const allPaused = stopped.length === projects.length
  const targets = allPaused ? projects : projects.filter(project => !pauses?.[project])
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
