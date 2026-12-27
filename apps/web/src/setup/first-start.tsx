import { useState } from 'react'
import type { Found } from '#setup/found.ts'
import type { DiscoveredAgent } from '#agents/discovery.ts'
import type { Command } from '#web-connection/connection.ts'
import { useProjectsResource } from '#web-projects/project-resource.ts'
import { Button, Checkbox } from '#web-shared/ui/controls.tsx'
import { Disclosure } from '#web-shared/ui/disclosure-control.tsx'
import { AgentList } from './agent-line.tsx'
import { hasUsableAgent, useFound } from './use-found.ts'

const CHOSEN_AT_FIRST = 3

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

function Agents({
  found,
  command,
}: {
  found: Found
  command: Command
}) {
  const here = found.agents.filter(({ installation }) => installation !== 'missing')
  const missing = found.agents.filter(({ installation }) => installation === 'missing')

  const list = ({ agents }: { agents: DiscoveredAgent[] }) => (
    <AgentList agents={agents} computer={found.computer} command={command} />
  )

  if (!here.length) {
    return list({ agents: missing })
  }

  return (
    <div>
      {list({ agents: here })}
      {missing.length > 0 && (
        <Disclosure title="More agents" className="text-ui text-muted">
          {list({ agents: missing })}
        </Disclosure>
      )}
    </div>
  )
}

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
  const {
    found,
  } = useFound({
    command,
    connected,
  })
  const { mutate } = useProjectsResource({
    command,
    connected,
  })

  if (!found || hasProject && hasUsableAgent({ found })) {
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
      <Agents found={found} command={command} />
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
