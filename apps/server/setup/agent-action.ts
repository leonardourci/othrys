import type { DiscoveredAgent } from '#agents/discovery.ts'

export type AgentAction = DiscoveredAgent['actions'][number]

export const connectsAgent = ({ words }: { words: string[] }): boolean =>
  words[0] === 'setup' && words[1] === 'agent' && words[3] === 'connect'

// KEEP: a command with a blank, such as <provider>, needs a choice first.
export const canRun = ({
  command,
}: AgentAction): boolean => !command.includes('<')

export const isReady = ({
  installation,
  connection,
  auth,
}: DiscoveredAgent): boolean => installation === 'found' && connection === 'connected' && auth === 'ready'

export const isUsable = ({
  installation,
  connection,
  auth,
}: DiscoveredAgent): boolean =>
  installation === 'found' && connection === 'connected' && auth !== 'needs-sign-in'
