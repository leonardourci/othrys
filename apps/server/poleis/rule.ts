import type { TitanState } from '#core/model.ts'
import { join, relative } from 'node:path'
import { sourceFolder } from '#projects/git-folder.ts'
import { projectRepo } from '#projects/read.ts'
import { readSettingsFile, type ProjectSettings, type SettingsDocument } from '#settings/file.ts'
import { TitanError } from '#store/errors.ts'
import { within } from '#store/paths.ts'
import type { Card } from '#tasks/model.ts'
import { realFolder } from './folders.ts'
import { inPolis, type PolisLimit } from './limit.ts'
import { DEFAULT_POLIS } from '#memory/owner-polis.ts'
import type { Polis } from './schema.ts'

const sourceOf = ({ path }: { path: string }) => {
  const source = sourceFolder({ path: realFolder({ path }) })

  return realFolder({ path: source })
}

const polisCovering = ({
  poleis,
  folder,
}: {
  poleis: Record<string, Polis>
  folder: string
}) => Object.entries(poleis).find(([
  , { folders },
]) => folders.some(root => within({
  root: realFolder({ path: root }),
  path: folder,
})))?.[0]

export function poleisOfProject({
  document,
  project,
}: {
  document: SettingsDocument
  project: ProjectSettings
}): string[] {
  const { poleis = {} } = document
  const attached = (project.poleis ?? []).filter(polis => poleis[polis])

  if (attached.length) {
    return attached
  }

  const ofFolder = project.repo && polisCovering({
    poleis,
    folder: sourceOf({ path: project.repo }),
  })

  if (ofFolder) {
    return [ofFolder]
  }

  const titans = project.titans.flatMap(id => document.titans[id] ?? [])

  return [...new Set(titans.map(({ polis = DEFAULT_POLIS }) => polis))]
}

function attachedProjectLimit({
  projects,
  poleis,
  folder,
  own,
  startedIn,
}: {
  projects: SettingsDocument['projects']
  poleis: Record<string, Polis>
  folder: string
  own: string
  startedIn?: string
}): PolisLimit | undefined {
  const [
    name,
    project,
  ] = Object.entries(projects).find(([
    , { repo },
  ]) => repo && within({
    root: realFolder({ path: repo }),
    path: folder,
  })) ?? []

  if (!project) {
    return undefined
  }

  const limit = ({ polis }: { polis: string }) => ({
    polis,
    folder,
    accounts: poleis[polis]!.accounts,
  })

  if (startedIn && poleis[startedIn]) {
    return limit({ polis: startedIn })
  }

  const attached = (project.poleis ?? []).filter(polis => poleis[polis])
  const [
    first,
    second,
  ] = attached

  if (!first) {
    return undefined
  }

  if (attached.includes(own)) {
    return limit({ polis: own })
  }

  if (!second) {
    return limit({ polis: first })
  }

  const chosen = poleis[own] ? own : first

  return {
    ...limit({ polis: chosen }),
    warning: `project ${name} is attached to the poleis ${attached.join(', ')} and not to ${own}, this Titan’s polis; the task runs in ${chosen}`,
  }
}

// The other polis whose only account this is, so work from elsewhere leaves it room.
export function onlyAccountOf({
  limit,
  account,
}: {
  limit: PolisLimit
  account: string
}): string | undefined {
  const hasAnother = limit.accounts?.some(name => name !== account)

  if (!hasAnother) {
    return undefined
  }

  const { poleis = {} } = readSettingsFile().document

  return Object.entries(poleis).find(([
    name,
    { accounts },
  ]) => name !== limit.polis && accounts.length === 1 && accounts[0] === account)?.[0]
}

export function polisFor({
  titanId,
  polis: named,
  folders = [],
  startedIn,
}: {
  titanId?: string
  polis?: string
  folders?: (string | undefined)[]
  startedIn?: string
}): PolisLimit {
  const { document } = readSettingsFile()
  const { poleis } = document
  const polis = named ?? (titanId && document.titans[titanId]?.polis) ?? DEFAULT_POLIS

  if (!poleis) {
    return { polis }
  }

  for (const folder of folders) {
    if (!folder) {
      continue
    }

    const real = sourceOf({ path: folder })
    const ofProject = attachedProjectLimit({
      projects: document.projects,
      poleis,
      folder: real,
      own: polis,
      startedIn,
    })

    if (ofProject) {
      return ofProject
    }

    const covering = polisCovering({
      poleis,
      folder: real,
    })

    if (covering) {
      return {
        polis: covering,
        folder: real,
        accounts: poleis[covering]!.accounts,
      }
    }
  }

  return {
    polis,
    accounts: poleis[polis]?.accounts ?? [],
  }
}

export function taskPolis({
  titanId,
  state,
  card,
  folder,
}: {
  titanId: string
  state: Pick<TitanState, 'projects'>
  card: Card
  folder?: string
}): PolisLimit {
  const repository = projectRepo({
    state,
    name: card.project,
  })
  // A task with a project runs in a copy of it, not in the folder saved on the task.
  const runsIn = folder ?? (repository ? undefined : card.folder)
  const copy = card.copy?.path
  const inCopy = copy && runsIn && within({
    root: copy,
    path: runsIn,
  })
  const source = inCopy && repository ? join(
    repository,
    relative(
      copy,
      runsIn,
    ),
  ) : runsIn

  const record = card.launch?.record

  return polisFor({
    titanId,
    folders: [source ?? repository],
    startedIn: record?.once ? undefined : record?.polis,
  })
}

export function requireWorkerInPolis({
  titanId,
  state,
  card,
}: {
  titanId: string
  state: Pick<TitanState, 'projects'>
  card: Card
}): void {
  const account = card.agent?.account
  const record = card.launch?.record
  const startedInPolis = record?.polis !== undefined && !record.once

  if (!account || !startedInPolis) {
    return
  }

  const limit = taskPolis({
    titanId,
    state,
    card,
    folder: card.agent?.cwd,
  })

  requireInPolis({
    limit,
    account,
    what: `account ${account} of this worker`,
  })
}

export function outsidePolis({
  limit,
  what,
}: {
  limit: PolisLimit
  what: string
}): TitanError {
  const place = limit.folder ? `the polis of ${limit.folder}` : 'this Titan’s polis'
  const accounts = limit.accounts?.join(', ') || 'no account yet'

  return new TitanError({
    code: 'ACCOUNT_NOT_ALLOWED',
    message: `${what} is outside polis ${limit.polis}, ${place}; nothing started`,
    help: [
      `Polis ${limit.polis} uses ${accounts}`,
      'Choose what fits what the owner asked: confirm with them, start this one task elsewhere with --account <name> --once, or use one of the polis’s accounts',
      `To change it for good, edit poleis.${limit.polis} in settings.json`,
    ],
  })
}

export function requireInPolis({
  limit,
  account,
  what = `account ${account}`,
}: {
  limit: PolisLimit
  account: string
  what?: string
}): void {
  if (!inPolis({
    limit,
    account,
  })) {
    throw outsidePolis({
      limit,
      what,
    })
  }
}
