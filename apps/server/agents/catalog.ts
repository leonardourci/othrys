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
  signInCommand?: string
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
        signInCommand: 'command' in definition.login ? definition.login.command : undefined,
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
    signInCommand: 'opencode auth login',
    launch: [
      'opencode',
      'acp',
    ],
  },
  {
    id: 'gemini',
    label: 'Gemini CLI',
    icon: 'terminal',
    command: 'gemini',
    transport: 'acp',
    integration: 'native',
    install: 'https://geminicli.com/docs/get-started/installation/',
    installCommand: 'npm install -g @google/gemini-cli',
    signInCommand: 'gemini',
    launch: [
      'gemini',
      '--acp',
    ],
  },
  {
    id: 'qwen',
    label: 'Qwen Code',
    icon: 'terminal',
    command: 'qwen',
    transport: 'acp',
    integration: 'native',
    install: 'https://qwenlm.github.io/qwen-code-docs/en/users/quickstart/',
    installCommand: 'npm install -g @qwen-code/qwen-code',
    signInCommand: 'qwen',
    launch: [
      'qwen',
      '--acp',
    ],
  },
  {
    id: 'copilot',
    label: 'GitHub Copilot CLI',
    icon: 'terminal',
    command: 'copilot',
    transport: 'acp',
    integration: 'native',
    install: 'https://github.com/github/copilot-cli',
    installCommand: 'npm install -g @github/copilot',
    signInCommand: 'copilot login',
    launch: [
      'copilot',
      '--acp',
      '--stdio',
    ],
  },
  {
    id: 'kimi',
    label: 'Kimi Code',
    icon: 'terminal',
    command: 'kimi',
    transport: 'acp',
    integration: 'native',
    install: 'https://moonshotai.github.io/kimi-code/en/guides/getting-started.html',
    installCommand: 'npm install -g @moonshot-ai/kimi-code',
    signInCommand: 'kimi login',
    launch: [
      'kimi',
      'acp',
    ],
  },
  {
    id: 'droid',
    label: 'Droid',
    icon: 'terminal',
    command: 'droid',
    transport: 'acp',
    integration: 'native',
    install: 'https://docs.factory.com/droid-cli/quickstart',
    installCommand: 'curl -fsSL https://app.factory.ai/cli | sh',
    signInCommand: 'droid',
    launch: [
      'droid',
      'exec',
      '--output-format',
      'acp',
    ],
  },
  {
    id: 'goose',
    label: 'Goose',
    icon: 'terminal',
    command: 'goose',
    transport: 'acp',
    integration: 'native',
    install: 'https://goose-docs.ai/docs/getting-started/installation',
    installCommand: 'curl -fsSL https://github.com/aaif-goose/goose/releases/download/stable/download_cli.sh | CONFIGURE=false bash',
    signInCommand: 'goose configure',
    launch: [
      'goose',
      'acp',
    ],
  },
  {
    id: 'crush',
    label: 'Crush',
    icon: 'terminal',
    command: 'crush',
    transport: 'acp',
    integration: 'native',
    install: 'https://github.com/charmbracelet/crush',
    installCommand: 'npm install -g @charmland/crush',
    signInCommand: 'crush login',
    launch: [
      'crush',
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
  return Object.keys(agents).find(name => matches({
    definition,
    agent: agents[name]!,
  }))
}

const matches = ({
  definition,
  agent,
}: {
  definition: AgentDefinition
  agent: CommandAgent
}): boolean =>
  agent.transport === definition.transport
  && agent.command.length === definition.launch.length
  && agent.command.every((
    part,
    index,
  ) => part === definition.launch[index])

export const catalogDefinition = ({
  agent,
}: { agent: CommandAgent }): AgentDefinition | undefined =>
  AGENT_CATALOG.find(definition => matches({
    definition,
    agent,
  }))
