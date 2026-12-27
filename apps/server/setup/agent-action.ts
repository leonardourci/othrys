export interface AgentAction {
  type: 'install' | 'sign-in' | 'connect'
  // What the action runs, as somebody would type it.
  command: string
}

// Othrys runs an installation or a sign-in by itself. A command with a blank, such as <provider>, needs a choice first.
export const canRun = ({
  type,
  command,
}: AgentAction): boolean => type !== 'connect' && !command.includes('<')
