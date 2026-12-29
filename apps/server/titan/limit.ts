import type { TitanState } from '#store/model.ts'
import { join, relative } from 'node:path'
import { sourceFolder } from '#projects/git-folder.ts'
import { projectRepo } from '#projects/read.ts'
import { readSettingsFile, unreadSettings, type TitanSettings } from '#settings/file.ts'
import { TitanError } from '#store/errors.ts'
import { within } from '#store/paths.ts'
import type { Card } from '#tasks/model.ts'
import { allowsAccount, type TitanLimit } from './allowed-account.ts'
import { realFolder } from './folders.ts'

export { allowsAccount, type TitanLimit } from './allowed-account.ts'

type Holdings = Pick<TitanSettings, 'name' | 'folders' | 'accounts'>

const holdsFolder = ({
  titan,
  folder,
}: {
  titan?: Holdings
  folder: string
}): boolean => (titan?.folders ?? []).some(root => within({
  root: realFolder({ path: root }),
  path: folder,
}))

export function titanLimit({
  titanId,
  folder,
}: {
  titanId: string
  folder?: string
}): TitanLimit {
  const { titans } = readSettingsFile().document
  const own = titans[titanId]
  const limit: TitanLimit = {
    titan: titanId,
    name: own?.name ?? titanId,
    accounts: own?.accounts,
  }

  if (unreadSettings()) {
    limit.unread = true
  }

  if (!folder) {
    return limit
  }

  const source = realFolder({ path: sourceFolder({ path: realFolder({ path: folder }) }) })

  if (holdsFolder({
    titan: own,
    folder: source,
  })) {
    return limit
  }

  const others = Object.entries(titans).filter(([
    , titan,
  ]) => holdsFolder({
    titan,
    folder: source,
  }))

  return others.length ? {
    ...limit,
    foreign: {
      folder: source,
      titans: others.map(([
        id,
        { name },
      ]) => name ?? id),
    },
  } : limit
}

export function taskLimit({
  titanId,
  state,
  card,
  folder,
}: {
  titanId: string
  state: Pick<TitanState, 'projects'>
  card: Card
  folder?: string
}): TitanLimit {
  const repository = projectRepo({
    state,
    name: card.project,
  })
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

  return titanLimit({
    titanId,
    folder: source ?? repository,
  })
}

// A task that has started goes on where it is when folders change.
export function startLimit({
  replacement,
  ...task
}: Parameters<typeof taskLimit>[0] & { replacement?: string }): TitanLimit {
  const limit = taskLimit(task)

  if (replacement) {
    delete limit.foreign
  }

  return limit
}

export function onlyAccountOf({
  limit,
  account,
}: {
  limit: TitanLimit
  account: string
}): string | undefined {
  const {
    titans,
    accounts: registered = {},
  } = readSettingsFile().document
  const usable = limit.accounts ?? Object.keys(registered)
  const hasAnother = usable.some(name => name !== account)

  if (!hasAnother) {
    return undefined
  }

  const [
    id,
    titan,
  ] = Object.entries(titans).find(([
    other,
    { accounts },
  ]) => other !== limit.titan && accounts?.length === 1 && accounts[0] === account) ?? []

  return titan?.name ?? id
}

export function outsideTitan({
  limit,
  what,
}: {
  limit: TitanLimit
  what: string
}): TitanError {
  const accounts = limit.accounts?.join(', ') || 'no account yet'

  return new TitanError({
    code: 'ACCOUNT_NOT_ALLOWED',
    message: `${what} is not one of Titan ${limit.name}’s; nothing started`,
    help: [
      `Titan ${limit.name} uses ${accounts}`,
      'Choose what fits what the owner asked: confirm with them, start this one task elsewhere with --account <name> --once, or use one of the Titan’s accounts',
      `To change it for good, edit titans.${limit.titan}.accounts in settings.json`,
    ],
  })
}

export function requireAccountOfTitan({
  limit,
  account,
}: {
  limit: TitanLimit
  account: string
}): void {
  if (!allowsAccount({
    limit,
    account,
  })) {
    throw outsideTitan({
      limit,
      what: `account ${account}`,
    })
  }
}

export function requireFolderOfTitan({ limit }: { limit: TitanLimit }): void {
  if (!limit.foreign) {
    return
  }

  const {
    folder,
    titans,
  } = limit.foreign
  const owners = titans.join(', ')

  throw new TitanError({
    code: 'FOLDER_NOT_ALLOWED',
    message: `${folder} belongs to Titan ${owners} and not to ${limit.name}; nothing started`,
    help: [
      `Choose what fits what the owner asked: give the task to Titan ${owners}, or confirm with the owner and start this one task here with --account <name> --once`,
      `To let Titan ${limit.name} work there for good, add the folder to titans.${limit.titan}.folders in settings.json`,
    ],
  })
}
