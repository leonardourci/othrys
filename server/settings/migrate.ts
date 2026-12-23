import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { titanIds } from '#core/home-migration.ts'
import { readNativeTitan } from '#core/native-read.ts'
import { othrysHome } from '#store/paths.ts'
import { appendJournal } from '#store/journal.ts'
import { replaceFile, writeDurably } from '#store/storage.ts'
import { TitanError } from '#store/errors.ts'
import { SETTING_KEYS, TITAN_SETTING_KEYS, type Settings } from '#settings/model.ts'
import { defaultTitanSettings, readSettingsFile, settingsChangesPath, settingsPath, TITAN_IDENTITY_FIELDS, updateSettingsFile, type ProjectSettings, type SettingsDocument, type TitanSettings } from '#settings/file.ts'
import { DEFAULT_SETTINGS } from '#settings/settings.ts'
import { polisFile, readMemory, saveMemory } from '#memory/files.ts'
import { withPoleis, type OldSettings } from '#poleis/poleis.service.ts'
import { canonicalProjectPath, sameProjectPath } from '#projects/identity.ts'
import { repoProjects } from '#projects/model.ts'
import { freeName, githubLinks } from '#projects/settings.ts'
import { withWriter } from '#core/writer.ts'
import { titanEvent } from '#titan/titan.ts'
import { decideView } from '#preferences/decisions.ts'
import { viewFor } from '#preferences/view.ts'
import { LEVEL_DEFAULTS } from '#workers/levels.ts'
import { templateDocument, type Candidate, type Level, type LevelName, type Rule } from '#workers/dispatch-config.ts'
import { checkLevels } from '#workers/dispatch-check.ts'
import type { Changelog } from '#changelog/notes.ts'
import { NOTHING_SEEN, seenAfter } from '#changelog/seen.ts'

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
  delete rules.levels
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

const pendingSettingsMove = ({ home }: { home: string }) => join(
  home,
  'settings-move.pending',
)

