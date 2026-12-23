import { existsSync } from 'node:fs'
import { basename } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { sameProjectPath } from '#projects/identity.ts'
import { agentAccounts, type SettingsDocument } from '#settings/file.ts'
import { within } from '#store/paths.ts'
import { defaultLogin, loginFolder, type Account, type Harness } from '#workers/dispatch-config.ts'
import { fallbackAccount, HARNESSES } from '#workers/providers.ts'
import { realFolder } from './folders.ts'
import { DEFAULT_POLIS, type Polis } from './schema.ts'

type AccountOrder = Partial<Record<Harness, string[]>>

// The keys that chose accounts before poleis, as an older settings.json may still have them.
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

// The poleis that keep what dispatch.workers, dispatch.projects and the use lists allowed.
function poleisFromOrders({
  document,
}: { document: OldSettings }): TitanPoleis | undefined {
  const { dispatch } = document
  const chooses = dispatch?.workers !== undefined || dispatch?.projects !== undefined
    || Object.values(document.titans ?? {}).some(titan => titan.dispatch?.use)

  if (!Object.keys(accountsOf({ document })).length || !chooses) {
    return undefined
  }

  const poleis: Record<string, Polis> = {}
  const titans: Record<string, string> = {}
  // New Titans join the polis named shared, so a limited Titan takes that name only when no other Titan has it.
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
    const accounts = pickedAccounts({
      document,
      order,
      uses: (project?.titans ?? []).map(id => document.titans?.[id]?.dispatch?.use),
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

// A default login the old settings let run without registering it stays usable as a registered account.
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

// Settings from before poleis, with the poleis that keep their limits in place of the old keys.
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
    delete titan.dispatch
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
