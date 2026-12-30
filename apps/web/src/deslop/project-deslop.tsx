import { useDisclosure } from '#web-shared/ui/disclosure.ts'
import { useEffect, useState, type ReactNode } from 'react'
import type { DeslopConfigFile, DeslopProject, DeslopProjectDetails } from '#deslop/model.ts'
import type { Command } from '#web-connection/connection.ts'
import { useCachedList } from '#web-shared/cached-list.ts'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { ChipButton } from '#web-shared/ui/chip.tsx'
import { Button, Switch } from '#web-shared/ui/controls.tsx'
import { relativeTime } from '#web-tasks/brief.ts'
import { ProjectConfiguration } from './project-configuration.tsx'
import { ProjectSetUp } from './project-set-up.tsx'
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
  }): Promise<boolean>
}

const fileName = ({ path }: { path: string }) => path.slice(path.lastIndexOf('/') + 1)

function deslopStatus({ project }: { project: DeslopProject }): string {
  if (!project.config) {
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
      <dd className="m-0 truncate">{children}</dd>
    </div>
  )
}

function TwoLines({
  first,
  second = '\u00a0',
}: {
  first: ReactNode
  second?: string
}) {
  return (
    <>
      <span className="block truncate">{first}</span>
      <span className="block truncate text-meta text-muted">{second}</span>
    </>
  )
}

const PALE = 'opacity-60'

function LastReview({ last }: { last: DeslopProjectDetails['last'] }) {
  if (!last) {
    return <TwoLines first="None yet" />
  }

  const age = relativeTime({
    at: last.at,
    now: Date.now(),
    compact: true,
  })

  return (
    <TwoLines
      first={(
        <span className="flex items-center gap-1.5">
          <ReviewMark review={last} />
          {reviewLook({ review: last }).text}
        </span>
      )}
      second={`${last.name} · ${age}`}
    />
  )
}

function Facts({
  project,
  config,
  details,
  failed,
}: {
  project: DeslopProject
  config: DeslopConfigFile
  details?: DeslopProjectDetails
  failed: boolean
}) {
  const standIn = <span className={PALE}>{failed ? 'Not known' : '…'}</span>
  const required = details?.required ? 'Asks for deslop' : 'Does not ask'

  return (
    <dl
      className="m-0 grid grid-cols-2 gap-x-4 gap-y-2.5 border-b border-line bg-raised px-5 py-3.5 phone:grid-cols-4"
      aria-busy={!details && !failed}
    >
      <Fact name="Version">{project.version ?? 'Not in package.json'}</Fact>
      <Fact name="Configuration">
        <TwoLines
          first={<code className="font-mono text-code">{fileName(config)}</code>}
          second={config.inRepository ? 'in the repository' : 'only on this computer'}
        />
      </Fact>
      <Fact name="GitHub, before a merge">{details ? required : standIn}</Fact>
      <Fact name="Last review">
        {details ? <LastReview last={details.last} /> : <TwoLines first={standIn} />}
      </Fact>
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
  start(): Promise<boolean>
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

  if (update === undefined) {
    return null
  }

  return (
    <Button
      variant="surface"
      disabled={!connected || starting}
      onClick={async () => {
        setStarting(true)
        await start()
        setStarting(false)
      }}
    >{starting ? 'Starting a task…' : `Update to ${update}`}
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
    open: project.config !== undefined,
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
  const [
    settingUp,
    toggleSettingUp,
  ] = useDisclosure({ initial: false })
  const start = ({ args }: { args: string[] }) => change({
    from: commandFor({ id: project.titans[0]! }),
    args: [
      ...args,
      '--project',
      project.name,
    ],
  })
  const changeButton = (
    <ProjectChange
      project={project}
      start={() => start({ args: ['--update'] })}
      openCard={openCard}
      connected={connected}
    />
  )

  if (!project.config && !project.task && settingUp) {
    return (
      <ProjectSetUp
        project={project.name}
        command={command}
        accept={({
          text,
          here,
        }) => start({
          args: [
            '--set-up',
            '--configuration',
            text,
            ...here ? ['--on-this-computer'] : [],
          ],
        })}
        connected={connected}
        notify={notify}
      />
    )
  }

  if (!project.config) {
    return (
      <div className="flex flex-col items-start gap-2.5 px-5 py-4">
        <b>deslop is not used here</b>
        <p className="m-0 text-muted">It reads each finished change, fixes what is wrong and asks about the rest.</p>
        {project.task
          ? changeButton
          : <Button variant="primary" disabled={!connected} onClick={() => toggleSettingUp()}>Set up</Button>}
      </div>
    )
  }

  return (
    <>
      <Facts
        project={project}
        config={project.config}
        details={details}
        failed={error !== undefined}
      />
      <div className="mt-4 flex min-h-8.5 items-center gap-3 px-5">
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
        <span className="ml-auto flex min-w-0">{changeButton}</span>
      </div>
      <p className="m-0 px-5 pt-2.5 pb-4 text-muted">
        {project.on
          ? 'Workers run it on each finished change, and cards say how it went.'
          : 'Workers are told not to run it, and cards say nothing about it.'}
      </p>
      <ProjectConfiguration
        project={project.name}
        command={command}
        connected={connected}
        notify={notify}
      />
    </>
  )
}

export function DeslopStatus({ project }: { project: DeslopProject }) {
  return (
    <span className="flex items-center gap-1.5 text-meta text-muted">
      {project.config && <Icon name={project.on ? 'check' : 'minus'} size={ICON_SIZE.inline} />}
      {deslopStatus({ project })}
    </span>
  )
}