export async function moveSettingsFile({
  home = othrysHome(),
}: { home?: string } = {}): Promise<string | undefined> {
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
  const projects = new Map<string, ProjectSettings & {
    name: string
    repo: string
  }>()

  for (const titanId of titanIds()) {
    const { state } = readNativeTitan({ titanId })

    if (state.config?.removed) {
      continue
    }

    const titan: TitanSettings = {
      ...defaultTitanSettings(),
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

    for (const project of repoProjects({ projects: state.projects ?? [] })) {
      const path = canonicalProjectPath({ path: project.path }) ?? project.path
      const github = await githubLinks({ path: project.path })
      const saved = projects.get(path) ?? {
        name: project.name,
        repo: project.path,
        ...github.length ? { github } : {},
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
    ) => a.repo.localeCompare(b.repo))) {
    const name = Object.hasOwn(
      named,
      base,
    ) ? freeName({
        names: Object.keys(named),
        path: project.repo,
      }) : base

    named[name] = project
  }

  const global = Object.fromEntries(Object.entries({
    ...DEFAULT_SETTINGS,
    ...stored,
  }).filter(([key]) => !(TITAN_SETTING_KEYS as readonly string[]).includes(key)))

  try {
    writeDurably({
      path: pendingSettingsMove({ home }),
      data: '',
      flag: 'w',
    })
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

  return `Wrote ${settingsPath()}: ${Object.keys(titans).length} Titans, ${Object.keys(named).length} projects`
}

export async function finishSettingsMove({
  home = othrysHome(),
}: { home?: string } = {}): Promise<string | undefined> {
  const pending = pendingSettingsMove({ home })

  if (!existsSync(pending) && !oldFiles({ home }).length) {
    return undefined
  }

  const {
    document,
    issue,
  } = readSettingsFile()

  if (issue) {
    throw new TitanError({
      code: 'MIGRATION_FAILED',
      message: `Could not finish moving settings: ${issue}`,
    })
  }

  const columns = Object.entries(document.projects).flatMap(([
    name,
    project,
  ]) => project.repo ? [
    {
      name,
      repo: project.repo,
    },
  ] : [])
  let renamed = 0

  for (const titanId of titanIds()) {
    await withWriter({
      titanId,
      fn: ({ writer }) => {
        if (writer.state.config?.removed) {
          return
        }

        for (const card of Object.values(writer.state.cards)) {
          const column = card.project && columns.find(project => sameProjectPath({
            left: project.repo,
            right: card.project,
          }))

          if (!column || column.name === card.project) {
            continue
          }

          const decision = titanEvent({
            state: writer.state,
            meta: {
              at: new Date().toISOString(),
              actor: 'othrys',
            },
            cardId: card.id,
            change: {
              type: 'task.project',
              data: {
                before: card.project ?? null,
                after: column.name,
              },
            },
          })

          if ('event' in decision) {
            writer.append({ event: decision.event })
            renamed++
          }
        }

        const columnId = ({ id }: { id: string }) =>
          columns.find(project => project.repo === id)?.name ?? id
        const { workspace } = viewFor({ state: writer.state })
        const folded = workspace.foldedProjects.filter(id => columnId({ id }) !== id)
        const widths = Object.entries(workspace.projectWidths)
          .filter(([id]) => columnId({ id }) !== id)
        const layout = decideView({
          state: writer.state,
          patch: {
            workspace: {
              foldedProjects: Object.fromEntries(folded.flatMap(id => [
                [
                  id,
                  false,
                ],
                [
                  columnId({ id }),
                  true,
                ],
              ])),
              projectOrder: workspace.projectOrder.map(id => columnId({ id })),
              projectWidths: Object.fromEntries(widths.flatMap(([
                id,
                width,
              ]) => [
                [
                  id,
                  null,
                ],
                [
                  columnId({ id }),
                  width,
                ],
              ])),
            },
          },
          meta: {
            at: new Date().toISOString(),
            actor: 'othrys',
          },
        })

        if ('event' in layout) {
          writer.append({ event: layout.event })
        }
      },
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

  if (memoryMoved && existsSync(oldMemory)) {
    for (const entry of readdirSync(
      oldMemory,
      { withFileTypes: true },
    )) {
      if (!entry.isDirectory()) {
        continue
      }

      const folder = join(
        oldMemory,
        entry.name,
      )
      const files = readdirSync(
        folder,
        { withFileTypes: true },
      )

      if (files.length && files.every(file => file.isFile() && file.name.endsWith('.jsonl'))) {
        rmSync(
          folder,
          {
            recursive: true,
            force: true,
          },
        )
      }
    }
  }

  rmSync(
    pending,
    { force: true },
  )

  return [
    `Moved ${renamed} cards to their column names`,
    ...!memoryMoved && existsSync(oldMemory) && readdirSync(oldMemory).length
      ? [`Kept ${oldMemory}: run pnpm migrate-memory-files first, then delete it`]
      : [],
  ].join('\n')
}

export function migrateDevelopmentUpgradeChannel(): string | undefined {
  const path = settingsPath()

  if (!existsSync(path)) {
    return undefined
  }

  const text = readFileSync(
    path,
    'utf8',
  )
  let document: { global?: Fields } | null

  try {
    document = JSON.parse(text) as { global?: Fields } | null
  } catch (error) {
    if (!(error instanceof SyntaxError)) {
      throw error
    }

    return undefined
  }

  if (document?.global?.upgradeChannel !== 'development') {
    return undefined
  }

  document.global.upgradeChannel = 'canary'

  try {
    replaceFile({
      path,
      text: `${JSON.stringify(
        document,
        null,
        2,
      )}\n`,
    })
  } catch (error) {
    throw new TitanError({
      message: `Othrys could not rename upgradeChannel development to canary in ${path}: ${(error as Error).message}`,
      code: 'MIGRATION_FAILED',
      help: ['settings.json is unchanged and Othrys did not start; set upgradeChannel to canary in it, then start Othrys again'],
    })
  }

  appendJournal({
    path: settingsChangesPath(),
    entry: {
      at: new Date().toISOString(),
      actor: 'othrys',
      key: 'global.upgradeChannel',
      before: 'development',
      after: 'canary',
    },
  })

  return 'Renamed upgradeChannel development to canary'
}

export function migrateFocusModeDefault(): string | undefined {
  const marker = join(
    othrysHome(),
    'focus-mode-default-v1',
  )

  if (existsSync(marker)) {
    return undefined
  }

  const read = readSettingsFile()

  if (read.issue) {
    return undefined
  }

  const needsReset = read.document.global.focusMode === false

  if (needsReset) {
    updateSettingsFile({
      meta: {
        actor: 'othrys',
        at: new Date().toISOString(),
      },
      update: ({ document }) => ({
        ...document,
        global: {
          ...document.global,
          focusMode: true,
        },
      }),
    })
  }

  replaceFile({
    path: marker,
    text: '1\n',
  })

  return needsReset ? 'Enabled Focus mode for existing settings' : undefined
}

export function markInstalledChangesSeen({
  installed,
}: {
  installed?: Changelog
}): string | undefined {
  const marker = join(
    othrysHome(),
    'whats-new-seen-v1',
  )

  if (existsSync(marker)) {
    return undefined
  }

  if (readSettingsFile().issue) {
    return undefined
  }

  const fresh = titanIds({ includeRemoved: true }).length === 0
  const seen = fresh && installed?.items.length ? seenAfter({
    seen: NOTHING_SEEN,
    installed,
  }) : undefined

  if (seen) {
    updateSettingsFile({
      meta: {
        actor: 'othrys',
        at: new Date().toISOString(),
      },
      update: ({ document }) => ({
        ...document,
        global: {
          ...document.global,
          whatsNewSeen: seen,
        },
      }),
    })
  }

  replaceFile({
    path: marker,
    text: '1\n',
  })

  return seen ? 'Marked this build\'s changes as seen on a new home' : undefined
}

const RULE_LEVELS: Record<string, LevelName> = {
  mechanical: 'simple',
  build: 'medium',
  investigate: 'hard',
}

function levelFromRule({
  rule,
  level,
}: {
  rule: Rule
  level: LevelName
}): Level {
  const effort = rule.candidates[0]?.effort ?? LEVEL_DEFAULTS[level].effort
  const models = rule.candidates.map((candidate): Candidate => {
    const model = { ...candidate }
    delete model.effort

    return model
  })

  return {
    when: rule.when,
    effort,
    models,
  }
}

export function migrateDispatchLevels(): string | undefined {
  const marker = join(
    othrysHome(),
    'dispatch-levels-v1',
  )

  if (existsSync(marker)) {
    return undefined
  }

  const read = readSettingsFile()

  if (read.issue) {
    return undefined
  }

  const added: LevelName[] = []
  const skipped: string[] = []

  if (read.document.dispatch) {
    updateSettingsFile({
      meta: {
        actor: 'othrys',
        at: new Date().toISOString(),
      },
      update: ({ document }) => {
        const { dispatch } = document

        if (!dispatch) {
          return document
        }

        const levels = dispatch.levels ?? {}

        for (const [
          name,
          level,
        ] of Object.entries(RULE_LEVELS)) {
          const rule = dispatch.rules?.[name]

          if (!rule || levels[level]) {
            continue
          }

          const migrated = levelFromRule({
            rule,
            level,
          })

          const problems: string[] = []
          checkLevels({
            value: { [level]: migrated },
            accounts: document.accounts ?? {},
            error: ({ problem }) => {
              problems.push(problem)
            },
          })

          if (problems.length) {
            skipped.push(`${name}: ${problems.join(', ')}`)
            continue
          }

          levels[level] = migrated
          added.push(level)
        }

        if (added.length) {
          dispatch.levels = levels
        }

        return document
      },
    })
  }

  replaceFile({
    path: marker,
    text: '1\n',
  })

  const messages: string[] = []

  if (added.length) {
    messages.push(`Added dispatch levels ${added.join(', ')} from existing rules`)
  }

  if (skipped.length) {
    messages.push(`Skipped dispatch rules: ${skipped.join('; ')}`)
  }

  return messages.join('. ') || undefined
}

// The reader already sees older settings as poleis; this writes them down and removes the keys they replace.
export function migratePoleis(): string | undefined {
  const read = readSettingsFile()

  if (read.issue || !read.text) {
    return undefined
  }

  const before = JSON.parse(read.text) as OldSettings
  const after = withPoleis({ document: before })

  if (isDeepStrictEqual(
    before,
    after,
  )) {
    return undefined
  }

  for (const [
    id,
    { polis },
  ] of Object.entries(before.titans ?? {})) {
    const moved = after.titans?.[id]?.polis

    if (!polis || !moved || moved === polis) {
      continue
    }

    const text = readMemory({ file: polisFile({ polis }) })
    const file = polisFile({ polis: moved })

    if (text && !readMemory({ file })) {
      saveMemory({
        file,
        text,
      })
    }
  }

  replaceFile({
    path: settingsPath(),
    text: `${JSON.stringify(
      after,
      null,
      2,
    )}\n`,
  })
  const at = new Date().toISOString()

  for (const key of [
    'dispatch',
    'titans',
    'poleis',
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

  return `Wrote poleis ${Object.keys(after.poleis ?? {}).join(', ') || 'none'} in place of the account orders and use lists`
}
