import type { AgentConfig } from '#workers/model.ts'
import type { Command } from '#web-app/connection.ts'
import { useModels } from './agent-picker.tsx'
import { modelOptions } from './model-options.ts'
import { resolvedAccount, useTitanDispatch } from './heads-dispatch.ts'

// The agent as its pickers name it, such as "Opus 5.5, high", for places that show no pickers.
export function useAgentLabel({
  agent,
  command,
  connected,
}: {
  agent: AgentConfig
  command: Command
  connected: boolean
}) {
  const { effective } = useTitanDispatch({ command })
  const account = resolvedAccount({
    effective,
    agent,
  })
  const catalog = useModels({
    harness: agent.harness,
    account,
    folder: account ? effective?.accounts[account]?.folder : undefined,
    command,
    connected: connected && !!account,
  })
  const picker = modelOptions({
    models: catalog.models ?? [],
    selected: agent.model,
  })
  const model = picker.options.find(option => option.value === picker.value)
  const effort = agent.effort ?? model?.defaultEffort

  return [
    model?.label ?? agent.model ?? agent.harness,
    effort,
  ].filter(Boolean).join(', ')
}
