import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { defaultLogin, loginFolder, type Account, type Harness } from '#accounts/dispatch-config.ts'
import { fallbackAccount, HARNESSES } from '#agents/providers.ts'
import { installedVersion } from '#cli/version.ts'
import { memoryFiles, nightRulesFile, readMemory, saveMemory, titanArchiveFile, titanFile } from '#memory/files.ts'
import { BEFORE_TITANS_FILE } from '#memory/names.ts'
import { headingsInsideSection, WORKER_HEADING } from '#memory/worker-section.ts'
import { sameProjectPath } from '#projects/identity.ts'
import { appendJournal } from '#store/journal.ts'
import { othrysHome, within } from '#store/paths.ts'
import { privateDir, replaceFile } from '#store/storage.ts'
import { TitanError } from '#store/errors.ts'
import { realFolder } from '#titan/folders.ts'
import { registerOwnLogins } from '#titan/limit-edit.ts'
import { agentAccounts, readSettingsFile, settingsChangesPath, settingsPath, type ProjectSettings, type SettingsDocument, type TitanSettings } from './file.ts'
import { issuesText, schemaIssues } from './schema-check.ts'
import type { SettingSchema } from './schema.ts'

// Before a Titan held its own folders and accounts, a polis held them for its Titans. Its keys stay in settings.json and
// its files in memory/ untouched, because the version before still reads them after a way back. Nothing here reads them
// again once a Titan has folders of its own.
const DEFAULT_POLIS = 'shared'

interface Polis {
  folders: string[]
  accounts: string[]
}

type AccountOrder = Partial<Record<Harness, string[]>>

type OldTitan = Partial<TitanSettings> & {
  polis?: string
  dispatch?: { use?: string[] }
}

export interface OldSettings {
  global?: Pick<Partial<SettingsDocument['global']>, 'agents'>
  accounts?: SettingsDocument['accounts']
  projects?: Record<string, Partial<ProjectSettings> & { poleis?: string[] }>
  poleis?: Record<string, Polis>
  dispatch?: {
    main?: string
    workers?: AccountOrder
    projects?: Record<string, AccountOrder>
  }
  titans?: Record<string, OldTitan>
}

const LIST: SettingSchema = {
  type: 'array',
  items: { type: 'string' },
}

function requireOldShape({ document }: { document: OldSettings }): void {
  const issues = [
    ...schemaIssues({
      value: document.poleis ?? {},
      path: ['poleis'],
      schema: {
        type: 'object',
        additionalProperties: {
          type: 'object',
          additionalProperties: true,
          required: [
            'folders',
            'accounts',
          ],
          properties: {
            folders: LIST,
            accounts: LIST,
          },
        },
      },
    }),
  ]

  if (issues.length) {
    throw new TitanError({
      message: `invalid setting ${issuesText({ issues })}`,
      code: 'VALIDATION_ERROR',
    })
  }
}

const poleisOf = ({ document }: { document: OldSettings }) =>
  Object.keys(document.poleis ?? {}).length ? document.poleis : undefined

const polisOf = ({ titan }: { titan: OldTitan }) => titan.polis ?? DEFAULT_POLIS

const accountsOf = ({ document }: { document: OldSettings }): Record<string, Account> => ({
  ...document.accounts,
  ...agentAccounts({ document: { global: document.global ?? {} } }),
})

// The version before refuses settings whose polis names an account that is no longer registered.
export const withoutAccounts = ({
  document,
  gone,
}: {
  document: SettingsDocument
  gone({ account }: { account: string }): boolean
}): SettingsDocument => {
  const next = structuredClone(document)
  const holders: { accounts?: string[] }[] = [
    ...Object.values(next.titans),
    ...Object.values((next as OldSettings).poleis ?? {}),
  ]

  for (const holder of holders) {
    if (holder.accounts) {
      holder.accounts = holder.accounts.filter(account => !gone({ account }))
    }
  }

  return next
}

// KEEP: agents outlive a way back to the version before, whose file guard asks for this name.
export const polisBefore = ({
  document,
  titanId,
}: {
  document: SettingsDocument
  titanId: string
}): string => (document as OldSettings).titans?.[titanId]?.polis ?? DEFAULT_POLIS

const allowedBy = ({
  use,
  name,
  provider,
}: {
  use?: string[]
  name: string
  provider: string
}) => !use || use.includes(name) || use.includes(provider)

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

