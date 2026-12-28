import { runFile } from '#app/run-process.ts'
import { localRequest } from '#connection/local-request.ts'
import { poleisWarnings } from '#poleis/poleis.service.ts'
import { projectsFor } from '#projects/read.ts'

import { SET_UP_SKILL } from './skill-names.ts'
import { existsSync } from 'node:fs'
import { findProgram } from '#app/find-program.ts'
import { gh } from '#github/api.ts'
import type { TitanProject } from '#projects/model.ts'
import { installedAgents } from '#accounts/agents-here.ts'
import { effectiveDispatch, loginFolder, namedCandidates, nativeAccounts, type Account, type Harness } from '#accounts/dispatch-config.ts'
import { loginStatus } from '#accounts/login-status.ts'
import { PROVIDERS } from '#agents/providers.ts'
import { accountEnvironment } from '#accounts/dispatch.ts'
import { checkQuotaTool } from '#accounts/usage.service.ts'
import { buildHasHookProgram, hookStatus } from './hook-program.ts'
import { hookLogins, setupHooks } from './hooks.ts'
import { skillStatus } from './skills.ts'
import { sharingTitans } from '#projects/read.ts'
import { serviceFile } from './service.ts'
import { loadTitan } from '#store/store.ts'
import { agentAccounts, readSettingsFile, settingsPath, type SettingsDocument } from '#settings/file.ts'
import { memoryFiles, projectFile } from '#memory/files.ts'
import { recordExitCode } from '#cli/request-context.ts'
import { readHomeServer } from '#app/server-state.ts'
import type { RunnerStatus } from '#runner/connection.ts'
import { remoteIssues, remoteState } from './tailscale.ts'

export interface SetupItem {
  name: string
  missing: string
  by: 'titan' | 'owner'
  fix: string
}

export function ghInstalled(): boolean {
  return findProgram({ command: gh() }) !== undefined
}

const signIn = ({ harness }: { harness: Harness }): string => {
  const login = PROVIDERS[harness].login

  return 'setup' in login ? login.setup : 'configure the command agent in settings.json'
}

export function setupCheck({
  titanId,
  readable,
}: {
  titanId: string
  readable: TitanProject[]
}): SetupItem[] {
  const items: SetupItem[] = []
  const {
    issue,
    document,
  } = readSettingsFile()

  if (issue) {
    items.push({
      name: 'settings',
      missing: issue,
      by: 'titan',
      fix: `fix ${settingsPath()}; the last valid settings stay in use until then`,
    })
  }

  for (const {
    polis,
    problem,
  } of document.poleis ? poleisWarnings({
      poleis: document.poleis,
      titans: document.titans,
      projects: document.projects,
    }) : []) {
    items.push({
      name: `polis:${polis}`,
      missing: problem,
      by: 'titan',
      fix: `correct poleis.${polis}, or the polis of the Titan or project, in settings.json`,
    })
  }

  try {
    const {
      dispatch,
      accounts,
      fallback,
    } = effectiveDispatch()
    const harnesses = new Set(namedCandidates({ dispatch }).map(candidate => candidate.harness))

    for (const [
      name,
      account,
    ] of Object.entries(accounts)) {
      if (!existsSync(loginFolder({ account }))) {
        items.push({
          name: `account:${name}`,
          missing: `login folder ${account.folder} does not exist`,
          by: 'owner',
          fix: `${signIn({ harness: account.provider })} with that folder, or remove ${name} in the UI`,
        })
      }
    }

    // A registered account without its folder already has its own row.
    const registered = new Set(Object.values(accounts).map(account => account.provider))

    for (const harness of [...harnesses].sort()) {
      if (!registered.has(harness)) {
        items.push({
          name: `login:${harness}`,
          missing: `no ${harness} login, though dispatch names ${harness} models`,
          by: 'owner',
          // Default logins count only while no account is registered; otherwise the login must be registered too.
          fix: fallback ? signIn({ harness }) : `${signIn({ harness })}, then configure its account folder in the UI`,
        })
      }
    }
  } catch (error) {
    items.push({
      name: 'config',
      missing: (error as Error).message,
      by: 'owner',
      fix: 'inspect and correct dispatch in the UI',
    })
  }

  try {
    const script = hookStatus()
    const missing = script === 'current' ? hookLogins().map(login => setupHooks({
      ...login,
      opts: {
        remove: false,
        preview: true,
      },
      thisHome: true,
    }))
      .filter(hook => hook.change === 'installed')
      .map(hook => hook.config) : []

    if (script !== 'current' || missing.length) {
      items.push({
        name: 'hooks',
        missing: script === 'current' ? `reporting hooks not installed in ${missing.join(', ')}` : `hook program ${script}`,
        by: 'owner',
        fix: script === 'missing' && !buildHasHookProgram()
          ? 'optional: install Rust (https://rustup.rs), run `pnpm build` in the Othrys folder, then `othrys setup hooks`'
          : `othrys setup hooks --titan ${titanId}`,
      })
    }
  } catch (error) {
    items.push({
      name: 'hooks',
      missing: (error as Error).message,
      by: 'owner',
      fix: 'fix that config by hand, then run `othrys setup hooks`',
    })
  }

  const skills = skillStatus()

  if (skills !== 'ready') {
    items.push({
      name: 'skills',
      missing: skills,
      by: 'owner',
      fix: skills.startsWith('conflict') ? 'move that skill aside, then run `othrys setup skills`' : `othrys setup skills --titan ${titanId}`,
    })
  }

  if (!findProgram({ command: 'quota-axi' })) {
    items.push({
      name: 'quota-axi',
      missing: 'quota-axi is not installed, so starts cannot compare accounts by quota',
      by: 'owner',
      fix: 'press Install under Usage › Accounts, or run `othrys setup quota-axi`',
    })
  }

  // ponytail: an installed job counts as running, since launchd or systemd keeps it alive; ask them if that proves too loose.
  if ((process.platform === 'darwin' || process.platform === 'linux') && !existsSync(serviceFile().path)) {
    items.push({
      name: 'service',
      missing: 'no login service, so Titans stop when this server stops',
      by: 'owner',
      fix: 'othrys setup',
    })
  }

  for (const project of readable.filter(project => !project.detached)) {
    const duplicates = sharingTitans({
      titanId,
      name: project.name,
    })

    if (duplicates.length) {
      const titans = [
        titanId,
        ...duplicates.map(titan => titan.id),
      ].sort().join(', ')
      items.push({
        name: `project-owner:${project.path}`,
        missing: `repository ${project.path} is attached to Titans ${titans}`,
        by: 'owner',
        fix: `Choose a keeper for ${project.path} in the UI`,
      })
    }
  }

  return [
    ...items,
    ...columnLinkIssues({
      titanId,
      projects: document.projects,
    }),
  ]
}

