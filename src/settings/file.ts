import { randomUUID } from 'node:crypto'
import { readFileSync, renameSync, rmSync, statSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { Meta } from '#app/command-meta.ts'
import { log } from '#app/diagnostics.ts'
import { POLIS_NAME } from '#memory/owner-polis.ts'
import { canonicalProjectPath } from '#projects/identity.ts'
import { TitanError } from '#store/errors.ts'
import { appendJournal } from '#store/journal.ts'
import { othrysHome } from '#store/paths.ts'
import { privateDir, withRegistryLock, writeDurably } from '#store/storage.ts'
import { LANDINGS, MERGERS, type Landing, type Merger } from '#tasks/delivery/model.ts'
import { TITAN_ID } from '#titan/identity.ts'
import { isTitanIcon, TITAN_MARK } from '#titan/titan-names.ts'
import type { Account, TitanDispatch } from '#workers/dispatch-config.ts'
import { checkDispatch } from '#workers/dispatch-check.ts'
import { DEFAULT_SETTINGS, patchSettings } from './settings.ts'
import { TITAN_SETTING_KEYS, type HelperSetting, type Settings } from './model.ts'

type GlobalSettings = Omit<Settings, (typeof TITAN_SETTING_KEYS)[number]>

export interface TitanSettings {
  name?: string
  icon?: string
  polis?: string
  command?: string
  commandOwnsFolder?: boolean
  helper: HelperSetting
  reviewMinutes: number
}

// A project is a board column; with a repo it also gets copies, pull request follow-up and its merge rule.
export interface ProjectSettings {
  // The repository folder; a column without one only tracks its tasks.
  repo?: string
  // The GitHub repositories, as owner/repo, whose pull requests belong to this column.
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
  'polis',
  'command',
  'commandOwnsFolder',
] as const

const TITAN_FIELDS = [
  'name',
  ...TITAN_IDENTITY_FIELDS,
  ...TITAN_SETTING_KEYS,
]

const GITHUB_REPOSITORY = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/

// What only a column with a repo can use.
const REPO_FIELDS = [
  'landing',
  'merge',
  'copy',
  'startCommand',
] as const

const PROJECT_FIELDS = [
  'repo',
  'github',
  'titans',
  'landing',
  'merge',
  'copy',
  'startCommand',
]

const invalid = ({
  path,
  detail,
}: {
  path: string
  detail: string
}): never => {
  throw new TitanError({
    message: `invalid setting ${path}: ${detail}`,
    code: 'VALIDATION_ERROR',
    help: ['Fix settings.json in the Othrys home; the last valid settings stay in use until then'],
  })
}

const record = ({
  value,
  path,
}: {
  value: unknown
  path: string
}): Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
  ? value as Record<string, unknown>
  : invalid({
    path,
    detail: 'expected an object',
  })

const onlyFields = ({
  value,
  fields,
  path,
}: {
  value: Record<string, unknown>
  fields: string[]
  path: string
}) => {
  const unknown = Object.keys(value).filter(key => !fields.includes(key))

  if (unknown.length) {
    invalid({
      path,
      detail: `unknown keys ${unknown.join(', ')}`,
    })
  }
}

function checkSettingsAtPath({
  input,
  path,
}: {
  input: Record<string, unknown>
  path: string
}): Settings {
  try {
    return patchSettings({
      current: DEFAULT_SETTINGS,
      input,
    })
  } catch (error) {
    if (error instanceof TitanError) {
      return invalid({
        path,
        detail: error.message.replace(
          /^invalid setting: /,
          '',
        ),
      })
    }

    throw error
  }
}

function globalSettings({ value }: { value: unknown }): GlobalSettings {
  const input = record({
    value: value === undefined ? {} : value,
    path: 'global',
  })
  const own = TITAN_SETTING_KEYS.filter(key => key in input)

  if (own.length) {
    invalid({
      path: 'global',
      detail: `${own.join(', ')} belong to each Titan, under titans.<id>`,
    })
  }

  const global: Partial<Settings> = checkSettingsAtPath({
    input,
    path: 'global',
  })

  for (const key of TITAN_SETTING_KEYS) {
    delete global[key]
  }

  return global as GlobalSettings
}

export function titanDefaults(): TitanSettings {
  return {
    helper: DEFAULT_SETTINGS.helper,
    reviewMinutes: DEFAULT_SETTINGS.reviewMinutes,
  }
}

function titanSettings({
  value,
  path,
}: {
  value: unknown
  path: string
}): TitanSettings {
  const input = record({
    value,
    path,
  })
  onlyFields({
    value: input,
    fields: TITAN_FIELDS,
    path,
  })
  const shared = checkSettingsAtPath({
    input: Object.fromEntries(TITAN_SETTING_KEYS.filter(key => key in input).map(key => [
      key,
      input[key],
    ])),
    path,
  })
  const titan: TitanSettings = {
    helper: shared.helper,
    reviewMinutes: shared.reviewMinutes,
  }

  for (const key of [
    'name',
    'command',
  ] as const) {
    if (input[key] === undefined) {
      continue
    }

    if (typeof input[key] !== 'string' || (key === 'name' && !input[key].trim())) {
      invalid({
        path: `${path}.${key}`,
        detail: key === 'name' ? 'expected a name' : 'expected a shell command',
      })
    }

    titan[key] = input[key] as string
  }

  if (input.icon !== undefined && (typeof input.icon !== 'string' || input.icon === TITAN_MARK || !isTitanIcon({ icon: input.icon }))) {
    invalid({
      path: `${path}.icon`,
      detail: 'expected an icon id from the Titan icon list; leave it out for the Titan mark',
    })
  }

  if (input.polis !== undefined && (typeof input.polis !== 'string' || !POLIS_NAME.test(input.polis))) {
    invalid({
      path: `${path}.polis`,
      detail: 'expected a polis name of lowercase letters, digits and dashes',
    })
  }

  if (input.commandOwnsFolder !== undefined && typeof input.commandOwnsFolder !== 'boolean') {
    invalid({
      path: `${path}.commandOwnsFolder`,
      detail: 'expected true or false',
    })
  }

  for (const key of [
    'icon',
    'polis',
    'commandOwnsFolder',
  ] as const) {
    if (input[key] !== undefined) {
      Object.assign(
        titan,
        { [key]: input[key] },
      )
    }
  }

  return titan
}

function projectSettings({
  value,
  path,
}: {
  value: unknown
  path: string
}): ProjectSettings {
  const input = record({
    value,
    path,
  })
  onlyFields({
    value: input,
    fields: PROJECT_FIELDS,
    path,
  })

  if (input.repo !== undefined && (typeof input.repo !== 'string' || !isAbsolute(input.repo))) {
    invalid({
      path: `${path}.repo`,
      detail: 'expected an absolute repository folder path',
    })
  }

  const needsRepo = REPO_FIELDS.filter(key => input[key] !== undefined)

  if (input.repo === undefined && needsRepo.length) {
    invalid({
      path,
      detail: `${needsRepo.join(', ')} need a repo`,
    })
  }

  const github = input.github ?? []

  if (!Array.isArray(github) || github.some(repository => typeof repository !== 'string' || !GITHUB_REPOSITORY.test(repository))
    || new Set(github).size !== github.length) {
    invalid({
      path: `${path}.github`,
      detail: 'expected a list of GitHub repositories as owner/repo, each once',
    })
  }

  const titans = input.titans === undefined ? [] : input.titans

  if (!Array.isArray(titans) || titans.some(id => typeof id !== 'string' || !TITAN_ID.test(id)) || new Set(titans).size !== titans.length) {
    invalid({
      path: `${path}.titans`,
      detail: 'expected a list of Titan ids, each once',
    })
  }

  const project: ProjectSettings = {
    titans: [...titans as string[]],
  }

  if (input.repo !== undefined) {
    project.repo = input.repo as string
  }

  if ((github as string[]).length) {
    project.github = [...github as string[]]
  }

  if (input.landing !== undefined) {
    project.landing = LANDINGS.find(landing => landing === input.landing) ?? invalid({
      path: `${path}.landing`,
      detail: `expected ${LANDINGS.join(' or ')}`,
    })
  }

  if (input.merge !== undefined) {
    project.merge = MERGERS.find(merger => merger === input.merge) ?? invalid({
      path: `${path}.merge`,
      detail: `expected ${MERGERS.join(' or ')}`,
    })
  }

  if (project.merge === 'auto' && project.landing === 'branch') {
    invalid({
      path: `${path}.merge`,
      detail: 'auto merges pull requests once their checks are green, so it needs landing pr',
    })
  }

  if (input.copy !== undefined) {
    if (typeof input.copy !== 'string' || !input.copy.trim()) {
      invalid({
        path: `${path}.copy`,
        detail: 'expected a shell command; leave it out to copy with git worktree',
      })
    }

    project.copy = input.copy as string
  }

  if (input.startCommand !== undefined) {
    const start = record({
      value: input.startCommand,
      path: `${path}.startCommand`,
    })
    onlyFields({
      value: start,
      fields: [
        'name',
        'command',
        'bringsOwnFolder',
      ],
      path: `${path}.startCommand`,
    })

    if (typeof start.name !== 'string' || !start.name.trim() || typeof start.command !== 'string' || !start.command.trim()
      || (start.bringsOwnFolder !== undefined && typeof start.bringsOwnFolder !== 'boolean')) {
      invalid({
        path: `${path}.startCommand`,
        detail: 'expected { name, command, bringsOwnFolder? }',
      })
    }

    project.startCommand = {
      name: start.name as string,
      command: start.command as string,
      bringsOwnFolder: start.bringsOwnFolder === true,
    }
  }

  return project
}

function checkSettingsDocument({ value }: { value: unknown }): SettingsDocument {
  const input = record({
    value,
    path: 'settings.json',
  })
  onlyFields({
    value: input,
    fields: SECTIONS,
    path: 'settings.json',
  })
  const titans = record({
    value: input.titans === undefined ? {} : input.titans,
    path: 'titans',
  })
  const projects = record({
    value: input.projects === undefined ? {} : input.projects,
    path: 'projects',
  })
  const projectNamesByPath = new Map<string, string>()
  const document: SettingsDocument = {
    global: globalSettings({ value: input.global }),
    titans: Object.fromEntries(Object.entries(titans).map(([
      id,
      titan,
    ]) => {
      if (!TITAN_ID.test(id)) {
        invalid({
          path: `titans.${id}`,
          detail: 'not a Titan id',
        })
      }

      return [
        id,
        titanSettings({
          value: titan,
          path: `titans.${id}`,
        }),
      ]
    })),
    projects: Object.fromEntries(Object.entries(projects).map(([
      name,
      project,
    ]) => {
      if (!name.trim()) {
        invalid({
          path: 'projects',
          detail: 'a project needs a name',
        })
      }

      const checked = projectSettings({
        value: project,
        path: `projects.${name}`,
      })
      const path = checked.repo && (canonicalProjectPath({ path: checked.repo }) ?? checked.repo)
      const existing = path && projectNamesByPath.get(path)

      if (existing) {
        invalid({
          path: `projects.${name}.repo`,
          detail: `the same folder is already the repo of ${existing}`,
        })
      }

      if (path) {
        projectNamesByPath.set(
          path,
          name,
        )
      }

      return [
        name,
        checked,
      ]
    })),
  }

  if (input.dispatch !== undefined || input.accounts !== undefined) {
    const errors = checkDispatch({
      document: {
        ...record({
          value: input.dispatch === undefined ? {} : input.dispatch,
          path: 'dispatch',
        }),
        accounts: record({
          value: input.accounts === undefined ? {} : input.accounts,
          path: 'accounts',
        }),
      },
    }).filter(found => found.level === 'error' && !found.readable)

    if (errors.length) {
      invalid({
        path: 'dispatch',
        detail: errors.map(found => `${found.path} ${found.problem}`).join('; '),
      })
    }

    document.dispatch = structuredClone(input.dispatch ?? {}) as TitanDispatch
    document.accounts = structuredClone(input.accounts ?? {}) as Record<string, Account>
  }

  return document
}

const emptySettings = (): SettingsDocument => checkSettingsDocument({ value: {} })

const serialized = ({ document }: { document: SettingsDocument }) => `${JSON.stringify(
  document,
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

  for (const section of SECTIONS) {
    compare({
      key: section,
      left: before[section as keyof SettingsDocument],
      right: after[section as keyof SettingsDocument],
      depth: section === 'titans' || section === 'projects' ? 2 : 1,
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

    if (previous && previous.text !== text) {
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
        key: 'unread',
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

      const text = serialized({ document: after })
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
