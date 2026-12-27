import type { DiscoveredAgent } from '#agents/discovery.ts'

export type AgentAction = DiscoveredAgent['actions'][number]

// KEEP: a command with a blank, such as <provider>, needs a choice first.
export const canRun = ({
  type,
  command,
}: AgentAction): boolean => type !== 'connect' && !command.includes('<')

export const isReady = ({
  installation,
  connection,
  auth,
}: DiscoveredAgent): boolean => installation === 'found' && connection === 'connected' && auth !== 'needs-sign-in'
