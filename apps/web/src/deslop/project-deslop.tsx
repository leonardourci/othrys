import { useEffect, useState, type ReactNode } from 'react'
import type { DeslopProject, DeslopProjectDetails } from '#deslop/model.ts'
import type { Command } from '#web-connection/connection.ts'
import { useCachedList } from '#web-shared/cached-list.ts'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { ChipButton } from '#web-shared/ui/chip.tsx'
import { Button, Switch } from '#web-shared/ui/controls.tsx'
import { relativeTime } from '#web-tasks/brief.ts'
import { ReviewMark } from './review-mark.tsx'
import { reviewLook } from './review-words.ts'

export interface OpenCard {
  ({
    titanId,
    id,
  }: {
    titanId: string
    id: string
  }): void
}

export interface ChangeDeslop {
  ({
    from,
    args,
  }: {
    from?: Command
    args: string[]
  }): Promise<void>
}

const fileName = ({ path }: { path: string }) => path.slice(path.lastIndexOf('/') + 1)

export function deslopStatus({ project }: { project: DeslopProject }): string {
  if (!project.uses) {
    return 'deslop not used'
  }

  return project.on ? `deslop ${project.version ?? 'in use'}` : 'deslop off'
}

function Fact({
  name,
  children,
}: {
  name: string
  children: ReactNode
}) {
  return (
    <div className="min-w-0">
      <dt className="text-meta text-muted">{name}</dt>
      <dd className="m-0 flex flex-wrap items-center gap-1.5 wrap-anywhere">{children}</dd>
    </div>
  )
}

function LastReview({ last }: { last: DeslopProjectDetails['last'] }) {
  if (!last) {
    return 'None yet'
  }

  const age = relativeTime({
    at: last.at,
    now: Date.now(),
    compact: true,
  })

  return (
    <>
      <ReviewMark review={last} />
      {reviewLook({ review: last }).text}
      <span className="text-meta text-muted">{`${last.name} · ${age}`}</span>
    </>
  )
}

function Facts({
  project,
  details,
}: {
  project: DeslopProject
  details: DeslopProjectDetails
}) {
  const { config } = details

  return (
    <dl className="m-0 grid grid-cols-2 gap-x-4 gap-y-2.5 border-b border-line bg-raised px-5 py-3.5 phone:grid-cols-4">
      <Fact name="Version">{project.version ?? 'Not in package.json'}</Fact>
      <Fact name="Configuration">
        {config && (
          <span>
            <code className="font-mono text-code">{fileName(config)}</code>
            <span className="block text-meta text-muted">{config.inRepository ? 'in the repository' : 'only on this computer'}</span>
          </span>
        )}
      </Fact>
      <Fact name="GitHub, before a merge">{details.required ? 'Asks for deslop' : 'Does not ask'}</Fact>
      <Fact name="Last review"><LastReview last={details.last} /></Fact>
    </dl>
  )
}

function ProjectChange({
  project,
  start,
  openCard,
  connected,
}: {
  project: DeslopProject
  start({ action }: { action: '--update' | '--set-up' }): Promise<void>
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

  if (task) {
    return (
      <ChipButton
        icon="task-card"
        onClick={() => openCard({
          titanId: task.titan,
          id: task.id,
        })}
      >{task.title}
      </ChipButton>
    )
  }

  if (project.uses && update === undefined) {
    return null
  }

  const label = project.uses ? `Update to ${update}` : 'Set up'

  return (
    <Button
      variant={project.uses ? 'surface' : 'primary'}
      disabled={!connected || starting}
      onClick={async () => {
        setStarting(true)
        await start({ action: project.uses ? '--update' : '--set-up' })
        setStarting(false)
      }}
    >{starting ? 'Starting a task…' : label}
    </Button>
  )
}

export function ProjectDeslop({
  project,
  command,
  commandFor,
  change,
  openCard,
  notify,
  connected,
}: {
  project: DeslopProject
  command: Command
  commandFor({ id }: { id: string }): Command
  change: ChangeDeslop
  openCard: OpenCard
  notify({ text }: { text: string }): void
  connected: boolean
}) {
  const {
    value: details,
    error,
  } = useCachedList<DeslopProjectDetails>({
    key: `deslop-project:${project.name}`,
    connected,
    open: project.uses,
    fetch: async () => await command({
      name: 'deslop',
      args: [
        '--project',
        project.name,
      ],
    }) as unknown as DeslopProjectDetails,
  })
  useEffect(
    () => {
      if (error) {
        notify({ text: error })
      }
    },
    [error],
  )
  const start = ({ action }: { action: '--update' | '--set-up' }) => change({
    from: commandFor({ id: project.titans[0]! }),
    args: [
      action,
      '--project',
      project.name,
    ],
  })
  const changeButton = (
    <ProjectChange
      project={project}
      start={start}
      openCard={openCard}
      connected={connected}
    />
  )

  if (!project.uses) {
    return (
      <div className="flex flex-col items-start gap-2.5 px-5 py-4">
        <b>deslop is not used here</b>
        <p className="m-0 text-muted">It reads each finished change, fixes what is wrong and asks about the rest.</p>
        {changeButton}
      </div>
    )
  }

  return (
    <>
      {details
        ? <Facts project={project} details={details} />
        : <p role="status" className="m-0 px-5 py-4 text-muted">{error ? '' : 'Looking at the project…'}</p>}
      <div className="flex flex-wrap items-center gap-3 px-5 py-4">
        <Switch
          label={`deslop in ${project.name}`}
          caption="Review with deslop"
          checked={project.on}
          disabled={!connected}
          onChange={({ value }) => change({
            args: [
              value ? '--on' : '--off',
              '--project',
              project.name,
            ],
          })}
        />
        <span className="ml-auto">{changeButton}</span>
        {!project.on && (
          <p className="m-0 w-full text-muted">
            Workers are told not to run it, and cards say nothing about it.
            {details?.required && ' GitHub still asks for deslop before a merge here.'}
          </p>
        )}
      </div>
    </>
  )
}

export function DeslopStatus({ project }: { project: DeslopProject }) {
  return (
    <span className="flex items-center gap-1.5 text-meta text-muted">
      {project.uses && <Icon name={project.on ? 'check' : 'minus'} size={ICON_SIZE.inline} />}
      {deslopStatus({ project })}
    </span>
  )
}
