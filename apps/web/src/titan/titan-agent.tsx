import { useTitanDispatch } from '#web-accounts/heads-dispatch.ts'
import type { TitanState } from '#store/model.ts'
import type { AgentConfig } from '#workers/model.ts'
import { AgentPickers } from '#web-agents/agent-pickers.tsx'
import type { Command } from '#web-connection/connection.ts'
import { useAgentDiscovery } from '#web-setup/agent-discovery.ts'

export function TitanAgent({
  state,
  command,
  connected,
  notify,
}: {
  state: TitanState
  command: Command
  connected: boolean
  notify({ text }: { text: string }): void
}) {
  const {
    effective,
  } = useTitanDispatch({ command })
  const discovery = useAgentDiscovery({
    command,
    connected,
  })
  const rule = effective?.dispatch.rules?.titan?.candidates[0] ?? effective?.dispatch.default?.[0]
  const agent = state.config?.titan.agent ?? rule ?? state.titanAgent

  const hasAgent = discovery.value?.agents.some(found => found.installation === 'found' && found.connection === 'connected')

  const noAgent = discovery.value !== undefined && !hasAgent && !state.titanAgent

  if (!agent || noAgent) {
    return null
  }

  const save = ({ next }: { next: AgentConfig }) => {
    void command({
      name: 'titan-agent',
      args: [JSON.stringify(next)],
    })
      .catch((error: Error) => notify({ text: error.message }))
  }

  return (
    <AgentPickers
      label="Titan agent settings"
      foldable
      agent={agent}
      lastUsed={state.titanAgent}
      command={command}
      connected={connected}
      fastNote="Applies from the next turn. It also applies to every agent this Titan starts, heads dispatch workers and the routine helper alike, where their model has Fast."
      onChange={save}

    />
  )
}
