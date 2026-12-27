import { HARNESSES, PROVIDERS, type Harness } from './providers.ts'
import type { CommandAgent } from './provider.ts'

export interface AgentDefinition {
  id: string
  label: string
  icon: string
  command: string
  transport: string
  integration: 'native' | 'upstream-adapter' | 'community-adapter' | 'command'
  harness?: Harness
  install?: string
  installCommand?: string
  launch: string[]
}

export const AGENT_CATALOG: AgentDefinition[] = [
  ...HARNESSES.flatMap(harness => {
    const definition = PROVIDERS[harness]

    if (!('command' in definition)) {
      return []
    }

    return [
      {
        id: harness,
        label: definition.name,
        icon: definition.icon,
        command: definition.command,
        transport: definition.transport,
        integration: 'native' as const,
        harness,
        install: definition.install,
        installCommand: definition.installCommand,
        launch: [definition.command],
      },
    ]
  }),
  {
    id: 'opencode',
    label: 'OpenCode',
    icon: 'terminal',
    command: 'opencode',
    transport: 'acp',
    integration: 'native',
    install: 'https://opencode.ai/docs/',
    installCommand: 'npm install -g @opencode/cli',
    launch: [
      'opencode',
      'acp',
    ],
  },
]

export function catalogAccount({
  definition,
  agents,
}: {
  definition: AgentDefinition
  agents: Record<string, CommandAgent>
}): string | undefined {
  return Object.keys(agents).find(name => {
    const agent = agents[name]!

    return agent.transport === definition.transport
      && agent.command.length === definition.launch.length
      && agent.command.every((
        part,
        index,
      ) => part === definition.launch[index])
  })
}
