import { useState } from 'react'
import { canRun, isReady, type AgentAction } from '#setup/agent-action.ts'
import type { DiscoveredAgent } from '#agents/discovery.ts'
import { failureText } from '#web-accounts/account-row.tsx'
import type { Command } from '#web-connection/connection.ts'
import type { Found } from '#setup/found.ts'
import { hasIcon, ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { Button } from '#web-shared/ui/controls.tsx'
import { CopyButton } from '#web-shared/ui/copy-button.tsx'
import { agentRowKey, receiveFound } from './agent-discovery.ts'
import { AgentLimitations } from '#web-agents/agent-limitations.tsx'
import { dispatchDocument } from '#web-accounts/dispatch-resource.ts'

const WORDS: Record<AgentAction['type'], {
  name: string
  running: string
}> = {
  'install': {
    name: 'Install',
    running: 'Installing…',
  },
  'sign-in': {
    name: 'Sign in',
    running: 'Waiting for your browser…',
  },
  'connect': {
    name: 'Connect',
    running: 'Connecting…',
  },
}
const THIS_COMPUTER = [
  'localhost',
  '127.0.0.1',
  '[::1]',
]

const stateText = ({ agent }: { agent: DiscoveredAgent }): string => {
  if (agent.installation === 'missing') {
    return 'Not installed'
  }

  if (isReady(agent)) {
    return 'Ready'
  }

  return agent.auth === 'needs-sign-in' ? 'Sign-in needed' : 'Sign-in unknown'
}

export const AgentStatus = ({ agent }: { agent: DiscoveredAgent }) => <span className="text-meta text-muted">{stateText({ agent })}</span>

function Action({
  agent,
  action,
  computer,
  command,
}: {
  agent: DiscoveredAgent
  action: AgentAction
  computer: string
  command: Command
}) {
  const [
    working,
    setWorking,
  ] = useState(false)
  const [
    problem,
    setProblem,
  ] = useState<string>()
  const {
    name,
    running,
  } = WORDS[action.type]
  const elsewhere = !THIS_COMPUTER.includes(location.hostname)
  const label = elsewhere ? `${name} on ${computer}` : name

  const run = async () => {
    setWorking(true)
    setProblem(undefined)

    try {
      const answer = await command({
        name: 'setup',
        args: [
          'agent',
          agent.id,
          action.type,
          '--event-id',
          crypto.randomUUID(),
          ...agent.account ? [
            '--account',
            agent.account,
          ] : [],
        ],
      })
      const found = answer as unknown as Found

      if (found.dispatchDocument) {
        dispatchDocument().receive({ state: found.dispatchDocument })
      }

      receiveFound({ found })
    } catch (error) {
      setProblem(failureText({ error }))
    } finally {
      setWorking(false)
    }
  }

  return (
    <>
      {canRun(action) && (
        <Button
          variant="surface"
          className="ml-auto text-meta"
          aria-label={`${label}: ${agent.label}`}
          disabled={working}
          onClick={() => void run()}
        >{working ? running : label}
        </Button>
      )}
      <span className="flex min-w-0 basis-full items-center gap-1 text-meta text-muted">
        <code className="min-w-0 truncate font-mono">{action.command}</code>
        <CopyButton label={`Copy the command: ${name} ${agent.label}`} text={() => action.command} />
      </span>
      {problem && <p className="basis-full text-meta text-red" role="alert">{problem}</p>}
    </>
  )
}

export function AgentActions({
  agent,
  computer,
  command,
}: {
  agent: DiscoveredAgent
  computer: string
  command: Command
}) {
  const [action] = agent.actions

  return action ? (
    <Action
      agent={agent}
      action={action}
      computer={computer}
      command={command}
    />
  ) : null
}

export const AgentList = ({
  agents,
  computer,
  command,
}: {
  agents: DiscoveredAgent[]
  computer: string
  command: Command
}) => (
  <ul className="flex flex-col gap-1">
    {agents.map(agent => (
      <AgentLine
        key={agentRowKey({ agent })}
        agent={agent}
        computer={computer}
        command={command}
      />
    ))}
  </ul>
)

export function AgentLine({
  agent,
  computer,
  command,
}: {
  agent: DiscoveredAgent
  computer: string
  command: Command
}) {
  return (
    <li className="flex min-h-9 flex-wrap items-center gap-x-2 text-ui">
      <Icon name={hasIcon({ name: agent.icon }) ? agent.icon : 'terminal'} size={ICON_SIZE.control} />
      <span className="font-medium">{agent.label}</span>
      <AgentStatus agent={agent} />
      <AgentActions agent={agent} computer={computer} command={command} />
      <AgentLimitations agent={agent} />
    </li>
  )
}
