import { runFile } from '#core/run-process.ts'
import { poleisWarnings } from '#poleis/poleis.service.ts'
import { projectsFor } from '#projects/read.ts'

import { SET_UP_SKILL } from './skill-names.ts'
import { accessSync, constants, existsSync, statSync } from 'node:fs'
import { delimiter, join, sep } from 'node:path'
import { ghAxi } from '#integrations/github/api.ts'
import { TEMPLATE_NUDGE } from '#titan/digest.ts'
import type { TitanProject } from '#projects/model.ts'
import { effectiveDispatch, loginFolder, namedCandidates, onTemplate, type Account, type Harness } from '#workers/dispatch-config.ts'
import { accountEnvironment } from '#workers/dispatch.ts'
import { hookStatus } from './hook-program.ts'
import { hookLogins, setupHooks } from './hooks.ts'
import { skillStatus } from './skills.ts'
import { sharingTitans } from '#projects/read.ts'
import { serviceFile } from './service.ts'
import { loadTitan } from '#core/store.ts'
import { readSettingsFile, settingsPath, type SettingsDocument } from '#settings/file.ts'
import { memoryFiles, projectFile } from '#memory/files.ts'
import { recordExitCode } from '#core/request-context.ts'
import { readHomeServer } from '#core/server-state.ts'
import { remoteAccess, remoteIssues } from './tailscale.ts'

export interface SetupItem {
  name: string
  missing: string
  by: 'titan' | 'owner'
  fix: string
}

function executableAvailable({ command }: { command: string }): boolean {
  const candidates = command.includes(sep) ? [command] : (process.env.PATH ?? '').split(delimiter)
    .map(directory => join(
      directory,
      command,
    ))

  return candidates.some(path => {
    try {
      if (!statSync(path).isFile()) {
        return false
      }

      accessSync(
        path,
        constants.X_OK,
      )

      return true
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code

      if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'EACCES' || code === 'EPERM'
        || code === 'ELOOP' || code === 'ENAMETOOLONG') {
        return false
      }

      throw error
    }
  })
}

export function ghAxiInstalled(): boolean {
  return executableAvailable({ command: ghAxi() })
}

const SIGN_IN: Record<Harness, string> = {
  claude: 'sign in to Claude Code (`claude`, then /login)',
  codex: 'sign in to Codex (`codex login`)',
  pi: 'sign in to Pi (`pi auth login <provider>`)',
  agent: 'configure the command agent in settings.json',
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

  if (onTemplate()) {
    items.push({
      name: 'config',
      missing: TEMPLATE_NUDGE,
      by: 'titan',
      fix: 'configure dispatch rules in the UI',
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
          fix: `${SIGN_IN[account.provider]} with that folder, or remove ${name} in the UI`,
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
          fix: fallback ? SIGN_IN[harness] : `${SIGN_IN[harness]}, then configure its account folder in the UI`,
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
        fix: `othrys setup hooks --titan ${titanId}`,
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

  if (!executableAvailable({ command: 'quota-axi' })) {
    items.push({
      name: 'quota-axi',
      missing: 'quota-axi not on PATH, so dispatch cannot rank accounts by quota',
      by: 'owner',
      fix: 'install quota-axi (https://axi.md)',
    })
  }

  if (!ghAxiInstalled()) {
    items.push({
      name: 'gh-axi',
      missing: 'gh-axi executable not found, so Othrys cannot follow or merge pull requests',
      by: 'owner',
      fix: 'install gh-axi (https://axi.md) and sign in with `gh auth login`',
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

export async function setupCheckOutput({ titanId }: { titanId: string }) {
  const loaded = loadTitan({ titanId }).state
  const items = setupCheck({
    titanId,
    readable: projectsFor({ state: loaded }),
  })

  const tools = [
    [
      'git',
      ['--version'],
      process.platform === 'darwin' ? 'install Git (xcode-select --install)' : 'install Git with your Linux package manager',
    ],
    [
      'gh',
      [
        'auth',
        'status',
      ],
      'install GitHub CLI and run `gh auth login`',
    ],
  ] as const

  const toolChecks = tools.map(async ([
    name,
    args,
    fix,
  ]) => {
    if (!await probeTool({
      name,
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

  const availableHarnesses = ([
    'claude',
    'codex',
  ] as const).filter(command => executableAvailable({ command }))

  const authenticated = ({
    name,
    account,
  }: {
    name: Harness
    account?: Account
  }) => probeTool({
    name,
    args: name === 'claude' ? [
      'auth',
      'status',
    ] : [
      'login',
      'status',
    ],
    env: account ? accountEnvironment({ account }) : { ...process.env },
  })

  const accounts = Object.entries(readSettingsFile().document.accounts ?? {})
  const accountChecks = accounts.map(async ([
    name,
    account,
  ]) => {
    const folder = loginFolder({ account })

    if (account.provider === 'pi') {
      return
    }

    if (!await authenticated({
      name: account.provider,
      account,
    })) {
      return {
        name: `auth:${name}`,
        missing: `${name} needs its CLI or sign-in`,
        by: 'owner' as const,
        fix: `${SIGN_IN[account.provider]} with ${folder}`,
      }
    }
  })
  const defaultChecks = accounts.length
    ? []
    : availableHarnesses.map(name => authenticated({ name }))
  const [
    results,
    defaultLogins,
  ] = await Promise.all([
    Promise.all([
      ...toolChecks,
      ...accountChecks,
    ]),
    Promise.all(defaultChecks),
  ])

  for (const item of results) {
    if (item) {
      items.push(item)
    }
  }

  if (defaultLogins.length && !defaultLogins.includes(true)) {
    items.push({
      name: 'agent-login',
      missing: 'No signed-in Claude Code or Codex CLI',
      by: 'owner',
      fix: 'sign in with `claude` or `codex login`',
    })
  }

  if (!availableHarnesses.length) {
    items.push({
      name: 'agent-cli',
      missing: 'Claude Code or Codex CLI is required',
      by: 'owner',
      fix: 'install Claude Code or Codex, then sign in with `claude` or `codex login`',
    })
  }

  const server = await readHomeServer()

  if (server) {
    const remote = await remoteAccess({ port: server.port })
    items.push(...remoteIssues({ remote }))
  }

  if (!items.length) {
    return {
      titanId,
      setup: 'complete',
    }
  }

  recordExitCode({ code: 1 })

  return {
    titanId,
    missing: items,
    help: [`Titan runs setup commands directly; login rows need the owner’s credentials; see the ${SET_UP_SKILL} skill`],
  }
}