const hasOrders = ({ document }: { document: OldSettings }) => {
  const {
    dispatch,
    titans = {},
  } = document
  const hasLists = dispatch?.workers !== undefined || dispatch?.projects !== undefined

  return Object.values(titans).some(titan => titan.dispatch?.use)
    || (hasLists && Object.keys(accountsOf({ document })).length > 0)
}

// Before 0.6 a list of accounts per project and per Titan said what a start could use.
function accountsFromOrders({
  document,
  titanId,
}: {
  document: OldSettings
  titanId: string
}): string[] {
  const uses = [document.titans![titanId]!.dispatch?.use]
  const projects = Object.values(document.projects ?? {})
    .filter(({ titans }) => titans?.includes(titanId))
  const orders = Object.entries(document.dispatch?.projects ?? {})
    .filter(([path]) => projects.some(({ repo }) => sameProjectPath({
      left: repo,
      right: path,
    })))
    .map(([
      , order,
    ]) => order)

  return [
    ...new Set([
      undefined,
      ...orders,
    ].flatMap(order => pickedAccounts({
      document,
      order,
      uses,
    }))),
  ]
}

const holds = ({
  folders,
  path,
}: {
  folders: string[]
  path: string
}) => folders.some(folder => within({
  root: realFolder({ path: folder }),
  path: realFolder({ path }),
}))

// A project could be shared with a polis whose folders do not hold it.
function foldersOf({
  document,
  polis,
}: {
  document: OldSettings
  polis: string
}): string[] {
  const { folders = [] } = document.poleis?.[polis] ?? {}
  const shared = Object.values(document.projects ?? {}).flatMap(({
    repo,
    poleis,
  }) => repo && poleis?.includes(polis) && !holds({
    folders,
    path: repo,
  }) ? [repo] : [])

  return [
    ...folders,
    ...shared,
  ]
}

const memoryOf = ({ polis }: { polis: string }) => `poleis/${polis}.md`

function withTitansForEmptyPoleis({ document }: { document: OldSettings }): NonNullable<OldSettings['titans']> {
  const titans = { ...document.titans }
  const used = new Set(Object.values(titans).map(titan => polisOf({ titan })))

  for (const [
    polis,
    { folders },
  ] of Object.entries(document.poleis ?? {})) {
    const holdsNothing = !folders.length && !readMemory({ file: memoryOf({ polis }) })

    if (used.has(polis) || holdsNothing) {
      continue
    }

    let id = polis

    for (let n = 2; titans[id]; n++) {
      id = `${polis}-${n}`
    }

    titans[id] = {
      name: `${polis[0]!.toUpperCase()}${polis.slice(1)}`,
      polis,
    }
  }

  return titans
}

export function withTitanLimits<Document extends OldSettings>({
  document,
}: {
  document: Document
}): Document {
  const titans = Object.values(document.titans ?? {})
  const moved = titans.some(({ folders }) => folders !== undefined)
  const poleis = poleisOf({ document })
  const ordered = !poleis && hasOrders({ document })
  const hasPolis = titans.some(({ polis }) => polis !== undefined)
    || readMemory({ file: memoryOf({ polis: DEFAULT_POLIS }) }) !== ''

  if (moved || (!poleis && !ordered && !hasPolis)) {
    return document
  }

  requireOldShape({ document })
  const next: OldSettings = structuredClone(document)

  if (next.titans || poleis) {
    next.titans = withTitansForEmptyPoleis({ document: next })
  }

  for (const [
    id,
    titan,
  ] of Object.entries(next.titans ?? {})) {
    const polis = polisOf({ titan })

    if (poleis) {
      titan.folders = foldersOf({
        document,
        polis,
      })
      titan.accounts = [...poleis[polis]?.accounts ?? []]
    } else {
      titan.folders = ordered ? Object.values(document.projects ?? {})
        .flatMap(({
          repo,
          titans,
        }) => repo && titans?.includes(id) ? [repo] : []) : []

      if (ordered) {
        titan.accounts = accountsFromOrders({
          document,
          titanId: id,
        })
      }
    }
  }

  if (ordered) {
    next.accounts = registerOwnLogins({
      accounts: next.accounts ?? {},
      listed: Object.values(next.titans ?? {}).flatMap(({ accounts = [] }) => accounts),
    })
    const usable = accountsOf({ document: next })

    for (const titan of Object.values(next.titans ?? {})) {
      titan.accounts = titan.accounts?.filter(account => usable[account])
    }
  }

  delete next.dispatch?.workers
  delete next.dispatch?.projects

  for (const titan of Object.values(next.titans ?? {})) {
    delete titan.dispatch
  }

  return next as Document
}

