import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { titanIds } from '#app/home-migration.ts'
import { readNativeTitan } from '#app/native-read.ts'
import { othrysHome } from '#store/paths.ts'
import { TitanError } from '#store/errors.ts'
import { SETTING_KEYS, TITAN_SETTING_KEYS, type Settings } from '#settings/model.ts'
import { settingsPath, titanDefaults, TITAN_IDENTITY_FIELDS, updateSettingsFile, type ProjectSettings, type SettingsDocument, type TitanSettings } from '#settings/file.ts'
import { DEFAULT_SETTINGS } from '#settings/settings.ts'
import { canonicalProjectPath } from '#projects/identity.ts'
import { freeName } from '#projects/settings.ts'
import { templateDocument } from '#workers/dispatch-config.ts'

type Fields = Record<string, unknown>

const jsonLines = ({ path }: { path: string }): Fields[] => existsSync(path)
  ? readFileSync(
    path,
    'utf8',
  ).split('\n')
    .filter(Boolean)
    .map(line => {
      const entry: unknown = JSON.parse(line)

      return legacyRecord({
        value: entry,
        path,
      })
    })
  : []

function json({ path }: { path: string }): Fields | undefined {
  if (!existsSync(path)) {
    return undefined
  }

  const value: unknown = JSON.parse(readFileSync(
    path,
    'utf8',
  ))

  return legacyRecord({
    value,
    path,
  })
}

function legacyRecord({
  value,
  path,
}: {
  value: unknown
  path: string
}): Fields {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TitanError({
      code: 'MIGRATION_FAILED',
      message: `Expected an object in ${path}`,
    })
  }

  return value as Fields
}

function storedSettings({ home }: { home: string }): Partial<Settings> {
  const stored: Fields = {}

  for (const entry of jsonLines({
    path: join(
      home,
      'settings',
      'events.jsonl',
    ),
  })) {
    if (entry.v !== 1) {
      throw new TitanError({
        code: 'MIGRATION_FAILED',
        message: 'Expected a version 1 settings entry in settings/events.jsonl',
      })
    }

    Object.assign(
      stored,
      legacyRecord({
        value: entry.after,
        path: 'settings/events.jsonl (after)',
      }),
    )
  }

  return Object.fromEntries(Object.entries(stored)
    .filter(([key]) => (SETTING_KEYS as readonly string[]).includes(key)))
}

function storedDispatch({ home }: { home: string }): Pick<SettingsDocument, 'dispatch' | 'accounts'> {
  const config = join(
    home,
    'config',
  )
  const logged = jsonLines({
    path: join(
      config,
      'dispatch-changes.jsonl',
    ),
  }).findLast(entry => Object.hasOwn(
    entry,
    'document',
  ))?.document

  if (logged !== undefined) {
    const {
      accounts,
      ...dispatch
    } = legacyRecord({
      value: logged,
      path: 'config/dispatch-changes.jsonl (document)',
    })

    return {
      dispatch: dispatch as unknown as SettingsDocument['dispatch'],
      accounts: accounts as SettingsDocument['accounts'],
    }
  }

  const dispatch = json({
    path: join(
      config,
      'titan-dispatch.json',
    ),
  })

  const accountsFile = json({
    path: join(
      config,
      'titan-accounts.json',
    ),
  })

  if (!dispatch && !accountsFile) {
    return {}
  }

  const {
    accounts: defaults,
    ...rules
  } = templateDocument()
  const overrides = Object.entries(dispatch ?? {}).filter(([
    , value,
  ]) => {
    if (value === null || value === '') {
      return false
    }

    return typeof value !== 'object' || Object.keys(value).length > 0
  })

  return {
    dispatch: {
      ...rules,
      ...Object.fromEntries(overrides),
    },
    accounts: accountsFile ? (accountsFile.accounts ?? {}) as SettingsDocument['accounts'] : defaults,
  }
}

const oldFiles = ({ home }: { home: string }) => [
  join(
    home,
    'settings',
    'events.jsonl',
  ),
  join(
    home,
    'config',
    'dispatch-changes.jsonl',
  ),
  join(
    home,
    'config',
    'titan-dispatch.json',
  ),
  join(
    home,
    'config',
    'titan-accounts.json',
  ),
].filter(path => existsSync(path))

