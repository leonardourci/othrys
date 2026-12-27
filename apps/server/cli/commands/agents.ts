import { defineCommand } from '#cli/define-command.ts'
import { discoverAgents, type DiscoveredAgent } from '#agents/discovery.ts'

export const agentsCommand = defineCommand({
  name: 'agents',
  summary: 'Lists the coding agents on this computer and what is known about their sign-in.',
  example: 'othrys agents',
  flags: {
    actor: {
      type: 'string',
      description: 'The caller’s identity.',
    },
  },
  run: async (): Promise<{ agents: DiscoveredAgent[] }> => ({ agents: await discoverAgents() }),
})
