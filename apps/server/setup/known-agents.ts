import { hostname, homedir } from 'node:os'
import { delimiter, join } from 'node:path'
import { installedAgents, rememberSignIn, usableAgents } from '#accounts/agents-here.ts'
import { nativeAccounts, onTemplate, type Account, type Harness } from '#accounts/dispatch-config.ts'
import { signInFor } from '#accounts/login-command.ts'
import { loginStatus } from '#accounts/login-status.ts'
import { accountsChanged } from '#accounts/usage.service.ts'
import { PROVIDERS } from '#agents/providers.ts'
import { findProgram } from '#app/find-program.ts'
import { runProcess } from '#app/run-process.ts'
import { addShellPath } from '#app/shell-path.ts'
import { readSettingsFile } from '#settings/file.ts'
import { TitanError } from '#store/errors.ts'

const ACTION_TIMEOUT_MS = 10 * 60_000

const INSTALL: Partial<Record<Harness, string>> = {
  claude: 'curl -fsSL https://claude.ai/install.sh | bash',
  codex: 'curl -fsSL https://chatgpt.com/codex/install.sh | sh',
}

export interface AgentAction {
  kind: 'install' | 'sign-in'
  // What the action runs, as somebody would type it.
  command: string
  // False for a command that needs an answer in a terminal, which the page only offers to copy.
  runs: boolean
}

// What Othrys knows about one agent, whether it is on this computer or not.
export interface KnownAgent {
  id: string
  label: string
  icon: string
  transport: 'native' | 'command'
  integration: 'native' | 'adapter' | 'command'
  installation: 'found' | 'missing' | 'unrecognized'
  connection: 'connected' | 'available'
  auth: 'ready' | 'needs-sign-in' | 'unknown'
  version?: string
  account?: string
  actions: AgentAction[]
  limitations: string[]
}

export const thisComputer = () => hostname().replace(
  /\.(local|lan|home)$/,
  '',
)

const canUse = ({
  installation,
  connection,
  auth,
}: KnownAgent) => installation === 'found' && connection === 'connected' && auth !== 'needs-sign-in'

// What the person can use comes first, then what needs a sign-in, what can be connected, and what is not installed.
function place({ agent }: { agent: KnownAgent }): number {
  if (canUse(agent)) {
    return 0
  }

  if (agent.installation === 'missing') {
    return 3
  }

  return agent.connection === 'connected' ? 1 : 2
}

async function nativeAgent({
  name,
  account,
}: {
  name: string
  account: Account
}): Promise<KnownAgent> {
  const harness = account.provider
  const {
    name: label,
    icon,
  } = PROVIDERS[harness]
  const isInstalled = findProgram({ command: harness }) !== undefined
  const login = isInstalled ? await loginStatus({ account }) : undefined
  const install = INSTALL[harness]
  const signIn = signInFor({ account })
  const actions: AgentAction[] = []

  rememberSignIn({
    harness,
    isSignedOut: login === 'signed-out',
  })

  if (!isInstalled && install) {
    actions.push({
      kind: 'install',
      command: install,
      runs: true,
    })
  } else if (login === 'signed-out' && signIn) {
    actions.push({
      kind: 'sign-in',
      command: signIn,
      runs: !signIn.includes('<'),
    })
  }

  return {
    id: harness,
    label,
    icon,
    transport: 'native',
    integration: 'native',
    installation: isInstalled ? 'found' : 'missing',
    connection: 'connected',
    auth: login === 'signed-out' ? 'needs-sign-in' : login ? 'ready' : 'unknown',
    account: name,
    actions,
    limitations: [],
  }
}

// ponytail: only the agents Othrys drives today; the catalog of task-7e151635 replaces this source with the same shape.
export async function knownAgents(): Promise<KnownAgent[]> {
  // Somebody may have installed one in a terminal, in a folder that only the shell knows.
  if (!installedAgents().length) {
    await addShellPath()
  }

  const usableBefore = usableAgents().join()
  const native = await Promise.all(Object.entries(nativeAccounts()).map(([
    name,
    account,
  ]) => nativeAgent({
    name,
    account,
  })))

  if (onTemplate() && usableAgents().join() !== usableBefore) {
    accountsChanged()
  }

  const commands = Object.entries(readSettingsFile().document.global.agents ?? {}).map(([
    name,
    {
      label,
      command,
    },
  ]): KnownAgent => ({
    id: `agent:${name}`,
    label: label ?? name,
    icon: PROVIDERS.agent.icon,
    transport: 'command',
    integration: 'command',
    installation: findProgram({ command: command[0]! }) ? 'found' : 'missing',
    connection: 'connected',
    auth: 'unknown',
    account: `agent:${name}`,
    actions: [],
    limitations: [],
  }))

  return [
    ...native,
    ...commands,
  ].toSorted((
    left,
    right,
  ) => place({ agent: left }) - place({ agent: right }))
}

const running = new Map<string, Promise<void>>()

async function run({
  id,
  kind,
}: {
  id: string
  kind: string
}): Promise<void> {
  const agent = (await knownAgents()).find(agent => agent.id === id)
  const action = agent?.actions.find(action => action.kind === kind && action.runs)

  if (!agent || !action) {
    throw new TitanError({
      code: 'NOT_FOUND',
      message: `${agent?.label ?? id} has nothing to ${kind === 'install' ? 'install' : 'sign in to'} now`,
    })
  }

  const { status } = await runProcess({
    command: '/bin/sh',
    args: [
      '-c',
      action.command,
    ],
    timeout: ACTION_TIMEOUT_MS,
    cacheMs: 0,
  })

  if (status !== 0) {
    throw new TitanError({
      code: 'UNAVAILABLE',
      message: `${agent.label} could not be ${kind === 'install' ? 'installed' : 'signed in'}`,
      help: [`Run \`${action.command}\` in a terminal to see why`],
    })
  }

  // Installers put their program where the next terminal finds it.
  process.env.PATH = [
    process.env.PATH,
    join(
      homedir(),
      '.local/bin',
    ),
  ].filter(Boolean).join(delimiter)
  await addShellPath()
  accountsChanged()
}

// Two presses, or two open pages, share one run.
export function runAgentAction({
  id,
  kind,
}: {
  id: string
  kind: string
}): Promise<void> {
  const key = `${id} ${kind}`
  const started = running.get(key) ?? run({
    id,
    kind,
  }).finally(() => running.delete(key))
  running.set(
    key,
    started,
  )

  return started
}
