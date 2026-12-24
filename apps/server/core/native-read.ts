import { existsSync, lstatSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { TITAN_ID } from '#titan/identity.ts'
import { COMPONENT, titanFiles, taskFiles } from '#store/file-home.ts'
import { readLog, STATE_KIND, type LogEntry } from '#store/log.ts'
import { othrysHome } from '#store/paths.ts'
import { assembleNative, nativeId, nativeReferences, reduceNative, type NativeState } from './native-state.ts'
import { NativePositions } from './native-positions.ts'
import type { TitanState } from './model.ts'
import { activityPath, readActivity, restoreTurns } from './activity-log.ts'
import { indexTaskFolders, indexedTasksOf } from '#store/task-index.ts'

function directories({ path }: { path: string }): string[] {
  if (!existsSync(path)) {
    return []
  }

  return readdirSync(
    path,
    { withFileTypes: true },
  ).filter(entry => entry.isDirectory() && COMPONENT.test(entry.name))
    .map(entry => entry.name)
}

export function nativeTitanIds(): string[] {
  const home = othrysHome()

  return directories({
    path: join(
      home,
      'titans',
    ),
  }).filter(titan => TITAN_ID.test(titan)
    && existsSync(join(
      titanFiles({
        home,
        titan,
      }),
      'titan.log',
    )))
    .sort()
}

export function readNativeTitan({ titanId }: { titanId: string }): {
  dir: string
  state: TitanState
} {
  const home = othrysHome()
  indexTaskFolders({ home })
  const dir = titanFiles({
    home,
    titan: titanId,
  })
  const scopes = [
    {
      id: titanId,
      path: join(
        dir,
        'titan.log',
      ),
    },
    ...indexedTasksOf({
      home,
      titan: titanId,
    }).sort()
      .map(task => ({
        id: task,
        path: join(
          taskFiles({
            home,
            titan: titanId,
            task,
          }),
          'task.log',
        ),
      })),
  ]
  const publishedScopes = scopes.filter(scope => lstatSync(
    scope.path,
    { throwIfNoEntry: false },
  )?.isFile())
  const positions = new NativePositions()
  const projections = new Map<string, NativeState>()
  const entries: {
    scope: string
    entry: LogEntry
  }[] = []

  for (const scope of publishedScopes) {
    let projection: NativeState = {}
    readLog({
      path: scope.path,
      readOnly: true,
      accept: ({ entry }: { entry: LogEntry }) => {
        if (entry.t !== STATE_KIND) {
          entries.push({
            scope: scope.id,
            entry,
          })
        }

        projection = reduceNative({
          state: projection,
          entry,
          id: scope.id,
        })
      },
    })
    projections.set(
      scope.id,
      projection,
    )
  }

  const turns = publishedScopes.flatMap(scope => readActivity({
    path: activityPath({ dir: dirname(scope.path) }),
    readOnly: true,
  }).entries.map(entry => ({
    scope: scope.id,
    entry,
  })))
  entries.push(...turns)
  entries.sort((
    a,
    b,
  ) => a.entry.at.localeCompare(b.entry.at)
    || a.entry.n - b.entry.n || a.entry.id.localeCompare(b.entry.id))

  for (const {
    scope,
    entry,
  } of entries) {
    positions.set(
      nativeId({
        scope,
        id: entry.id,
      }),
      positions.size + 1,
    )
  }

  const restored = ({ id }: { id: string }) => nativeReferences({
    value: projections.get(id),
    ids: positions,
    restore: true,
  }) as NativeState

  const state = assembleNative({
    positions,
    titan: restored({ id: titanId }),
    tasks: scopes.slice(1).filter(scope => projections.has(scope.id))
      .map(scope => [
        scope.id,
        restored({ id: scope.id }),
      ]),
  })
  const turnEntries = new Map<LogEntry, typeof turns[number]['entry']>(turns.map(({ entry }) => [
    entry,
    entry,
  ]))
  restoreTurns({
    state,
    entries: entries.flatMap(({ entry }) => {
      const turn = turnEntries.get(entry)

      return turn ? [turn] : []
    }),
    ids: positions,
  })

  return {
    dir,
    state,
  }
}
