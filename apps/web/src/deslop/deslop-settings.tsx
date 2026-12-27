import { useEffect, useState, type ReactNode } from 'react'
import type { TitanSummary } from '#connection/server-titans.ts'
import type { DeslopOverview, DeslopProject } from '#deslop/model.ts'
import { TITAN_MARK } from '#titan/titan-names.ts'
import { titanTitle } from '#web-app/view.ts'
import type { Command } from '#web-connection/connection.ts'
import { PolisSection } from '#web-poleis/polis-section.tsx'
import { receiveValue, useCachedList } from '#web-shared/cached-list.ts'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { ChipButton } from '#web-shared/ui/chip.tsx'
import { Button, Switch } from '#web-shared/ui/controls.tsx'

const OVERVIEW = 'deslop-overview'

interface OpenCard {
  ({
    titanId,
    id,
  }: {
    titanId: string
    id: string
  }): void
}

function Row({
  icon,
  name,
  note,
  children,
}: {
  icon: string
  name: string
  note?: string
  children: ReactNode
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-subtle px-4 py-2.5">
      <dt className="flex min-w-32 flex-1 items-center gap-2 font-bold wrap-anywhere phone:max-w-48">
        <span className="shrink-0 text-muted"><Icon name={icon} size={ICON_SIZE.inline} /></span>
        {name}
      </dt>
      <dd className="m-0 ml-auto flex min-h-7.5 items-center gap-2.5 phone:flex-1">{children}</dd>
      {note && <dd className="m-0 w-full text-meta text-muted">{note}</dd>}
    </div>
  )
}

function ProjectRow({
  project,
  switchTo,
  change,
  openCard,
  connected,
}: {
  project: DeslopProject
  switchTo({ on }: { on: boolean }): Promise<void>
  change({ action }: { action: '--update' | '--set-up' }): Promise<void>
  openCard: OpenCard
  connected: boolean
}) {
  const {
    task,
    update,
  } = project
  const [
    starting,
    setStarting,
  ] = useState(false)
  const action = project.uses ? '--update' as const : '--set-up' as const
  const label = project.uses ? `Update to ${update}` : 'Set up'
  const offered = !project.uses || update !== undefined

  const start = async () => {
    setStarting(true)
    await change({ action })
    setStarting(false)
  }

  return (
    <Row
      icon="project"
      name={project.name}
      note={project.required && !project.on ? 'GitHub still asks for deslop before a merge here.' : undefined}
    >
      {project.version && <span className="text-muted tabular-nums">{project.version}</span>}
      {task && (
        <ChipButton
          icon="task-card"
          onClick={() => openCard({
            titanId: task.titan,
            id: task.id,
          })}
        >{task.title}
        </ChipButton>
      )}
      {!task && offered && (
        <Button
          variant="surface"
          className={project.uses ? '' : 'ml-auto'}
          aria-label={`${label} in ${project.name}`}
          disabled={!connected || starting}
          onClick={start}
        >{starting ? 'Starting a task…' : label}
        </Button>
      )}
      {project.uses && (
        <span className="ml-auto">
          <Switch
            label={`deslop in ${project.name}`}
            quiet
            checked={project.on}
            disabled={!connected}
            onChange={({ value }) => switchTo({ on: value })}
          />
        </span>
      )}
    </Row>
  )
}

export function DeslopSettings({
  titans,
  command,
  commandFor,
  openCard,
  notify,
  connected,
}: {
  titans: TitanSummary[]
  command: Command
  commandFor({ id }: { id: string }): Command
  openCard: OpenCard
  notify({ text }: { text: string }): void
  connected: boolean
}) {
  const {
    value,
    error,
  } = useCachedList<DeslopOverview>({
    key: OVERVIEW,
    connected,
    open: true,
    fetch: async () => await command({
      name: 'deslop',
      args: [],
    }) as unknown as DeslopOverview,
  })
  useEffect(
    () => {
      if (error) {
        notify({ text: error })
      }
    },
    [error],
  )

  const run = async ({
    from = command,
    args,
  }: {
    from?: Command
    args: string[]
  }) => {
    try {
      receiveValue({
        key: OVERVIEW,
        value: await from({
          name: 'deslop',
          args: [
            ...args,
            '--event-id',
            crypto.randomUUID(),
          ],
        }),
      })
    } catch (failure) {
      notify({ text: (failure as Error).message })
    }
  }

  const onOff = ({ on }: { on: boolean }) => on ? '--on' : '--off'

  if (!value) {
    return <p role="status" className="px-1 py-3 text-muted">{error ? '' : 'Loading projects…'}</p>
  }

  return (
    <>
      <PolisSection name="deslop in your projects" icon={<Icon name="project" size={ICON_SIZE.heading} />}>
        {value.projects.map(project => (
          <ProjectRow
            key={project.name}
            project={project}
            openCard={openCard}
            connected={connected}
            switchTo={({ on }) => run({
              args: [
                onOff({ on }),
                '--project',
                project.name,
              ],
            })}
            change={({ action }) => run({
              from: commandFor({ id: project.titans[0]! }),
              args: [
                action,
                '--project',
                project.name,
              ],
            })}
          />
        ))}
      </PolisSection>
      <PolisSection name="deslop for your Titans" icon={<Icon name={TITAN_MARK} size={ICON_SIZE.heading} />}>
        {titans.map(titan => (
          <Row key={titan.id} icon={titan.icon ?? TITAN_MARK} name={titanTitle(titan)}>
            <span className="ml-auto">
              <Switch
                label={`deslop for ${titanTitle(titan)}`}
                quiet
                checked={value.titans.find(({ id }) => id === titan.id)?.on ?? true}
                disabled={!connected}
                onChange={({ value: on }) => run({
                  from: commandFor({ id: titan.id }),
                  args: [
                    onOff({ on }),
                    '--whole-titan',
                  ],
                })}
              />
            </span>
          </Row>
        ))}
      </PolisSection>
    </>
  )
}
