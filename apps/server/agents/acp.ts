import { commandSessions } from './agent-command.ts'
import type { CommandAgent, Provider, ModelOption } from './provider.ts'

// KEEP: These entrypoints let the failure proof compile while retaining the pre-ACP command behavior.
export async function acpModels({ commandAgent }: { cwd: string; env: NodeJS.ProcessEnv; commandAgent: CommandAgent }): Promise<ModelOption[]> {
  return commandAgent.models.map(value => ({ value, label: value }))
}

export function acpSessions({ stopGrace }: { stopGrace?: number } = {}): Pick<Provider, 'open'> {
  return commandSessions({ stopGrace })
}
