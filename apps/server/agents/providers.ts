import { modelName, type ModelNames } from './model-name.ts'

export const PROVIDERS = {
  agent: {
    login: {
      variable: 'OTHRYS_AGENT_HOME',
      folder: '.othrys/agents',
    },
    provider: 'agent',
    name: 'Command agent',
    usageName: 'Agent',
    icon: 'terminal',
    skillPrefix: '/',
  },
  claude: {
    routineHelper: true,
    showsThinking: true,
    command: 'claude',
    transport: 'claude-sdk',
    install: 'https://code.claude.com/docs/en/overview',
    installCommand: 'curl -fsSL https://claude.ai/install.sh | bash',
    login: {
      variable: 'CLAUDE_CONFIG_DIR',
      folder: '.claude',
      command: 'claude auth login',
      setup: 'sign in to Claude Code (`claude`, then /login)',
      status: [
        'auth',
        'status',
      ],
    },
    provider: 'claude-code',
    name: 'Claude Code',
    usageName: 'Claude',
    icon: 'claude-code',
    skillPrefix: '/',
  },
  codex: {
    routineHelper: true,
    command: 'codex',
    transport: 'codex-app-server',
    install: 'https://developers.openai.com/codex/cli/',
    installCommand: 'npm install -g @openai/codex',
    login: {
      variable: 'CODEX_HOME',
      folder: '.codex',
      command: 'codex login',
      setup: 'sign in to Codex (`codex login`)',
      status: [
        'login',
        'status',
      ],
    },
    provider: 'codex',
    name: 'Codex',
    usageName: 'Codex',
    icon: 'codex',
    skillPrefix: '$',
  },
  pi: {
    withoutPlanWindows: true,
    showsThinking: true,
    command: 'pi',
    transport: 'pi-rpc',
    install: 'https://pi.dev/',
    installCommand: 'curl -fsSL https://pi.dev/install.sh | sh',
    login: {
      variable: 'PI_CODING_AGENT_DIR',
      folder: '.pi/agent',
      command: 'pi auth login <provider>',
      setup: 'sign in to Pi (`pi auth login <provider>`)',
    },
    provider: 'pi',
    name: 'Pi',
    usageName: 'Pi',
    icon: 'pi',
    skillPrefix: '/skill:',
  },
} as const

export type Harness = keyof typeof PROVIDERS
export type ProviderId = (typeof PROVIDERS)[Harness]['provider']

export const HARNESSES = Object.keys(PROVIDERS) as Harness[]
export const supportsRoutineHelper = ({ harness }: { harness: Harness }) =>
  'routineHelper' in PROVIDERS[harness]
export const showsThinking = ({ provider }: { provider?: string }) =>
  Object.values(PROVIDERS).some(known => known.provider === provider && 'showsThinking' in known)
export const DEFAULT_HARNESS: Harness = 'claude'
export const DEFAULT_PROVIDER = PROVIDERS[DEFAULT_HARNESS].provider

export const knownHarness = ({ name }: { name?: unknown }): Harness | undefined =>
  HARNESSES.find(harness => harness === name)

export const knownProvider = ({ name }: { name?: string }): ProviderId | undefined =>
  HARNESSES.map(harness => PROVIDERS[harness].provider).find(provider => provider === name)

export const harnessOf = ({ provider }: { provider?: string }): Harness =>
  provider === 'codex' || provider === 'pi' || provider === 'agent' ? provider : 'claude'

export const providerIdOf = ({ harness }: { harness: Harness }): ProviderId =>
  PROVIDERS[harness].provider

// A card send waiting for its turn names the agent it will reach; the server receipt and the page share it.
export function queuedAgentLabel({
  agent,
  names,
}: {
  agent: {
    harness: string
    model?: string
    effort?: string
  }
  names?: ModelNames
}) {
  const model = agent.model ? ` / ${modelName({
    model: agent.model,
    names,
  })}` : ''
  const effort = agent.effort ? ` · ${agent.effort}` : ''

  return `Queued · ${agent.harness}${model}${effort}`
}

export const providerLabel = ({ provider }: { provider?: string }) =>
  PROVIDERS[harnessOf({ provider })].name

export const skillPrefix = ({ provider }: { provider?: string }) =>
  PROVIDERS[harnessOf({ provider })].skillPrefix

export const fallbackAccount = ({ provider }: { provider: Harness }) => `${provider}:default`
