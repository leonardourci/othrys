import type { TitanState } from '#core/model.ts'
import { join, relative } from 'node:path'
import { sourceFolder } from '#projects/git-folder.ts'
import { projectRepo } from '#projects/read.ts'
import { readSettingsFile, type SettingsDocument } from '#settings/file.ts'
import { TitanError } from '#store/errors.ts'
import { within } from '#store/paths.ts'
import type { Card } from '#tasks/model.ts'
import { realFolder } from './folders.ts'
import { DEFAULT_POLIS, nameableAccounts, poleisFromOrders, type TitanPoleis } from './today.ts'

export interface PolisLimit {
  polis: string
  folder?: string
  accounts?: string[]
  // While poleis come from the older settings: what a start may still name, as before poleis.
  nameable?: string[]
}

function currentPoleis({ document }: { document: SettingsDocument }): TitanPoleis | undefined {
  if (!document.poleis) {
    return poleisFromOrders({ document })
  }

  return {
    poleis: document.poleis,
    titans: Object.fromEntries(Object.entries(document.titans).map(([
      id,
      titan,
    ]) => [
      id,
      titan.polis ?? DEFAULT_POLIS,
    ])),
  }
}

export function polisFor({
  titanId,
  folders = [],
}: {
  titanId?: string
  folders?: (string | undefined)[]
}): PolisLimit {
  const { document } = readSettingsFile()
  const current = currentPoleis({ document })

  if (!current) {
    return { polis: DEFAULT_POLIS }
  }

  const nameable = document.poleis ? undefined : nameableAccounts({
    document,
    titanId,
  })

  for (const folder of folders) {
    if (!folder) {
      continue
    }

    const real = realFolder({ path: sourceFolder({ path: realFolder({ path: folder }) }) })
    const covering = Object.entries(current.poleis).find(([
      , polis,
    ]) => polis.folders.some(root => within({
      root: realFolder({ path: root }),
      path: real,
    })))

    if (covering) {
      return {
        polis: covering[0],
        folder: real,
        accounts: covering[1].accounts,
        nameable,
      }
    }
  }

  const polis = (titanId && current.titans[titanId]) ?? DEFAULT_POLIS

  return {
    polis,
    accounts: current.poleis[polis]?.accounts ?? [],
    nameable,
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

  return polisFor({
    titanId,
    folders: [source ?? repository],
  })
}

export const inPolis = ({
  limit,
  account,
}: {
  limit?: PolisLimit
  account: string
}): boolean => !limit?.accounts
  || limit.accounts.includes(account)
  || Boolean(limit.nameable?.includes(account))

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
      limit.nameable
        ? 'To change it for good, edit dispatch.workers or the Titan’s dispatch.use in settings.json'
        : `To change it for good, edit poleis.${limit.polis} in settings.json`,
    ],
  })
}
