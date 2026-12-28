import { existsSync } from 'node:fs'
import { accountsHere, defaultLogin, type Account } from '#accounts/dispatch-config.ts'
import { fallbackAccount, HARNESSES } from '#agents/providers.ts'
import type { Meta } from '#cli/command-meta.ts'
import { agentAccounts, defaultTitanSettings, readSettingsFile, updateSettingsFile, type SettingsDocument } from '#settings/file.ts'
import { HOME_OR_ABSOLUTE } from './identity.ts'

export interface LimitChange {
  folders?: string[]
  accounts?: string[]
  add?: string
  drop?: string
}

const LIMIT_FLAGS = [
  'folders',
  'accounts',
  'add',
  'drop',
] as const

const appliedEventIds = new Set<string>()

const listed = ({ text }: { text: string }) => [
  ...new Set(text.split(',').map(entry => entry.trim())
    .filter(Boolean)),
]

export function limitChange({
  values,
}: {
  values: Record<string, unknown>
}): LimitChange | undefined {
  if (LIMIT_FLAGS.every(flag => values[flag] === undefined)) {
    return undefined
  }

  const {
    folders,
    accounts,
    add,
    drop,
  } = values as Partial<Record<(typeof LIMIT_FLAGS)[number], string>>

  return {
    ...folders === undefined ? {} : { folders: listed({ text: folders }) },
    ...accounts === undefined ? {} : { accounts: listed({ text: accounts }) },
    add,
    drop,
  }
}

export const isLimitFlag = ({ flag }: { flag: string }) =>
  (LIMIT_FLAGS as readonly string[]).includes(flag)

export function registerOwnLogins({
  accounts,
  listed,
}: {
  accounts: Record<string, Account>
  listed: string[]
}): Record<string, Account> {
  const added = HARNESSES.flatMap(provider => {
    const name = fallbackAccount({ provider })
    const folder = defaultLogin({ provider })
    const missing = listed.includes(name) && !accounts[name]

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

// Every account in use, registered under the name it has, so that a Titan can list all but one of them.
function everyAccount({ document }: { document: SettingsDocument }): Record<string, Account> {
  const inUse = {
    ...document.dispatch ? {} : accountsHere({ document }),
    ...document.accounts,
  }
  const providers = new Set(Object.values(inUse).map(({ provider }) => provider))

  return registerOwnLogins({
    accounts: inUse,
    listed: HARNESSES.filter(harness => harness !== 'agent' && !providers.has(harness))
      .map(provider => fallbackAccount({ provider })),
  })
}

function withLimitChange({
  document,
  titanId,
  change,
}: {
  document: SettingsDocument
  titanId: string
  change: LimitChange
}): SettingsDocument {
  const {
    add,
    drop,
    ...lists
  } = change
  const next = {
    ...document,
    titans: {
      ...document.titans,
      [titanId]: {
        ...defaultTitanSettings(),
        ...document.titans[titanId],
        ...lists,
      },
    },
  }
  const titan = next.titans[titanId]!

  for (const [
    entry,
    stays,
  ] of [
      [
        add,
        true,
      ],
      [
        drop,
        false,
      ],
    ] as const) {
    if (entry === undefined) {
      continue
    }

    const field = HOME_OR_ABSOLUTE.test(entry) ? 'folders' : 'accounts'

    if (field === 'accounts' && !titan.accounts) {
      next.accounts = everyAccount({ document: next })
      titan.accounts = Object.keys({
        ...next.accounts,
        ...agentAccounts({ document: next }),
      })
    }

    const others = (titan[field] ?? []).filter(other => other !== entry)
    titan[field] = stays ? [
      ...others,
      entry,
    ] : others
  }

  return next
}

export function saveTitanLimits({
  titanId,
  change,
  meta,
}: {
  titanId: string
  change: LimitChange
  meta: Pick<Meta, 'actor' | 'at' | 'id' | 'ifRevision'>
}): {
  titan: string
  folders: string[]
  accounts: string[] | 'every registered account'
  changed: string[]
  revision: number
} {
  const isRepeat = meta.id !== undefined && appliedEventIds.has(meta.id)
  const changed = isRepeat ? [] : updateSettingsFile({
    meta,
    ifRevision: meta.ifRevision,
    update: ({ document }) => withLimitChange({
      document,
      titanId,
      change,
    }),
  }).changed

  if (meta.id !== undefined) {
    appliedEventIds.add(meta.id)
  }

  const {
    document,
    revision,
  } = readSettingsFile()
  const {
    folders = [],
    accounts = 'every registered account',
  } = document.titans[titanId] ?? {}

  return {
    titan: titanId,
    folders,
    accounts,
    changed,
    revision,
  }
}
