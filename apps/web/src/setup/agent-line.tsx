import { useState } from 'react'
import { canRun, isReady, type AgentAction } from '#setup/agent-action.ts'
import type { DiscoveredAgent } from '#agents/discovery.ts'
import { failureText } from '#web-accounts/account-row.tsx'
import type { Command } from '#web-connection/connection.ts'
import { hasIcon, ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { Button } from '#web-shared/ui/controls.tsx'
import { CopyButton } from '#web-shared/ui/copy-button.tsx'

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

const stateText = ({
  agent,
  action,
}: {
  agent: DiscoveredAgent
  action?: AgentAction
}): string | undefined => {
  if (action) {
    return undefined
  }

  return isReady(agent) ? 'Ready' : 'Not installed'
}

function Action({
  agent,
  action,
  computer,
  command,
  done,
}: {
  agent: DiscoveredAgent
  action: AgentAction
  computer: string
  command: Command
  done(): void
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
      await command({
        name: 'setup',
        args: [
          'agent',
          agent.id,
          action.type,
          ...agent.account ? [
            '--account',
            agent.account,
          ] : [],
        ],
      })
      done()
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

export function AgentLine({
  agent,
  computer,
  command,
  done,
}: {
  agent: DiscoveredAgent
  computer: string
  command: Command
  done(): void
}) {
  const [action] = isReady(agent) ? [] : agent.actions

  return (
    <li className="flex min-h-9 flex-wrap items-center gap-x-2 text-ui">
      <Icon name={hasIcon({ name: agent.icon }) ? agent.icon : 'terminal'} size={ICON_SIZE.control} />
      <span className="font-medium">{agent.label}</span>
      <span className="text-muted">{stateText({
        agent,
        action,
      })}
      </span>
      {action && (
        <Action
          agent={agent}
          action={action}
          computer={computer}
          command={command}
          done={done}
        />
      )}
    </li>
  )
}
