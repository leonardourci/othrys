import { existsSync } from 'node:fs'
import { basename } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { sameProjectPath } from '#projects/identity.ts'
import { agentAccounts, type SettingsDocument } from '#settings/file.ts'
import { within } from '#store/paths.ts'
import { defaultLogin, loginFolder, templateAccounts, type Account, type Harness } from '#workers/dispatch-config.ts'
import { fallbackAccount, HARNESSES } from '#workers/providers.ts'
import { realFolder } from './folders.ts'
import { DEFAULT_POLIS } from '#memory/owner-polis.ts'
import type { Polis } from './schema.ts'

type AccountOrder = Partial<Record<Harness, string[]>>

export interface OldSettings {
  global?: Pick<Partial<SettingsDocument['global']>, 'agents'>
  accounts?: SettingsDocument['accounts']
  projects?: SettingsDocument['projects']
  poleis?: Record<string, Polis>
  dispatch?: {
    main?: string
    workers?: AccountOrder
    projects?: Record<string, AccountOrder>
  }
  titans?: Record<string, {
    polis?: string
    dispatch?: { use?: string[] }
  }>
}

interface TitanPoleis {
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

const accountsOf = ({ document }: { document: OldSettings }): Record<string, Account> => ({
  ...document.accounts,
  ...agentAccounts({ document: { global: document.global ?? {} } }),
})

function pickedAccounts({
  document,
  order = {},
  uses,
}: {
  document: OldSettings
  order?: AccountOrder
  uses: (string[] | undefined)[]
}): string[] {
  const accounts = accountsOf({ document })

  return HARNESSES.flatMap(harness => {
    const registered = Object.entries(accounts)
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

    const isOwnLogin = ({ name }: { name: string }) => {
      const folder = loginFolder({ account: accounts[name]! })

      return name === document.dispatch?.main || folder === defaultLogin({ provider: harness })
    }

    const own = registered.length === 1
      ? registered
      : registered.filter(name => isOwnLogin({ name }))
    const picked = (listed?.length ? listed : own.slice(
      0,
      1,
    )).filter(name => usable.includes(name))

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
  inUse,
}: {
  base: string
  accounts: string[]
  poleis: Record<string, Polis>
  inUse: Set<string | undefined>
}): string {
  const fits = ({ name }: { name: string }) => !poleis[name] || isDeepStrictEqual(
    new Set(poleis[name].accounts),
    new Set(accounts),
  )

  const belongsToAnother = ({ name }: { name: string }) => name !== base && inUse.has(name)

  let name = base

  for (let n = 2; !fits({ name }) || belongsToAnother({ name }); n++) {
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

function poleisFromOrders({
  document,
}: { document: OldSettings }): TitanPoleis | undefined {
  const { dispatch } = document
  const hasAccounts = Object.keys(accountsOf({ document })).length > 0
  const hasOrders = dispatch?.workers !== undefined || dispatch?.projects !== undefined
  const hasUseLists = Object.values(document.titans ?? {}).some(titan => titan.dispatch?.use)
  const hasLimits = hasUseLists || (hasOrders && hasAccounts)

  if (!hasLimits) {
    return undefined
  }

  const poleis: Record<string, Polis> = {}
  const titans: Record<string, string> = {}
  const inUse = new Set(Object.values(document.titans ?? {}).map(titan => titan.polis))
  const unlimitedFirst = Object.entries(document.titans ?? {})
    .toSorted((
      [
        , left,
      ],
      [
        , right,
      ],
    ) => Number(Boolean(left.dispatch?.use)) - Number(Boolean(right.dispatch?.use)))

  for (const [
    id,
    titan,
  ] of unlimitedFirst) {
    const use = titan.dispatch?.use
    const base = titan.polis ?? DEFAULT_POLIS
    const accounts = pickedAccounts({
      document,
      uses: [use],
    })
    const name = freeName({
      base,
      accounts,
      poleis,
      inUse,
    })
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
    ] = Object.entries(document.projects ?? {}).find(([
      , { repo },
    ]) => sameProjectPath({
      left: repo,
      right: path,
    })) ?? []
    const allowedToItsTitans = pickedAccounts({
      document,
      order,
      uses: (project?.titans ?? []).map(id => document.titans?.[id]?.dispatch?.use),
    })
    const accounts = allowedToItsTitans.length ? allowedToItsTitans : pickedAccounts({
      document,
      order,
      uses: [],
    })
    const name = freeName({
      base: slug({ name: column ?? basename(path) }),
      accounts,
      poleis,
      inUse,
    })
    poleis[name] ??= {
      folders: [],
      accounts,
    }
    poleis[name].folders.push(path)
  }

  for (const {
    repo,
    titans: owners = [],
  } of Object.values(document.projects ?? {})) {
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

function registerOwnLogins({
  accounts,
  poleis,
}: {
  accounts: Record<string, Account>
  poleis: Record<string, Polis>
}): Record<string, Account> {
  const listed = new Set(Object.values(poleis).flatMap(polis => polis.accounts))
  const added = HARNESSES.flatMap(provider => {
    const name = fallbackAccount({ provider })
    const folder = defaultLogin({ provider })
    const missing = listed.has(name) && !accounts[name]

    return missing && existsSync(folder) ? [
      [
        name,
        {
          provider,
          folder,
        },
      ] as const,
    ] : []
  })

  return {
    ...accounts,
    ...Object.fromEntries(added),
  }
}

function poleisWithEveryAccount({ document }: { document: OldSettings }): {
  accounts: Record<string, Account>
  poleis: Record<string, Polis>
} {
  const registered = accountsOf({ document })
  const ownLogins = HARNESSES.filter(harness => harness !== 'agent'
    && !Object.values(registered).some(({ provider }) => provider === harness))
    .map(provider => fallbackAccount({ provider }))
  const names = Object.values(document.titans ?? {}).map(titan => titan.polis ?? DEFAULT_POLIS)

  const withAccounts = ({ accounts }: { accounts: string[] }) => Object.fromEntries(names.map(
    name => [
      name,
      {
        folders: [],
        accounts,
      },
    ],
  ))

  const accounts = registerOwnLogins({
    accounts: document.accounts ?? {},
    poleis: withAccounts({ accounts: ownLogins }),
  })

  return {
    accounts,
    poleis: withAccounts({
      accounts: Object.keys(accountsOf({
        document: {
          ...document,
          accounts,
        },
      })),
    }),
  }
}

export function withPoleis<Document extends OldSettings>({
  document,
}: { document: Document }): Document {
  const found = document.poleis ? undefined : poleisFromOrders({ document })
  const next = structuredClone(document)

  delete next.dispatch?.workers
  delete next.dispatch?.projects

  for (const [
    id,
    titan,
  ] of Object.entries(next.titans ?? {})) {
    if (titan.dispatch?.use !== undefined) {
      delete titan.dispatch.use

      if (!Object.keys(titan.dispatch).length) {
        delete titan.dispatch
      }
    }

    const polis = found?.titans[id]

    if (polis && polis !== (titan.polis ?? DEFAULT_POLIS)) {
      titan.polis = polis
    }
  }

  if (found) {
    const accounts = registerOwnLogins({
      accounts: next.accounts ?? {},
      poleis: found.poleis,
    })
    next.accounts = accounts
    const usable = accountsOf({ document: next })
    const registered = Object.entries(found.poleis).map(([
      name,
      polis,
    ]) => [
      name,
      {
        ...polis,
        accounts: polis.accounts.filter(account => usable[account]),
      },
    ] as const)
    next.poleis = Object.fromEntries(registered.filter(([
      , polis,
    ]) => polis.accounts.length))
  }

  return next
}

const withAccountsInUse = ({ document }: { document: SettingsDocument }): SettingsDocument =>
  document.dispatch ? document : {
    ...document,
    accounts: {
      ...templateAccounts().accounts,
      ...document.accounts,
    },
  }

export const withPoleisInUse = ({ document }: { document: SettingsDocument }): SettingsDocument =>
  Object.keys(document.poleis ?? {}).length ? document : {
    ...document,
    ...poleisWithEveryAccount({ document: withAccountsInUse({ document }) }),
  }