const copyPath = () => join(
  othrysHome(),
  BEFORE_TITANS_FILE,
)

// Titans the move added for a polis that had none.
export function newTitansOfMove(): [string, TitanSettings][] {
  if (!existsSync(copyPath())) {
    return []
  }

  const { settings } = JSON.parse(readFileSync(
    copyPath(),
    'utf8',
  )) as { settings: OldSettings }
  const poleis = new Set(Object.keys(settings.poleis ?? {}))

  return Object.entries(readSettingsFile().document.titans).filter(([
    id,
    titan,
  ]) => !settings.titans?.[id] && poleis.has((titan as OldTitan).polis ?? ''))
}

type Blocks = ({
  source,
  added,
}: {
  source: string
  added: string
}) => string[]

function joined({
  text,
  added,
  from,
  blocks,
}: {
  text: string
  added: string
  from: string
  blocks: Blocks
}): string {
  const source = `From memory/${from}`

  if (!added.trim() || text.includes(source)) {
    return text
  }

  return `${[
    text.trimEnd(),
    ...blocks({
      source,
      added: added.trimEnd(),
    }),
  ].filter(Boolean).join('\n\n')}\n`
}

// The memories a Titan takes over from its polis, by file name. `read` tells a memory as it is now.
export function movedMemories({
  titans = {},
  read,
}: {
  titans?: OldSettings['titans']
  read({ file }: { file: string }): string
}): Record<string, string> {
  return Object.fromEntries(Object.entries(titans).flatMap(([
    id,
    titan,
  ]) => {
    const polis = polisOf({ titan })

    const moves: {
      from: string
      to: string
      blocks: Blocks
    }[] = [
      {
        from: memoryOf({ polis }),
        to: titanFile({ titanId: id }),
        blocks: ({
          source,
          added,
        }) => [
          WORKER_HEADING,
          source,
          headingsInsideSection({ text: added }),
        ],
      },
      {
        from: `archive/${polis}.md`,
        to: titanArchiveFile({ titanId: id }),
        blocks: ({
          source,
          added,
        }) => [
          `## ${source}`,
          added,
        ],
      },
    ]

    const rulesFile = nightRulesFile({ titanId: id })
    const oldRules = read({ file: `poleis/${polis}.hypnos.md` })
    const rules = oldRules && !read({ file: rulesFile }) ? [
      [
        rulesFile,
        oldRules,
      ] as const,
    ] : []

    const memories = moves.flatMap(({
      from,
      to,
      blocks,
    }) => {
      const before = read({ file: to })
      const text = joined({
        text: before,
        added: read({ file: from }),
        from,
        blocks,
      })

      return text === before ? [] : [
        [
          to,
          text,
        ] as const,
      ]
    })

    return [
      ...rules,
      ...memories,
    ]
  }))
}

export function joinOldMemories({ titans }: { titans?: OldSettings['titans'] }): void {
  for (const [
    file,
    text,
  ] of Object.entries(movedMemories({
      titans,
      read: readMemory,
    }))) {
    saveMemory({
      file,
      text,
    })
  }
}

function keepCopy({ settings }: { settings: unknown }): void {
  const copy = copyPath()

  if (existsSync(copy)) {
    return
  }

  const bundle = {
    othrys: installedVersion(),
    settings,
    memory: Object.fromEntries(memoryFiles({ includeOld: true }).map(({ file }) => [
      file,
      readMemory({ file }),
    ])),
  }
  privateDir({ dir: dirname(copy) })
  replaceFile({
    path: copy,
    text: `${JSON.stringify(
      bundle,
      null,
      2,
    )}\n`,
  })
}

// The settings are written last: until then a start does the whole move again and finds what it already joined.
export function movePoleisToTitans({ text }: { text: string }): string {
  const before = JSON.parse(text) as OldSettings
  const after = withTitanLimits({ document: before })

  if (after === before) {
    return text
  }

  keepCopy({ settings: before })

  joinOldMemories({ titans: after.titans })

  const written = `${JSON.stringify(
    after,
    null,
    2,
  )}\n`
  replaceFile({
    path: settingsPath(),
    text: written,
  })
  const at = new Date().toISOString()

  for (const key of [
    'titans',
    'accounts',
    'dispatch',
  ] as const) {
    if (!isDeepStrictEqual(
      before[key],
      after[key],
    )) {
      appendJournal({
        path: settingsChangesPath(),
        entry: {
          at,
          actor: 'othrys',
          key,
          before: before[key],
          after: after[key],
        },
      })
    }
  }

  return written
}
