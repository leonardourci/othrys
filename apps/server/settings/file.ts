import { randomUUID } from 'node:crypto'
import { readFileSync, renameSync, rmSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { Meta } from '#cli/command-meta.ts'
import { log } from '#diagnostics/diagnostics.ts'
import { titanAccountIssues } from '#titan/limit-check.ts'
import { canonicalProjectPath } from '#projects/identity.ts'
import { TitanError } from '#store/errors.ts'
import { appendJournal } from '#store/journal.ts'
import { othrysHome } from '#store/paths.ts'
import { privateDir, syncDirectory, withRegistryLock, writeDurably } from '#store/storage.ts'
import type { Landing, Merger } from '#tasks/delivery/model.ts'
import type { Account, TitanDispatch } from '#accounts/dispatch-config.ts'
import { checkDispatch } from '#accounts/dispatch-check.ts'
import { DEFAULT_SETTINGS, MAX_LOG_DAYS, MAX_LOG_MB } from './settings.ts'
import { SETTINGS_SCHEMA } from './schema.ts'
import { schemaFile } from './schema-file.ts'
import { issuesText, schemaIssues, type SettingIssue } from './schema-check.ts'
import { withListedModels } from '#accounts/levels.ts'
import { normalizeHelper } from './patch.ts'
import { movePoleisToTitans, withTitanLimits } from './poleis-move.ts'
import { TITAN_SETTING_KEYS, type HelperSetting, type Settings } from './model.ts'

type GlobalSettings = Omit<Settings, (typeof TITAN_SETTING_KEYS)[number]>

export interface TitanSettings {
  name?: string
  icon?: string
  folders?: string[]
  accounts?: string[]
  command?: string
  commandOwnsFolder?: boolean
  helper: HelperSetting
  helperTurnMinutes: number
  reviewMinutes: number
  deslop?: boolean
  computer?: boolean
  memoryTokens?: number
}

export interface ProjectSettings {
  repo?: string
  github?: string[]
  titans: string[]
  landing?: Landing
  merge?: Merger
  copy?: string
  install?: string
  deslop?: boolean
  memoryTokens?: number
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
  'projects',
]

export const TITAN_IDENTITY_FIELDS = [
  'icon',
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

const invalid = ({ issues }: { issues: SettingIssue[] }): never => {
  throw new TitanError({
    message: `invalid setting ${issuesText({ issues })}`,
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

function settingPathOfDispatchPointer({ pointer }: { pointer: string }): string[] {
  const keys = pointer.split('/').slice(1)
    .map(key => key.replaceAll(
      '~1',
      '/',
    ).replaceAll(
      '~0',
      '~',
    ))

  return keys[0] === 'accounts' ? keys : [
    'dispatch',
    ...keys,
  ]
}

function acrossSectionIssues({ document }: { document: SettingsDocument }): SettingIssue[] {
  const issues: SettingIssue[] = []
  const repos = new Map<string, string>()

  for (const [
    name,
    project,
  ] of Object.entries(document.projects)) {
    const repo = project.repo && (canonicalProjectPath({ path: project.repo }) ?? project.repo)
    const sameRepo = repo && repos.get(repo)

    if (sameRepo) {
      issues.push({
        path: [
          'projects',
          name,
          'repo',
        ],
        problem: `the same folder is already the repo of ${sameRepo}`,
      })
    }

    if (repo) {
      repos.set(
        repo,
        name,
      )
    }

    if (project.merge === 'auto' && project.landing === 'branch') {
      issues.push({
        path: [
          'projects',
          name,
          'merge',
        ],
        problem: 'auto merges pull requests once their checks are green, so it needs landing pr',
      })
    }

    const linked = new Set<string>()

    for (const [
      index,
      repository,
    ] of (project.github ?? []).entries()) {
      const key = repository.toLowerCase()

      if (linked.has(key)) {
        issues.push({
          path: [
            'projects',
            name,
            'github',
            index,
          ],
          problem: `lists ${repository} twice`,
        })
      }

      linked.add(key)
    }
  }

  const accounts = {
    ...document.accounts,
    ...agentAccounts({ document }),
  }

  issues.push(...titanAccountIssues({
    titans: document.titans,
    accounts,
  }))

  if (document.dispatch) {
    const errors = checkDispatch({
      document: {
        ...document.dispatch,
        accounts,
      },
    }).filter(found => found.level === 'error' && !found.readable)
    issues.push(...errors.map(({
      path,
      problem,
    }) => ({
      path: settingPathOfDispatchPointer({ pointer: path }),
      problem,
    })))
  }

  return issues
}

function withoutListedAccounts({ dispatch }: { dispatch: TitanDispatch }): TitanDispatch {
  const complete = { ...dispatch }

  if (dispatch.levels) {
    complete.levels = Object.fromEntries(Object.entries(dispatch.levels).map(([
      name,
      level,
    ]) => [
      name,
      withListedModels({ list: level }),
    ]))
  }

  if (typeof dispatch.helper === 'object') {
    complete.helper = withListedModels({ list: dispatch.helper })
  }

  return complete
}

function completeDocument({ value }: { value: unknown }): SettingsDocument {
  const limited = withTitanLimits({
    document: value as Partial<SettingsDocument> & { $schema?: string },
  })
  const input = structuredClone(limited)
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
    document.dispatch = withoutListedAccounts({ dispatch: input.dispatch ?? {} })
    document.accounts = input.accounts ?? {}
  }

  return document
}

// Settings that are gone; a file written before still holds them.
const RETIRED_GLOBAL_KEYS = new Set(['lastMessageOnCards'])

function withoutRetiredSettings({ value }: { value: unknown }): unknown {
  if (value === null || typeof value !== 'object' || !('global' in value)) {
    return value
  }

  const { global } = value

  if (global === null || typeof global !== 'object' || Array.isArray(global)) {
    return value
  }

  return {
    ...value,
    global: Object.fromEntries(Object.entries(global)
      .filter(([key]) => !RETIRED_GLOBAL_KEYS.has(key))),
  }
}

function examineDocument({ value }: { value: unknown }): {
  document?: SettingsDocument
  issues: SettingIssue[]
} {
  const current = withoutRetiredSettings({ value })
  const issues = [
    ...schemaIssues({
      schema: SETTINGS_SCHEMA,
      value: current,
      path: [],
    }),
  ]

  if (issues.length) {
    return { issues }
  }

  const document = completeDocument({ value: current })

  return {
    document,
    issues: acrossSectionIssues({ document }),
  }
}

export const settingIssues = ({ value }: { value: unknown }) => examineDocument({ value }).issues

function checkSettingsDocument({ value }: { value: unknown }): SettingsDocument {
  const {
    document,
    issues,
  } = examineDocument({ value })

  return document && !issues.length ? document : invalid({ issues })
}

const emptySettings = (): SettingsDocument => checkSettingsDocument({ value: {} })

// The owner's own limits are unknown, so nothing is hidden or deleted for its age.
const settingsWhileUnread = (): SettingsDocument => checkSettingsDocument({
  value: {
    global: {
      doneAfterHours: 'off',
      logDays: MAX_LOG_DAYS,
      logMaxMB: MAX_LOG_MB,
    },
  },
})

const serializeWithSchema = ({ document }: { document: SettingsDocument }) => `${JSON.stringify(
  {
    $schema: schemaFile(),
    ...document,
  },
  null,
  2,
)}\n`

export interface SettingsChange {
  before: SettingsDocument
  after: SettingsDocument
  actor: string
  at: string
}

type ChangeListener = ({
  before,
  after,
  actor,
  at,
}: SettingsChange) => void

const changeListeners = new Set<ChangeListener>()

export function onSettingsChange({ listener }: { listener: ChangeListener }): () => void {
  changeListeners.add(listener)

  return () => changeListeners.delete(listener)
}

export const HAND_EDIT = 'file'
const UNREAD_AT_START = 'unread'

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
}: SettingsChange) {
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

  for (const listener of changeListeners) {
    listener({
      before,
      after,
      actor,
      at,
    })
  }
}

let issued = {
  key: 'missing',
  revision: 0,
}

// Pages drop a revision lower than the last one they saw, and a backup put back keeps its old modification time, so the
// revision comes from the change time and only grows.
const fileStat = () => {
  const stat = statSync(
    settingsPath(),
    { throwIfNoEntry: false },
  )
  const key = stat ? `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}` : 'missing'

  if (key !== issued.key) {
    issued = {
      key,
      revision: Math.max(
        Math.round((stat?.ctimeMs ?? 0) * 1000),
        issued.revision + 1,
      ),
    }
  }

  return issued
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
    const { key: readKey } = stat

    if (previous?.key === readKey) {
      return {
        document: previous.document,
        revision: previous.revision,
        text: previous.text,
      }
    }

    if (previous && rejected?.key === readKey) {
      return {
        document: previous.document,
        revision: previous.revision,
        issue: rejected.issue,
      }
    }

    const saved = readKey === 'missing' ? '' : readFileSync(
      settingsPath(),
      'utf8',
    )
    const document = readKey === 'missing' && !previous
      ? emptySettings()
      : checkSettingsDocument({ value: JSON.parse(saved) as unknown })
    const text = saved && movePoleisToTitans({ text: saved })
    const {
      key,
      revision,
    } = text === saved ? stat : fileStat()

    if (previous && previous.key !== UNREAD_AT_START && previous.text !== text) {
      recordChanges({
        before: previous.document,
        after: document,
        actor: HAND_EDIT,
        at: new Date().toISOString(),
      })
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
    const document = previous?.document ?? settingsWhileUnread()

    if (!previous) {
      applied = {
        key: UNREAD_AT_START,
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

export function unreadSettings(): string | undefined {
  const { issue } = readSettingsFile()

  return issue && applied?.key === UNREAD_AT_START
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

function writeDocument({
  before,
  after,
  sourceKey,
  meta,
}: {
  before: SettingsDocument
  after: SettingsDocument
  sourceKey?: string
  meta: Pick<Meta, 'actor' | 'at'>
}): void {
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

  syncDirectory({ dir: othrysHome() })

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

      writeDocument({
        before,
        after,
        sourceKey,
        meta,
      })

      return {
        before,
        after,
        changed: found.map(change => change.key),
      }
    },
  })
}

export function settingsFileText(): {
  text: string
  revision: number
} {
  const { revision } = fileStat()

  return {
    text: readFileSync(
      settingsPath(),
      'utf8',
    ),
    revision,
  }
}

export function replaceSettingsText({
  text,
  revision,
  meta,
}: {
  text: string
  revision: number
  meta: Pick<Meta, 'actor' | 'at'>
}): {
  before: SettingsDocument
  after: SettingsDocument
} {
  return withRegistryLock({
    fn: () => {
      const { document: before } = readSettingsFile()
      const source = fileStat()

      if (source.revision !== revision) {
        throw new TitanError({
          message: 'settings.json changed since you opened it',
          code: 'REVISION_CONFLICT',
          help: ['Read it again and repeat your change'],
        })
      }

      const after = checkSettingsDocument({ value: JSON.parse(text) as unknown })
      writeDocument({
        before,
        after,
        sourceKey: source.key,
        meta,
      })

      return {
        before,
        after,
      }
    },
  })
}
