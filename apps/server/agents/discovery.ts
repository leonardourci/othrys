import { existsSync } from 'node:fs'
import { findProgram } from '#app/find-program.ts'
import { installedAgents } from '#accounts/agents-here.ts'
import { shellWord, signInFor } from '#accounts/login-command.ts'
import { loginStatus } from '#accounts/login-status.ts'
import { lastReading } from '#accounts/usage.service.ts'
import type { AccountReading } from '#accounts/reading.ts'
import { defaultLogin, effectiveDispatch, loginFolder, type Account } from '#accounts/dispatch-config.ts'
import { readSettings } from '#settings/store.ts'
import { readSettingsFile } from '#settings/file.ts'
import { AGENT_CATALOG, catalogAccount, type AgentDefinition } from './catalog.ts'
import { PROVIDERS } from './providers.ts'

export interface DiscoveredAgent {
  id: string
  label: string
  icon: string
  transport: string
  integration: AgentDefinition['integration']
  installation: 'found' | 'missing' | 'unrecognized'
  connection: 'connected' | 'available'
  auth: 'ready' | 'needs-sign-in' | 'unknown'
  account?: string
  signInCommand?: string
  actions: {
    type: 'connect' | 'sign-in' | 'install'
    command: string
  }[]
  limitations: {
    feature: string
    text: string
  }[]
}

interface DiscoveryRequest {
  definition: AgentDefinition
  found: boolean
  name?: string
  account?: Account
}

function authentication({
  status,
  reading,
}: {
  status?: 'signed-in' | 'signed-out'
  reading?: AccountReading
}): DiscoveredAgent['auth'] {
  if (status === 'signed-in') {
    return 'ready'
  }

  if (status === 'signed-out') {
    return 'needs-sign-in'
  }

  if (!reading || reading.failed) {
    return 'unknown'
  }

  if (reading.auth === 'usable') {
    return 'ready'
  }

  return reading.auth === 'signed-out' ? 'needs-sign-in' : 'unknown'
}

async function discover({
  definition,
  found,
  name,
  account,
}: DiscoveryRequest): Promise<DiscoveredAgent> {
  const hasStatusCommand = definition.harness && 'status' in PROVIDERS[definition.harness].login
  const status = found && account && hasStatusCommand ? await loginStatus({ account }) : undefined
  const profileExists = found && account && existsSync(loginFolder({ account }))
  const auth = authentication({
    status,
    reading: profileExists ? lastReading({ account }) : undefined,
  })
  const actions: DiscoveredAgent['actions'] = []
  const connection = definition.harness || name ? 'connected' : 'available'

  const signIn = account && signInFor({ account })

  if (!found && definition.installCommand) {
    actions.push({
      type: 'install',
      command: definition.installCommand,
    })
  } else if (auth === 'needs-sign-in' && signIn) {
    actions.push({
      type: 'sign-in',
      command: signIn,
    })
  } else if (found && connection === 'available' && definition.transport === 'acp') {
    actions.push({
      type: 'connect',
      command: `othrys setup agent ${shellWord({ text: definition.id })} connect`,
    })
  }

  const titans = Object.values(readSettingsFile().document.titans)
  const othersHaveFolders = titans.length > 1 && titans.some(({ folders }) => folders?.length)

  return {
    id: definition.id,
    label: definition.label,
    icon: definition.icon,
    transport: definition.transport,
    integration: definition.integration,
    installation: found ? 'found' : 'missing',
    connection,
    auth,
    account: name,
    signInCommand: signIn ?? definition.signInCommand,
    actions,
    limitations: definition.transport === 'acp' ? [
      {
        feature: 'acp',
        text: 'Messages wait for the turn to finish; resume and usage depend on the agent.',
      },
      ...othersHaveFolders ? [
        {
          feature: 'titans',
          text: 'Protecting other Titans’ files relies on the agent following its instructions.',
        },
      ] : [],
    ] : [],
  }
}

export async function discoverAgents(): Promise<DiscoveredAgent[]> {
  const installed = new Set(installedAgents())
  const { accounts } = effectiveDispatch()
  const { document } = readSettingsFile()
  const commandAgents = readSettings().settings.agents
  const preferred = [
    ...Object.keys(document.accounts ?? {}),
    ...Object.keys(commandAgents).map(name => `agent:${name}`),
  ]
  const accountOrder = new Map(preferred.map((
    name,
    index,
  ) => [
    name,
    index,
  ]))
  const mainAccount = document.dispatch?.main
  const configured = Object.entries(accounts)
  const definitions = AGENT_CATALOG.flatMap<DiscoveryRequest>(definition => {
    const found = definition.harness
      ? installed.has(definition.harness)
      : findProgram({ command: definition.command }) !== undefined
    const connected = catalogAccount({
      definition,
      agents: commandAgents,
    })

    if (connected) {
      const name = `agent:${connected}`

      return [
        {
          definition,
          found,
          name,
          account: accounts[name],
        },
      ]
    }

    const matching = configured.filter(([
      , account,
    ]) => account.provider === definition.harness)

    if (matching.length) {
      return matching.map(([
        name,
        account,
      ]) => ({
        definition,
        found,
        name,
        account,
      }))
    }

    const account = definition.harness ? {
      provider: definition.harness,
      folder: defaultLogin({ provider: definition.harness }),
    } : undefined

    return [
      {
        definition,
        found,
        account,
      },
    ]
  })
  const commands = Object.entries(commandAgents).filter(([name]) => !definitions.some(row => row.name === `agent:${name}`))
    .map(([
      name,
      command,
    ]) => ({
      definition: {
        id: `agent:${name}`,
        label: command.label,
        icon: 'terminal',
        command: command.command[0]!,
        launch: command.command,
        transport: command.transport ?? 'command',
        integration: 'command' as const,
        harness: 'agent' as const,
      },
      found: findProgram({ command: command.command[0]! }) !== undefined,
      name: `agent:${name}`,
      account: accounts[`agent:${name}`],
    }))
  const rows = await Promise.all([
    ...definitions,
    ...commands,
  ].map(discover))

  const rank = ({
    installation,
    auth,
  }: DiscoveredAgent) => {
    if (installation !== 'found') {
      return 2
    }

    return auth === 'ready' ? 0 : 1
  }

  return rows.toSorted((
    left,
    right,
  ) => {
    const availability = rank(left) - rank(right)
    const leftMain = mainAccount !== undefined && left.account === mainAccount
    const rightMain = mainAccount !== undefined && right.account === mainAccount
    const main = Number(rightMain) - Number(leftMain)
    const leftOrder = accountOrder.get(left.account ?? '') ?? Number.MAX_SAFE_INTEGER
    const rightOrder = accountOrder.get(right.account ?? '') ?? Number.MAX_SAFE_INTEGER
    const configuredOrder = leftOrder - rightOrder
    const label = left.label.localeCompare(right.label)
    const account = (left.account ?? '').localeCompare(right.account ?? '')

    return availability || main || configuredOrder || label || account
  })
}
