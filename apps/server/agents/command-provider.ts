import { basename } from 'node:path'
import { readSettings } from '#settings/store.ts'
import { commandSessions } from './agent-command.ts'
import type { CommandAgent, Provider } from './provider.ts'

// The command agent an account's environment names, as settings.json describes it now.
export function commandAgentOf({ env }: { env: NodeJS.ProcessEnv }): CommandAgent {
  const name = basename(env.OTHRYS_AGENT_HOME ?? '')
  const agent = readSettings().settings.agents[name]

  if (!agent) {
    throw new Error(`No command agent configured for ${name}`)
  }

  return agent
}

export function commandProvider({ stopGrace }: { stopGrace?: number } = {}): Provider {
  return {
    async models({ env }) {
      return commandAgentOf({ env }).models.map(value => ({
        value,
        label: value,
      }))
    },
    async defaults({ models }) {
      return models
    },
    ...commandSessions({ stopGrace }),
  }
}
