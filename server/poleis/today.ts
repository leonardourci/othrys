import { basename } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { sameProjectPath } from '#projects/identity.ts'
import { agentAccounts, type SettingsDocument } from '#settings/file.ts'
import { within } from '#store/paths.ts'
import type { Account, AccountOrder } from '#workers/dispatch-config.ts'
import { fallbackAccount, HARNESSES } from '#workers/providers.ts'
import { realFolder } from './folders.ts'
import type { Polis } from './schema.ts'

export const DEFAULT_POLIS = 'shared'

export interface TitanPoleis {
  poleis: Record<string, Polis>
  titans: Record<string, string>
}

const allowedBy = ({
  use,
  name,
  provider,
}: {
  use?: string[]
  name: string
  provider: string
}) => !use || use.includes(name) || use.includes(provider)

const accountsOf = ({ document }: { document: SettingsDocument }): Record<string, Account> => ({
  ...document.accounts,
  ...agentAccounts({ document }),
})

export const nameableAccounts = ({
  document,
  titanId,
}: {
  document: SettingsDocument
  titanId?: string
}): string[] => Object.entries(accountsOf({ document }))
  .filter(([
    name,
    { provider },
  ]) => allowedBy({
    use: titanId ? document.titans[titanId]?.dispatch?.use : undefined,
    name,
    provider,
  }))
  .map(([name]) => name)

function pickedAccounts({
  document,
  order = {},
  uses,
}: {
  document: SettingsDocument
  order?: AccountOrder
  uses: (string[] | undefined)[]
}): string[] {
  return HARNESSES.flatMap(harness => {
    const registered = Object.entries(accountsOf({ document }))
      .flatMap(([
        name,
        { provider },
      ]) => provider === harness ? [name] : [])

    if (!registered.length) {
      const ownLogin = fallbackAccount({ provider: harness })
      const allowed = uses.every(use => allowedBy({
        use,
        name: ownLogin,
        provider: harness,
      }))

      return allowed && harness !== 'agent' ? [ownLogin] : []
    }

    const listed = order[harness]?.length ? order[harness] : document.dispatch?.workers?.[harness]
    const usable = registered.filter(name => uses.every(use => allowedBy({
      use,
      name,
      provider: harness,
    })))
    const onlyOne = registered.length === 1 ? registered : []
    const picked = (listed?.length ? listed : onlyOne).filter(name => usable.includes(name))

    if (picked.length) {
      return picked
    }

    return usable.filter(name => uses.some(use => use?.includes(name)))
  })
}

function freeName({
  base,
  accounts,
  poleis,
}: {
  base: string
  accounts: string[]
  poleis: Record<string, Polis>
}): string {
  const fits = ({ name }: { name: string }) => !poleis[name] || isDeepStrictEqual(
    new Set(poleis[name].accounts),
    new Set(accounts),
  )

  let name = base

  for (let n = 2; !fits({ name }); n++) {
    name = `${base}-${n}`
  }

  return name
}

const slug = ({ name }: { name: string }) => name.toLowerCase()
  .replace(
    /[^a-z0-9]+/g,
    '-',
  )
  .replace(
    /^-|-$/g,
    '',
  )
  .slice(
    0,
    60,
  ) || 'project'

function withoutOverlaps({ poleis }: { poleis: Record<string, Polis> }): Record<string, Polis> {
  const listed = Object.entries(poleis).flatMap(([
    name,
    { folders },
  ]) => folders.map(folder => ({
    name,
    real: realFolder({ path: folder }),
  })))

  return Object.fromEntries(Object.entries(poleis).map(([
    name,
    polis,
  ]) => [
    name,
    {
      ...polis,
      folders: polis.folders.filter(folder => !listed.some(other => other.name !== name && within({
        root: realFolder({ path: folder }),
        path: other.real,
      }))),
    },
  ]))
}

export function poleisFromOrders({
  document,
}: { document: SettingsDocument }): TitanPoleis | undefined {
  const { dispatch } = document

  if (!Object.keys(accountsOf({ document })).length) {
    return undefined
  }

  const poleis: Record<string, Polis> = {}
  const titans: Record<string, string> = {}
  const limitedFirst = Object.entries(document.titans)
    .toSorted((
      [
        , left,
      ],
      [
        , right,
      ],
    ) => Number(!left.dispatch?.use) - Number(!right.dispatch?.use))

  for (const [
    id,
    titan,
  ] of limitedFirst) {
    const use = titan.dispatch?.use
    const base = titan.polis ?? DEFAULT_POLIS
    const accounts = pickedAccounts({
      document,
      uses: [use],
    })
    const name = use ? freeName({
      base,
      accounts,
      poleis,
    }) : base
    poleis[name] ??= {
      folders: [],
      accounts,
    }
    titans[id] = name
  }

  poleis[DEFAULT_POLIS] ??= {
    folders: [],
    accounts: pickedAccounts({
      document,
      uses: [],
    }),
  }

  const overrides = Object.entries(dispatch?.projects ?? {})
    .filter(([
      , order,
    ]) => Object.values(order).some(names => names.length))

  for (const [
    path,
    order,
  ] of overrides) {
    const [
      column,
      project,
    ] = Object.entries(document.projects).find(([
      , { repo },
    ]) => sameProjectPath({
      left: repo,
      right: path,
    })) ?? []
    const accounts = pickedAccounts({
      document,
      order,
      uses: (project?.titans ?? []).map(id => document.titans[id]?.dispatch?.use),
    })
    const name = freeName({
      base: slug({ name: column ?? basename(path) }),
      accounts,
      poleis,
    })
    poleis[name] ??= {
      folders: [],
      accounts,
    }
    poleis[name].folders.push(path)
  }

  for (const {
    repo,
    titans: owners,
  } of Object.values(document.projects)) {
    const names = new Set(owners.map(id => titans[id] ?? DEFAULT_POLIS))
    const [name] = names
    const overridden = overrides.some(([path]) => sameProjectPath({
      left: repo,
      right: path,
    }))

    if (repo && name && names.size === 1 && !overridden) {
      poleis[name]!.folders.push(repo)
    }
  }

  return {
    poleis: withoutOverlaps({ poleis }),
    titans,
  }
}
