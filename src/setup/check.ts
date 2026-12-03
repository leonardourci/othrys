import { projectsFor } from '#projects/read.ts'

import { SET_UP_SKILL } from './skill-names.ts'
import { accessSync, constants, existsSync, statSync } from 'node:fs'
import { delimiter, join, sep } from 'node:path'
import { ghAxi } from '#integrations/github/pull-request.ts'
import { TEMPLATE_NUDGE } from '#titan/digest.ts'
import type { TitanProject } from '#projects/model.ts'
import { effectiveDispatch, loginFolder, onTemplate, type Harness } from '#workers/dispatch-config.ts'
import { detectedHarnesses, hookStatus, setupHooks } from './hooks.ts'
import { skillStatus } from './skills.ts'
import { sharingTitans } from '#projects/read.ts'
import { serviceFile } from './service.ts'
import { loadTitan } from '#app/store.ts'
import { readSettingsFile, settingsPath } from '#settings/file.ts'
import { memoryFiles, projectFile } from '#memory/files.ts'
import { liveTask } from '#tasks/select.ts'
import { recordExitCode } from '#app/request-context.ts'

export interface SetupItem {
  name: string
  missing: string
  // Titan runs a titan fix itself; an owner fix becomes a question card or a one-line ask in chat.
  by: 'titan' | 'owner'
  fix: string
}

const onPath = ({ name }: { name: string }) =>
  (process.env.PATH ?? '').split(delimiter).some(dir => dir && existsSync(join(
    dir,
    name,
  )))

export function ghAxiInstalled(): boolean {
  const command = ghAxi()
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

const SIGN_IN: Record<Harness, string> = {
  claude: 'sign in to Claude Code (`claude`, then /login)',
  codex: 'sign in to Codex (`codex login`)',
}

export function setupCheck({
  titanId,
  readable,
}: {
  titanId: string
  readable: TitanProject[]
}): SetupItem[] {
  const items: SetupItem[] = []
  const { issue } = readSettingsFile()

  if (issue) {
    items.push({
      name: 'settings',
      missing: issue,
      by: 'titan',
      fix: `fix ${settingsPath()}; the last valid settings stay in use until then`,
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
    const harnesses = new Set([
      ...Object.values(dispatch.rules).flatMap(rule => rule.candidates),
      ...dispatch.default,
    ].map(candidate => candidate.harness))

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
          missing: `no ${harness} login for the rules that name it`,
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
    const missing = script === 'current' ? detectedHarnesses().map(harness => setupHooks({
      harness,
      opts: {
        remove: false,
        preview: true,
      },
    }))
      .filter(hook => hook.change === 'installed')
      .map(hook => hook.config) : []

    if (script !== 'current' || missing.length) {
      items.push({
        name: 'hooks',
        missing: script === 'current' ? `reporting hooks not installed in ${missing.join(', ')}` : `hook script ${script}`,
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

  if (!onPath({ name: 'quota-axi' })) {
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
    ...unlinked({ titanId }),
  ]
}

// Names that should meet and do not: a project memory file and its column, a task and its column, a GitHub repository
// and the one column that owns it.
function unlinked({ titanId }: { titanId: string }): SetupItem[] {
  const { document } = readSettingsFile()
  const names = Object.keys(document.projects)
  const columnFiles = new Set(names.map(name => projectFile({ project: { name } })))
  const items: SetupItem[] = memoryFiles().filter(({ file }) => file.startsWith('projects/') && !columnFiles.has(file))
    .map(({ file }) => ({
      name: `memory:${file}`,
      missing: `memory/${file} has no column of that name in settings.json`,
      by: 'titan',
      fix: 'add the column under projects in settings.json, or rename the memory file to its column',
    }))
  const labels = new Set(Object.values(loadTitan({ titanId }).state.cards)
    .flatMap(card => card.project && liveTask({ card }) && !Object.hasOwn(
      document.projects,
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
  ] of Object.entries(document.projects)) {
    for (const repository of project.github ?? []) {
      const key = repository.toLowerCase()
      claims.set(
        key,
        [
          ...claims.get(key) ?? [],
          name,
        ],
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

export function setupCheckOutput({ titanId }: { titanId: string }) {
  const loaded = loadTitan({ titanId }).state
  const items = setupCheck({
    titanId,
    readable: projectsFor({state: loaded}),
  })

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