// Remove the 0.1 settings migration in 0.3.0.
export function migrateSettingsFile({
  home = othrysHome(),
}: { home?: string } = {}): string | undefined {
  if (existsSync(settingsPath()) || (!oldFiles({ home }).length && !titanIds().length)) {
    return undefined
  }

  let stored: Partial<Settings>

  try {
    stored = storedSettings({ home })
  } catch (error) {
    throw new TitanError({
      code: 'MIGRATION_FAILED',
      message: `Could not read old settings in ${home}: ${(error as Error).message}`,
    })
  }

  const titans: Record<string, TitanSettings> = {}
  const projects = new Map<string, ProjectSettings & { name: string }>()

  for (const titanId of titanIds()) {
    const { state } = readNativeTitan({ titanId })

    if (state.config?.removed) {
      continue
    }

    const titan: TitanSettings = {
      ...titanDefaults(),
      ...Object.fromEntries(TITAN_SETTING_KEYS.flatMap(key => stored[key] === undefined ? [] : [
        [
          key,
          stored[key],
        ],
      ])),
    }

    if (state.config) {
      titan.name = state.config.name

      for (const key of TITAN_IDENTITY_FIELDS) {
        if (state.config[key] !== undefined) {
          Object.assign(
            titan,
            { [key]: state.config[key] },
          )
        }
      }
    }

    titans[titanId] = titan

    for (const project of state.projects ?? []) {
      const path = canonicalProjectPath({ path: project.path }) ?? project.path
      const saved = projects.get(path) ?? {
        name: project.name,
        path: project.path,
        titans: [],
        ...project.landing ? { landing: project.landing } : {},
        ...project.merge ? { merge: project.merge } : {},
        ...project.copy ? { copy: project.copy } : {},
        ...project.startCommand ? { startCommand: project.startCommand } : {},
      }

      if (!project.detached) {
        saved.titans.push(titanId)
      }

      projects.set(
        path,
        saved,
      )
    }
  }

  const named = Object.create(null) as SettingsDocument['projects']

  for (const {
    name: base,
    ...project
  } of [...projects.values()].toSorted((
      a,
      b,
    ) => a.path.localeCompare(b.path))) {
    const name = Object.hasOwn(
      named,
      base,
    ) ? freeName({
        names: Object.keys(named),
        path: project.path,
      }) : base

    named[name] = project
  }

  const global = Object.fromEntries(Object.entries({
    ...DEFAULT_SETTINGS,
    ...stored,
  }).filter(([key]) => !(TITAN_SETTING_KEYS as readonly string[]).includes(key)))

  try {
    updateSettingsFile({
      initialize: true,
      meta: {
        actor: 'othrys',
        at: new Date().toISOString(),
      },
      update: () => ({
        global: global as SettingsDocument['global'],
        titans,
        projects: named,
        ...storedDispatch({ home }),
      }),
    })
  } catch (error) {
    throw new TitanError({
      message: `Othrys could not move its settings into ${settingsPath()}: ${(error as Error).message}`,
      code: 'MIGRATION_FAILED',
      help: ['The old settings files are unchanged and Othrys did not start; ask your Titan to help fix them, then start Othrys again'],
    })
  }

  for (const path of [
    join(
      home,
      'settings',
    ),
    join(
      home,
      'config',
    ),
  ]) {
    rmSync(
      path,
      {
        recursive: true,
        force: true,
      },
    )
  }

  const oldMemory = join(
    home,
    'projects',
  )
  const memoryMoved = existsSync(join(
    home,
    'memory',
  ))

  if (memoryMoved) {
    rmSync(
      oldMemory,
      {
        recursive: true,
        force: true,
      },
    )
  }

  return [
    `Wrote ${settingsPath()}: ${Object.keys(titans).length} Titans, ${Object.keys(named).length} projects`,
    ...!memoryMoved && existsSync(oldMemory) && readdirSync(oldMemory).length
      ? [`Kept ${oldMemory}: run pnpm migrate-memory-files first, then delete it`]
      : [],
  ].join('\n')
}
