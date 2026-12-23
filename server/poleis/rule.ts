import type { TitanState } from '#core/model.ts'
import { sourceFolder } from '#projects/git-folder.ts'
import { projectRepo } from '#projects/read.ts'
import { readSettingsFile } from '#settings/file.ts'
import { TitanError } from '#store/errors.ts'
import { within } from '#store/paths.ts'
import type { Card } from '#tasks/model.ts'
import { realFolder } from './folders.ts'
import { DEFAULT_POLIS, poleisFromOrders, type TitanPoleis } from './today.ts'

export interface PolisLimit {
  polis: string
  // The folder that decided the polis; without one, the Titan's polis applies.
  folder?: string
  // Left out when no polis limits accounts.
  accounts?: string[]
}

function currentPoleis(): TitanPoleis | undefined {
  const { document } = readSettingsFile()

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

// The first folder a polis covers decides it; a folder no polis lists leaves it to the Titan.
export function polisFor({
  titanId,
  polis: named,
  folders = [],
}: {
  titanId?: string
  polis?: string
  folders?: (string | undefined)[]
}): PolisLimit {
  const current = currentPoleis()

  if (!current) {
    return { polis: DEFAULT_POLIS }
  }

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
      }
    }
  }

  const polis = named ?? (titanId && current.titans[titanId]) ?? DEFAULT_POLIS

  return {
    polis,
    accounts: current.poleis[polis]?.accounts ?? [],
  }
}

export function taskPolis({
  titanId,
  state,
  card,
  folder = card.folder,
}: {
  titanId: string
  state: Pick<TitanState, 'projects'>
  card: Card
  folder?: string
}): PolisLimit {
  const copy = card.copy?.path
  const inCopy = copy && folder && within({
    root: copy,
    path: folder,
  })

  return polisFor({
    titanId,
    folders: [
      inCopy ? undefined : folder,
      projectRepo({
        state,
        name: card.project,
      }),
    ],
  })
}

// A worker that started before poleis existed keeps its account, and so does a one-off.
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
  const startedInPolis = record?.polis !== undefined && !record.once && record.account === account

  if (!account || !startedInPolis) {
    return
  }

  const limit = taskPolis({
    titanId,
    state,
    card,
  })

  requireInPolis({
    limit,
    account,
    what: `account ${account} of this worker`,
  })
}

export const inPolis = ({
  limit,
  account,
}: {
  limit?: PolisLimit
  account: string
}): boolean => !limit?.accounts || limit.accounts.includes(account)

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