function columnLinkIssues({
  titanId,
  projects,
}: {
  titanId: string
  projects: SettingsDocument['projects']
}): SetupItem[] {
  const names = Object.keys(projects)
  const columnFiles = new Set(names.map(name => projectFile({ project: { name } })))
  const items: SetupItem[] = memoryFiles().filter(({ file }) => file.startsWith('projects/') && !columnFiles.has(file))
    .map(({ file }) => ({
      name: `memory:${file}`,
      missing: `memory/${file} has no column of that name in settings.json`,
      by: 'titan',
      fix: 'add the column under projects in settings.json, or rename the memory file to its column',
    }))
  const labels = new Set(Object.values(loadTitan({ titanId }).state.cards)
    .flatMap(card => card.project && !Object.hasOwn(
      projects,
      card.project,
    ) ? [card.project] : []))

  for (const label of [...labels].toSorted()) {
    items.push({
      name: `column:${label}`,
      missing: `tasks name column ${label}, which settings.json does not have`,
      by: 'titan',
      fix: `add projects.${label} to settings.json, or move the tasks to a column it has`,
    })
  }

  const claims = new Map<string, string[]>()

  for (const [
    name,
    project,
  ] of Object.entries(projects)) {
    for (const repository of project.github ?? []) {
      const key = repository.toLowerCase()
      const columns = claims.get(key) ?? []
      columns.push(name)
      claims.set(
        key,
        columns,
      )
    }
  }

  for (const [
    repository,
    columns,
  ] of claims) {
    if (columns.length > 1) {
      items.push({
        name: `github:${repository}`,
        missing: `${repository} is linked by columns ${columns.join(', ')}, so its pull requests join none`,
        by: 'titan',
        fix: `keep ${repository} under one column's github in settings.json`,
      })
    }
  }

  return items
}

export const setupDigest = ({ items }: { items: SetupItem[] }) => items.length ? [
  `Setup needed (load ${SET_UP_SKILL}):`,
  ...items.map(item => `- ${item.name}: ${item.missing} · ${item.by === 'titan' ? 'you' : 'owner'}: ${item.fix}`),
] : []

let probeTimeout = 5000

export function setProbeTimeout({ timeout }: { timeout: number }): void {
  probeTimeout = timeout
}

async function probeTool({
  name,
  args,
  env = process.env,
}: {
  name: string
  args: readonly string[]
  env?: NodeJS.ProcessEnv
}): Promise<boolean> {
  try {
    await runFile({
      command: name,
      args: [...args],
      options: {
        timeout: probeTimeout,
        env,
      },
      cacheMs: 0,
    })

    return true
  } catch (error) {
    const failure = error as {
      code?: string | number
      killed?: boolean
    }

    if (failure.killed) {
      return true
    }

    if (typeof failure.code === 'number' || failure.code === 'ENOENT' || failure.code === 'EACCES') {
      return false
    }

    throw error
  }
}

