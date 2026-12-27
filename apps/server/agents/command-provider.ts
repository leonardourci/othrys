import { basename } from 'node:path'
import { readSettings } from '#settings/store.ts'
import { commandSessions } from './agent-command.ts'
import { acpModels, acpSessions } from './acp.ts'
import type { CommandAgent, Provider } from './provider.ts'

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
    asksOthrys({ env }) {
      return commandAgentOf({ env }).transport === 'acp'
    },
    async models({
      cwd,
      env,
    }) {
      const commandAgent = commandAgentOf({ env })

      if (commandAgent.transport === 'acp') {
        return acpModels({
          cwd,
          env,
          commandAgent,
        })
      }

      return commandAgent.models.map(value => ({
        value,
        label: value,
      }))
    },
    async defaults({ models }) {
      return models
    },
    ...configuredSessions({ stopGrace }),
  }
}

export function configuredSessions({ stopGrace }: { stopGrace?: number } = {}): Pick<Provider, 'open'> {
  const command = commandSessions({ stopGrace })
  const acp = acpSessions({ stopGrace })

  return {
    open({ ...options }) {
      return (options.commandAgent?.transport === 'acp' ? acp : command).open(options)
    },
  }
}
