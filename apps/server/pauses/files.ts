import { appendLog, readLog, type LogPosition } from '#store/log.ts'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { TitanState } from '#store/model.ts'
import { titanDir } from '#store/home-migration.ts'
import { othrysHome, privateDir, replaceFile } from '#store/storage.ts'
import { projectFolderName } from '#projects/folder-name.ts'
import { TitanError } from '#store/errors.ts'
import type { Pause } from './model.ts'

interface ScopeState {
  v: 1
  id: string
  at: string
  pause: Pause | null
  log?: LogPosition
}

const savedScopes = new Map<string, ScopeState | undefined>()
let savedScopesRevision = 0

export const pauseFilesRevision = (): number => savedScopesRevision

export function clearPauseFiles(): void {
  savedScopes.clear()
  savedScopesRevision++
}

function projectFile({ project }: { project: string }): string {
  return join(
    othrysHome(),
    'projects',
    projectFolderName({ name: project }),
    'project.json',
  )
}

function readScope({ path }: { path: string }): ScopeState | undefined {
  if (savedScopes.has(path)) {
    return savedScopes.get(path)
  }

  try {
    const value = JSON.parse(readFileSync(
      path,
      'utf8',
    )) as ScopeState

    const recorded = value.pause?.id && value.pause.at && value.pause.reason
    const validPause = value.pause === null || recorded

    if (value.v !== 1 || !validPause) {
      throw new TitanError({
        code: 'VALIDATION_ERROR',
        message: `Invalid pause state: ${path}`,
      })
    }

    savedScopes.set(
      path,
      value,
    )

    return value
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      savedScopes.set(
        path,
        undefined,
      )

      return undefined
    }

    throw error
  }
}

export function savePauseScope({
  titanId,
  project,
  pause,
  at,
  id,
  actor,
  reason,
}: {
  titanId: string
  project?: string
  pause: Pause | null
  at: string
  id: string
  actor: string
  reason: string
}): void {
  const path = project === undefined ? join(
    titanDir({ titanId }),
    'titan.json',
  ) : projectFile({ project })
  privateDir({ dir: dirname(path) })
  const value: ScopeState = {
    v: 1,
    id,
    at,
    pause,
  }

  if (project !== undefined) {
    const previous = readScope({ path })
    const log = join(
      dirname(path),
      'project.log',
    )
    let recorded = false
    const position = readLog({
      path: log,
      after: previous?.log,
      accept: ({ entry }) => {
        recorded ||= entry.id === id
      },
    })
    value.log = appendLog({
      path: log,
      after: position,
      entries: recorded || previous?.id === id ? [] : [
        {
          id,
          at,
          by: 'daemon',
          t: pause ? 'paused' : 'resumed',
          actor,
          reason,
          pause,
        },
      ],
    })
  }

  replaceFile({
    path,
    text: `${JSON.stringify(
      value,
      null,
      2,
    )}\n`,
  })
  savedScopes.set(
    path,
    value,
  )
  savedScopesRevision++
}

function newerScope({
  state,
  key,
  saved,
}: {
  state: TitanState
  key: string
  saved: ScopeState
}): boolean {
  const current = state.pauseChanges?.[key]

  if (!current || current === saved.id) {
    return true
  }

  const previous = state.eventIds[saved.id]

  return previous === undefined || previous > (state.eventIds[current] ?? 0)
}

export function withPauseFiles({
  state,
  titanId,
}: {
  state: TitanState
  titanId: string
}): TitanState {
  const own = readScope({
    path: join(
      titanDir({ titanId }),
      'titan.json',
    ),
  })
  let projects = { ...state.projectPauses }

  for (const project of state.projects ?? []) {
    const folder = projectFolderName({ name: project.name })
    const saved = readScope({ path: projectFile({ project: project.name }) })

    if (saved && newerScope({
      state,
      key: `project:${folder}`,
      saved,
    })) {
      if (saved.pause) {
        projects = {
          ...projects,
          [folder]: saved.pause,
        }
      } else {
        delete projects[folder]
      }
    }
  }

  const current = own && newerScope({
    state,
    key: 'titan',
    saved: own,
  })
  const pause = current ? own.pause ?? undefined : state.pause

  if (JSON.stringify(pause) === JSON.stringify(state.pause)
    && JSON.stringify(projects) === JSON.stringify(state.projectPauses ?? {})) {
    return state
  }

  return {
    ...state,
    pause,
    projectPauses: projects,
  }
}