async function runnerSummary({
  port,
  httpSocket,
}: {
  port: number
  httpSocket?: string
}): Promise<string | undefined> {
  let health: { runners?: RunnerStatus[] }

  try {
    const response = await localRequest({
      port,
      socket: httpSocket,
      path: '/health',
      timeoutMs: probeTimeout,
    })
    health = JSON.parse(response.text) as { runners?: RunnerStatus[] }
  } catch {
    return undefined
  }

  const runners = health?.runners
  const lines = runners?.map(({
    version,
    pid,
    agents,
  }) => `${version} (process ${pid}) holds ${agents} ${agents === 1 ? 'agent' : 'agents'}`)

  return lines && (lines.join(', ') || 'starts with the next agent')
}

export async function setupCheckOutput({ titanId }: { titanId: string }) {
  const loaded = loadTitan({ titanId }).state
  const items = setupCheck({
    titanId,
    readable: projectsFor({ state: loaded }),
  })

  const tools = [
    [
      'git',
      'git',
      ['--version'],
      process.platform === 'darwin' ? 'install Git (xcode-select --install)' : 'install Git with your Linux package manager',
    ],
    [
      'gh',
      gh(),
      [
        'auth',
        'status',
      ],
      'install GitHub CLI (https://cli.github.com) and run `gh auth login`',
    ],
  ] as const

  const toolChecks = tools.map(async ([
    name,
    command,
    args,
    fix,
  ]) => {
    if (!await probeTool({
      name: command,
      args,
    })) {
      return {
        name,
        missing: `${name} is unavailable or needs sign-in`,
        by: 'owner' as const,
        fix,
      }
    }
  })

  const quotaTool = async () => {
    const offer = await checkQuotaTool()

    return offer?.installed ? {
      name: 'quota-axi',
      missing: `quota-axi ${offer.latest} is out and ${offer.current} is installed`,
      by: 'owner' as const,
      fix: 'press Update under Usage › Accounts, or run `othrys setup quota-axi`',
    } : undefined
  }

  const { document } = readSettingsFile()
  const hasCommands = Object.keys(agentAccounts({ document })).length > 0
  const installedPrograms = installedAgents()
  const installed = Object.values(nativeAccounts())
    .filter(({ provider }) => installedPrograms.includes(provider))

  const authenticated = async ({
    account,
  }: {
    account: Account
  }): Promise<boolean | undefined> => {
    const definition = PROVIDERS[account.provider]
    const { login } = definition

    if (!('status' in login) || !('command' in definition)) {
      return undefined
    }

    return probeTool({
      name: definition.command,
      args: login.status,
      env: accountEnvironment({ account }),
    })
  }

  const accounts = Object.entries(document.accounts ?? {})
  const accountChecks = accounts.map(async ([
    name,
    account,
  ]) => {
    const folder = loginFolder({ account })

    if (await authenticated({
      account,
    }) === false) {
      return {
        name: `auth:${name}`,
        missing: `${name} needs its CLI or sign-in`,
        by: 'owner' as const,
        fix: `${signIn({ harness: account.provider })} with ${folder}`,
      }
    }
  })
  const defaultChecks = accounts.length || hasCommands
    ? []
    : installed.map(async account => await loginStatus({ account }) !== 'signed-out')

  const server = await readHomeServer()
  const remoteCheck = async () => server
    ? remoteIssues(await remoteState({ port: server.port }))
    : []

  const [
    results,
    defaultLogins,
    remoteItems,
    runner,
  ] = await Promise.all([
    Promise.all([
      ...toolChecks,
      ...accountChecks,
      quotaTool(),
    ]),
    Promise.all(defaultChecks),
    remoteCheck(),
    server && runnerSummary({
      port: server.port,
      httpSocket: server.httpSocket,
    }),
  ])

  for (const item of results) {
    if (item) {
      items.push(item)
    }
  }

  if (defaultLogins.length && defaultLogins.every(status => status === false)) {
    items.unshift({
      name: 'agent-login',
      missing: 'The installed agents need sign-in',
      by: 'owner',
      fix: 'run `othrys agents` to see each agent and its sign-in action',
    })
  }

  if (!installed.length && !hasCommands) {
    items.unshift({
      name: 'agent-cli',
      missing: 'No supported coding agent was found',
      by: 'owner',
      fix: 'run `othrys agents` to see the agents and their installation actions',
    })
  }

  items.push(...remoteItems)

  if (!items.length) {
    return {
      titanId,
      setup: 'complete',
      runner,
    }
  }

  recordExitCode({ code: 1 })

  return {
    titanId,
    runner,
    missing: items,
    help: [`Titan runs setup commands directly; login rows need the owner’s credentials; see the ${SET_UP_SKILL} skill`],
  }
}
