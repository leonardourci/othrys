import { randomUUID } from 'node:crypto'
import { readFileSync, renameSync, rmSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { Meta } from '#core/command-meta.ts'
import { log } from '#core/diagnostics.ts'
import { poleisIssue, withPoleis, type Polis } from '#poleis/poleis.service.ts'
import { canonicalProjectPath } from '#projects/identity.ts'
import { TitanError } from '#store/errors.ts'
import { appendJournal } from '#store/journal.ts'
import { othrysHome } from '#store/paths.ts'
import { privateDir, withRegistryLock, writeDurably } from '#store/storage.ts'
import type { Landing, Merger } from '#tasks/delivery/model.ts'
import type { Account, TitanDispatch } from '#workers/dispatch-config.ts'
import { checkDispatch } from '#workers/dispatch-check.ts'
import { DEFAULT_SETTINGS } from './settings.ts'
import { SETTINGS_SCHEMA } from './schema.ts'
import { schemaFile } from './schema-file.ts'
import { firstSchemaIssue } from './schema-check.ts'
import { normalizeHelper } from './patch.ts'
import { TITAN_SETTING_KEYS, type HelperSetting, type Settings } from './model.ts'

type GlobalSettings = Omit<Settings, (typeof TITAN_SETTING_KEYS)[number]>

export interface TitanSettings {
  name?: string
  icon?: string
  polis?: string
  command?: string
  commandOwnsFolder?: boolean
  helper: HelperSetting
  helperTurnMinutes: number
  reviewMinutes: number
}

export interface ProjectSettings {
  repo?: string
  github?: string[]
  titans: string[]
  landing?: Landing
  merge?: Merger
  copy?: string
  startCommand?: {
    name: string
    command: string
    bringsOwnFolder: boolean
  }
}

export interface SettingsDocument {
  global: GlobalSettings
  titans: Record<string, TitanSettings>
  dispatch?: TitanDispatch
  accounts?: Record<string, Account>
  poleis?: Record<string, Polis>
  projects: Record<string, ProjectSettings>
}

export const settingsPath = () => join(
  othrysHome(),
  'settings.json',
)

export const settingsChangesPath = () => join(
  othrysHome(),
  'settings-changes.jsonl',
)

const SECTIONS = [
  'global',
  'titans',
  'dispatch',
  'accounts',
  'poleis',
  'projects',
]

export const TITAN_IDENTITY_FIELDS = [
  'icon',
  'polis',
  'command',
  'commandOwnsFolder',
] as const

export function agentAccounts({
  document,
}: {
  document: { global: Pick<Partial<GlobalSettings>, 'agents'> }
}): Record<string, Account> {
  return Object.fromEntries(Object.entries(document.global.agents ?? {}).map(([
    name,
    config,
  ]) => [
    `agent:${name}`,
    {
      provider: 'agent',
      folder: join(
        othrysHome(),
        'agents',
        name,
      ),
      label: config.label,
    },
  ]))
}

const invalid = ({ issue }: { issue: string }): never => {
  throw new TitanError({
    message: `invalid setting ${issue}`,
    code: 'VALIDATION_ERROR',
    help: ['Fix settings.json in the Othrys home; the last valid settings stay in use until then'],
  })
}

export function defaultTitanSettings(): TitanSettings {
  return {
    helper: DEFAULT_SETTINGS.helper,
    helperTurnMinutes: DEFAULT_SETTINGS.helperTurnMinutes,
    reviewMinutes: DEFAULT_SETTINGS.reviewMinutes,
  }
}

const globalDefaults = (): GlobalSettings => {
  const global: Partial<Settings> = structuredClone(DEFAULT_SETTINGS)

  for (const key of TITAN_SETTING_KEYS) {
    delete global[key]
  }

  return global as GlobalSettings
}

function checkAcrossSections({ document }: { document: SettingsDocument }) {
  const repos = new Map<string, string>()

  for (const [
    name,
    project,
  ] of Object.entries(document.projects)) {
    const repo = project.repo && (canonicalProjectPath({ path: project.repo }) ?? project.repo)
    const sameRepo = repo && repos.get(repo)

    if (sameRepo) {
      invalid({ issue: `projects.${name}.repo: the same folder is already the repo of ${sameRepo}` })
    }

    if (repo) {
      repos.set(
        repo,
        name,
      )
    }

    if (project.merge === 'auto' && project.landing === 'branch') {
      invalid({ issue: `projects.${name}.merge: auto merges pull requests once their checks are green, so it needs landing pr` })
    }

    const linked = new Set<string>()

    for (const repository of project.github ?? []) {
      const key = repository.toLowerCase()

      if (linked.has(key)) {
        invalid({ issue: `projects.${name}.github: lists ${repository} twice` })
      }

      linked.add(key)
    }
  }

  const accounts = {
    ...document.accounts,
    ...agentAccounts({ document }),
  }
  const poleis = document.poleis && poleisIssue({
    poleis: document.poleis,
    accounts,
  })

  if (poleis) {
    invalid({ issue: poleis })
  }

  if (document.dispatch) {
    const errors = checkDispatch({
      document: {
        ...document.dispatch,
        accounts,
      },
    }).filter(found => found.level === 'error' && !found.readable)

    if (errors.length) {
      invalid({ issue: `dispatch: ${errors.map(found => `${found.path} ${found.problem}`).join('; ')}` })
    }
  }
}

function checkSettingsDocument({ value }: { value: unknown }): SettingsDocument {
  const issue = firstSchemaIssue({
    schema: SETTINGS_SCHEMA,
    value,
    path: '',
  })

  if (issue) {
    invalid({ issue })
  }

  const input = withPoleis({ document: value as Partial<SettingsDocument> & { $schema?: string } })
  delete input.$schema
  const document: SettingsDocument = {
    ...input,
    global: {
      ...globalDefaults(),
      ...input.global,
    },
    titans: Object.fromEntries(Object.entries(input.titans ?? {}).map(([
      id,
      titan,
    ]) => [
      id,
      {
        ...defaultTitanSettings(),
        ...titan,
        helper: normalizeHelper({ helper: titan.helper ?? DEFAULT_SETTINGS.helper }),
      },
    ])),
    projects: Object.fromEntries(Object.entries(input.projects ?? {}).map(([
      name,
      project,
    ]) => {
      if (!project.github?.length) {
        delete project.github
      }

      if (project.startCommand && project.startCommand.bringsOwnFolder === undefined) {
        project.startCommand.bringsOwnFolder = false
      }

      return [
        name,
        {
          ...project,
          titans: project.titans ?? [],
        },
      ]
    })),
  }

  if (input.dispatch !== undefined || input.accounts !== undefined) {
    document.dispatch = input.dispatch ?? {} as TitanDispatch
    document.accounts = input.accounts ?? {}
  }

  checkAcrossSections({ document })

  return document
}

const emptySettings = (): SettingsDocument => checkSettingsDocument({ value: {} })

const serializeWithSchema = ({ document }: { document: SettingsDocument }) => `${JSON.stringify(
  {
    $schema: schemaFile(),
    ...document,
  },
  null,
  2,
)}\n`

type HandEdit = ({
  before,
  after,
  at,
}: {
  before: SettingsDocument
  after: SettingsDocument
  at: string
}) => void

const handEditListeners = new Set<HandEdit>()

export function onHandEdit({ listener }: { listener: HandEdit }): () => void {
  handEditListeners.add(listener)

  return () => handEditListeners.delete(listener)
}

// The key of settings that stand in for a file that could not be read at the start.
const UNREAD = 'unread'

let applied: {
  key: string
  revision: number
  text: string
  document: SettingsDocument
  home: string
} | undefined
let rejected: {
  key: string
  issue: string
} | undefined

export interface SettingsFileRead {
  document: SettingsDocument
  revision: number
  text?: string
  issue?: string
}

type Change = {
  key: string
  before: unknown
  after: unknown
}

function changes({
  before,
  after,
}: {
  before: SettingsDocument
  after: SettingsDocument
}): Change[] {
  const found: Change[] = []

  const compare = ({
    key,
    left,
    right,
    depth,
  }: {
    key: string
    left: unknown
    right: unknown
    depth: number
  }) => {
    if (isDeepStrictEqual(
      left,
      right,
    )) {
      return
    }

    const objects = [
      left,
      right,
    ].every(value => typeof value === 'object' && value !== null && !Array.isArray(value))

    if (!depth || !objects) {
      found.push({
        key,
        before: left,
        after: right,
      })

      return
    }

    const previous = left as Record<string, unknown>
    const next = right as Record<string, unknown>

    for (const name of new Set([
      ...Object.keys(previous),
      ...Object.keys(next),
    ])) {
      compare({
        key: `${key}.${name}`,
        left: Object.hasOwn(
          previous,
          name,
        ) ? previous[name] : undefined,
        right: Object.hasOwn(
          next,
          name,
        ) ? next[name] : undefined,
        depth: depth - 1,
      })
    }
  }

  const previous = before as unknown as Record<string, unknown>
  const next = after as unknown as Record<string, unknown>

  for (const section of new Set([
    ...SECTIONS,
    ...Object.keys(previous),
    ...Object.keys(next),
  ])) {
    compare({
      key: section,
      left: Object.hasOwn(
        previous,
        section,
      ) ? previous[section] : undefined,
      right: Object.hasOwn(
        next,
        section,
      ) ? next[section] : undefined,
      depth: [
        'titans',
        'poleis',
        'projects',
      ].includes(section) ? 2 : Number(SECTIONS.includes(section)),
    })
  }

  return found
}

function recordChanges({
  before,
  after,
  actor,
  at,
}: {
  before: SettingsDocument
  after: SettingsDocument
  actor: string
  at: string
}) {
  for (const change of changes({
    before,
    after,
  })) {
    appendJournal({
      path: settingsChangesPath(),
      entry: {
        at,
        actor,
        ...change,
      },
    })
  }
}

const fileStat = () => {
  const stat = statSync(
    settingsPath(),
    { throwIfNoEntry: false },
  )

  return stat ? {
    key: `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`,
    revision: Math.round(stat.mtimeMs * 1000),
  } : {
    key: 'missing',
    revision: 0,
  }
}

export function resetSettingsReadCache(): void {
  applied = undefined
  rejected = undefined
}

export function readSettingsFile(): SettingsFileRead {
  const home = othrysHome()
  const previous = applied?.home === home ? applied : undefined
  let stat: ReturnType<typeof fileStat> | undefined

  try {
    stat = fileStat()
    const {
      key,
      revision,
    } = stat

    if (previous?.key === key) {
      return {
        document: previous.document,
        revision: previous.revision,
        text: previous.text,
      }
    }

    if (previous && rejected?.key === key) {
      return {
        document: previous.document,
        revision: previous.revision,
        issue: rejected.issue,
      }
    }

    const text = key === 'missing' ? '' : readFileSync(
      settingsPath(),
      'utf8',
    )
    const document = key === 'missing' && !previous
      ? emptySettings()
      : checkSettingsDocument({ value: JSON.parse(text) as unknown })

    if (previous && previous.key !== UNREAD && previous.text !== text) {
      const at = new Date().toISOString()
      recordChanges({
        before: previous.document,
        after: document,
        actor: 'file',
        at,
      })

      for (const listener of handEditListeners) {
        listener({
          before: previous.document,
          after: document,
          at,
        })
      }
    }

    applied = {
      key,
      revision,
      text,
      document,
      home,
    }
    rejected = undefined

    return {
      document,
      revision,
      text,
    }
  } catch (error) {
    const issue = error instanceof SyntaxError ? `settings.json is not valid JSON: ${error.message}` : (error as Error).message
    const reported = rejected?.key === stat?.key && rejected?.issue === issue
    rejected = {
      key: stat?.key ?? 'unreadable',
      issue,
    }
    const document = previous?.document ?? emptySettings()

    if (!previous) {
      applied = {
        key: UNREAD,
        revision: 0,
        text: '',
        document,
        home,
      }
    }

    if (!reported) {
      log({
        level: 'error',
        operation: 'settings.invalid',
        error: issue,
      })
    }

    return {
      document,
      revision: previous?.revision ?? 0,
      issue,
    }
  }
}

// Set when the start could not read settings.json and it is still wrong, so not even the last valid settings are known.
export function unreadSettings(): string | undefined {
  const { issue } = readSettingsFile()

  return issue && applied?.key === UNREAD
    ? `Othrys starts no agent until ${settingsPath()} is right again. ${issue}. The last good values are in ${basename(settingsChangesPath())} beside it.`
    : undefined
}

export function settingsReplacement({ value }: { value: unknown }): {
  document: SettingsDocument
  changed: string[]
} {
  const document = checkSettingsDocument({ value })

  return {
    document,
    changed: changes({
      before: readSettingsFile().document,
      after: document,
    }).map(change => change.key),
  }
}

export function updateSettingsFile({
  meta,
  update,
  ifRevision,
  initialize = false,
}: {
  meta: Pick<Meta, 'actor' | 'at'>
  update({ document }: { document: SettingsDocument }): SettingsDocument
  ifRevision?: number
  initialize?: boolean
}): {
  before: SettingsDocument
  after: SettingsDocument
  changed: string[]
} {
  return withRegistryLock({
    fn: () => {
      const read = readSettingsFile()

      if (read.issue) {
        throw new TitanError({
          message: read.issue,
          code: 'CONFLICT',
          help: ['Fix settings.json before changing settings another way, so the edit in it is not lost'],
        })
      }

      if (ifRevision !== undefined && read.revision !== ifRevision) {
        throw new TitanError({
          message: `revision ${read.revision}, not ${ifRevision}`,
          code: 'REVISION_CONFLICT',
        })
      }

      const before = read.document
      const sourceKey = applied?.key
      const after = checkSettingsDocument({ value: update({ document: structuredClone(before) }) })
      const found = changes({
        before,
        after,
      })

      if (!found.length && !(initialize && sourceKey === 'missing')) {
        return {
          before,
          after: before,
          changed: [],
        }
      }

      const text = serializeWithSchema({ document: after })
      const path = settingsPath()
      privateDir({ dir: othrysHome() })
      const temp = `${path}.${randomUUID()}.tmp`

      try {
        writeDurably({
          path: temp,
          data: text,
          flag: 'w',
        })

        if (fileStat().key !== sourceKey) {
          throw new TitanError({
            message: 'settings.json changed during the save',
            code: 'REVISION_CONFLICT',
          })
        }

        renameSync(
          temp,
          path,
        )
      } finally {
        rmSync(
          temp,
          { force: true },
        )
      }

      applied = {
        ...fileStat(),
        text,
        document: after,
        home: othrysHome(),
      }
      recordChanges({
        before,
        after,
        actor: meta.actor,
        at: meta.at,
      })

      return {
        before,
        after,
        changed: found.map(change => change.key),
      }
    },
  })
}
