import type { DiscoveredAgent } from '#agents/discovery.ts'

export type AgentAction = DiscoveredAgent['actions'][number]

// Othrys runs an installation or a sign-in by itself. A command with a blank, such as <provider>, needs a choice first.
export const canRun = ({
  type,
  command,
}: AgentAction): boolean => type !== 'connect' && !command.includes('<')

// An agent Othrys drives and that needs nothing more. Its sign-in may be unknown, as with a command of the owner's own.
export const isReady = ({
  installation,
  connection,
  auth,
}: DiscoveredAgent): boolean => installation === 'found' && connection === 'connected' && auth !== 'needs-sign-in'
