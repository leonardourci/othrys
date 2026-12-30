import type { AgentConfig } from '#workers/model.ts'
import type { Command } from '#web-connection/connection.ts'
import { useModels } from './agent-picker.tsx'
import { useModelName } from '#web-accounts/model-names.ts'
import { modelOptions } from '#web-accounts/model-options.ts'
import { resolvedAccount, useTitanDispatch } from '#web-accounts/heads-dispatch.ts'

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
  const nameModel = useModelName()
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
    picker.value ? nameModel({ model: picker.value }) : agent.harness,
    effort,
  ].filter(Boolean).join(', ')
}
