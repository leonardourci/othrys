import { useState } from 'react'
import { PROVIDERS } from '#agents/providers.ts'
import type { Found, FoundAgent } from '#setup/found.ts'
import { CommandToRun } from '#web-accounts/sign-in.tsx'
import type { Command } from '#web-connection/connection.ts'
import { useProjectsResource } from '#web-projects/project-resource.ts'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { Button, Checkbox } from '#web-shared/ui/controls.tsx'
import { hasReadyAgent, useFound } from './use-found.ts'

const CHOSEN_AT_FIRST = 3

const COMMAND_NAMES = {
  'signed-out': 'Sign in',
  'missing': 'Install',
}

function AgentLine({ agent }: { agent: FoundAgent }) {
  return (
    <li className="flex min-h-7.5 flex-wrap items-center gap-x-2 text-ui">
      <Icon name={PROVIDERS[agent.harness].icon} size={ICON_SIZE.control} />
      <span className="font-medium">{agent.name}</span>
      {agent.state === 'ready' ? <span className="text-muted">Ready</span> : (
        <CommandToRun
          action={COMMAND_NAMES[agent.state]}
          command={agent.command}
        />
      )}
    </li>
  )
}

function ProjectChoice({
  projects,
  connected,
  add,
}: {
  projects: Found['projects']
  connected: boolean
  add({ paths }: { paths: string[] }): void
}) {
  const [
    chosen,
    setChosen,
  ] = useState(() => projects.slice(
    0,
    CHOSEN_AT_FIRST,
  ).map(({ path }) => path))
  const toggle = ({ path }: { path: string }) => setChosen(current => current.includes(path)
    ? current.filter(other => other !== path)
    : [
      ...current,
      path,
    ])
  const [only] = projects.filter(({ path }) => chosen.includes(path))
  const what = chosen.length === 1 ? only?.name : `${chosen.length} projects`

  return (
    <>
      <ul className="-mx-1 flex max-h-60 flex-col overflow-y-auto" aria-label="Projects on this computer">
        {projects.map(({
          name,
          path,
          shown,
        }) => (
          <li key={path}>
            <Checkbox
              label={name}
              detail={shown}
              checked={chosen.includes(path)}
              toggle={() => toggle({ path })}
            />
          </li>
        ))}
      </ul>
      <Button
        variant="primary"
        className="self-start"
        disabled={!connected || !chosen.length}
        onClick={() => add({ paths: chosen })}
      >{chosen.length ? `Add ${what}` : 'Add projects'}
      </Button>
    </>
  )
}

const shownAgents = ({ found }: { found: Found }) => {
  const installed = found.agents.filter(({ state }) => state !== 'missing')

  return installed.length ? installed : found.agents
}

// The first screen of a new installation: what this computer already has, one press to take it, and the message box below.
export function FirstStart({
  hasProject,
  command,
  connected,
  notify,
  ready,
}: {
  hasProject: boolean
  command: Command
  connected: boolean
  notify({ text }: { text: string }): void
  ready(): void
}) {
  const found = useFound({
    command,
    connected,
  })
  const { mutate } = useProjectsResource({
    command,
    connected,
  })

  if (!found || hasProject && hasReadyAgent({ found })) {
    return null
  }

  const add = async ({ paths }: { paths: string[] }) => {
    ready()

    try {
      for (const path of paths) {
        await mutate({
          args: [
            'add',
            path,
          ],
        })
      }
    } catch (error) {
      notify({ text: (error as Error).message })
    }
  }

  return (
    <section className="first-start mt-5 flex flex-col gap-3" aria-label="This computer">
      <ul className="flex flex-col">
        {shownAgents({ found }).map(agent => <AgentLine key={agent.harness} agent={agent} />)}
      </ul>
      {!hasProject && found.projects.length > 0 && (
        <ProjectChoice
          projects={found.projects}
          connected={connected}
          add={({ paths }) => void add({ paths })}
        />
      )}
    </section>
  )
}
