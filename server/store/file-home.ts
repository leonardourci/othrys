import { finishLoading } from './loading.ts'
import { existsSync, linkSync, lstatSync, mkdtempSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { TitanError } from './errors.ts'
import { appendLog, readLogSteps, type LogEntry, type LogFact, type LogPosition } from './log.ts'
import { readSnapshot, type FileSnapshot } from './snapshot.ts'
import { privateDir, syncDirectory } from './storage.ts'
import { TITAN_ID } from '#titan/identity.ts'
import { COMPONENT, hasTaskFolder, ideasDir, indexTaskFolders, indexedTaskFolder, indexedTaskOwner, indexedTasksOf, isSubtaskFolder, placeTask, projectTasksDir, requireLayoutDirectories, SUBTASKS_FOLDER, taskFolderName } from './task-index.ts'

export { COMPONENT }
const EMPTY: LogPosition = {
  bytes: 0,
  n: 0,
}

interface TitanLocation {
  home: string
  titan: string
}

interface TaskLocation extends TitanLocation {
  task: string
}

type SnapshotCheck = ({ snapshot }: { snapshot: FileSnapshot }) => boolean
type MoveCheck = ({
  task,
  log,
  path,
  snapshot,
}: {
  task: string
  log: FileLog
  path: string
  snapshot?: FileSnapshot
}) => Generator<void, TitanError | undefined>

export type SnapshotReader = ({ dir }: { dir: string }) =>
  FileSnapshot | undefined | Generator<void, FileSnapshot | undefined>

interface RecoveryChecks {
  checkSnapshot?: SnapshotCheck
  checkMove?: MoveCheck
  snapshotFromStateFiles?: SnapshotReader
}

export interface FileLog {
  entries: LogEntry[]
  position: LogPosition
  fromStart: boolean
  issue?: TitanError
}

export interface TitanFiles {
  dir: string
  snapshot?: FileSnapshot
  titan: FileLog
  tasks: Record<string, FileLog>
  relocated: string[]
}

function component({
  id,
  rule = COMPONENT,
}: {
  id: string
  rule?: RegExp
}): string {
  if (!rule.test(id)) {
    throw new TitanError({
      message: `invalid file-store id: ${id}`,
      code: 'INVALID_ID',
    })
  }

  return id
}

export const titanFiles = ({
  home,
  titan,
}: TitanLocation) => join(
  resolve(home),
  'titans',
  component({
    id: titan,
    rule: TITAN_ID,
  }),
)

export const taskFiles = ({
  home,
  titan,
  task,
}: TaskLocation) => {
  const titanDir = titanFiles({
    home,
    titan,
  })
  const taskId = component({ id: task })

  return indexedTaskFolder({
    home,
    task: taskId,
  }) ?? join(
    titanDir,
    'ideas',
    taskId,
  )
}

function requireDirectory({
  dir,
  allowMissing = false,
}: {
  dir: string
  allowMissing?: boolean
}): void {
  const found = lstatSync(
    dir,
    { throwIfNoEntry: false },
  )

  if (!found && allowMissing) {
    return
  }

  if (!found?.isDirectory()) {
    throw new TitanError({
      message: `not a file-store directory: ${dir}`,
      code: 'LOG_CORRUPT',
    })
  }
}

function privateNativeDirectory({ dir }: { dir: string }): void {
  requireDirectory({
    dir,
    allowMissing: true,
  })

  privateDir({
    dir,
    durable: true,
  })
}

function publishFolder({
  parent,
  id,
  log,
  entries,
}: {
  parent: string
  id: string
  log: 'titan.log' | 'task.log'
  entries: readonly LogFact[]
}): LogPosition {
  const destination = join(
    parent,
    id,
  )

  if (lstatSync(
    destination,
    { throwIfNoEntry: false },
  )) {
    throw new TitanError({
      message: `file-store folder already exists: ${destination}`,
      code: 'CONFLICT',
    })
  }

  privateNativeDirectory({ dir: parent })
  const stage = mkdtempSync(join(
    parent,
    `.${id}-`,
  ))

  try {
    const position = appendLog({
      path: join(
        stage,
        log,
      ),
      after: EMPTY,
      entries,
    })
    renameSync(
      stage,
      destination,
    )
    syncDirectory({ dir: parent })

    return position
  } finally {
    if (existsSync(stage)) {
      rmSync(
        stage,
        {
          recursive: true,
          force: true,
        },
      )
    }
  }
}

export function createTitanFiles({
  home,
  titan,
  entries,
}: TitanLocation & {
  entries: readonly LogFact[]
}): LogPosition {
  if (entries[0]?.t !== 'config') {
    throw new TitanError({
      message: 'a Titan starts with its config fact',
      code: 'INVALID_EVENT',
    })
  }

  const dir = titanFiles({
    home,
    titan,
  })
  const memory = join(
    dir,
    'memory.md',
  )
  const memoryOnly = lstatSync(
    dir,
    { throwIfNoEntry: false },
  )?.isDirectory()
    && lstatSync(
      memory,
      { throwIfNoEntry: false },
    )?.isFile()
    && readdirSync(dir).length === 1

  if (memoryOnly) {
    const stage = mkdtempSync(join(
      dirname(dir),
      '.pending-titan-',
    ))

    try {
      const position = publishFolder({
        parent: stage,
        id: titan,
        log: 'titan.log',
        entries,
      })
      linkSync(
        join(
          stage,
          titan,
          'titan.log',
        ),
        join(
          dir,
          'titan.log',
        ),
      )
      syncDirectory({ dir })

      return position
    } finally {
      rmSync(
        stage,
        {
          recursive: true,
          force: true,
        },
      )
    }
  }

  return publishFolder({
    parent: dirname(dir),
    id: titan,
    log: 'titan.log',
    entries,
  })
}

export function createTaskFiles({
  home,
  titan,
  task,
  entries,
}: TaskLocation & {
  entries: readonly LogFact[]
}): LogPosition {
  if (entries[0]?.t !== 'created') {
    throw new TitanError({
      message: 'a task starts with its created fact',
      code: 'INVALID_EVENT',
    })
  }

  requireDirectory({
    dir: titanFiles({
      home,
      titan,
    }),
  })

  if (hasTaskFolder({
    home,
    task,
  })) {
    throw new TitanError({
      message: `task folder already exists for ${task}`,
      code: 'CONFLICT',
    })
  }

  const parent = newTaskParentDir({
    home,
    titan,
    fact: entries[0],
  })
  const name = taskFolderName({
    task: component({ id: task }),
    at: entries[0].at,
  })
  requireLayoutDirectories({
    home,
    dir: parent,
  })
  const position = publishFolder({
    parent,
    id: name,
    log: 'task.log',
    entries,
  })
  placeTask({
    home,
    task,
    dir: join(
      parent,
      name,
    ),
    titan,
  })

  return position
}

function newTaskParentDir({
  home,
  titan,
  fact,
}: TitanLocation & { fact: LogFact }): string {
  const created = createdFacts({ fact })
  const parentFolder = created.parent ? indexedTaskFolder({
    home,
    task: created.parent,
  }) : undefined

  if (parentFolder && !isSubtaskFolder({ dir: parentFolder })) {
    return join(
      parentFolder,
      SUBTASKS_FOLDER,
    )
  }

  if (created.project) {
    return projectTasksDir({
      home,
      project: created.project,
    })
  }

  return ideasDir({
    home,
    titan,
  })
}

function createdFacts({ fact }: { fact: LogFact }): {
  project?: string
  parent?: string
} {
  const event = fact.event as {
    data?: {
      project?: unknown
      parentId?: unknown
    }
  } | undefined
  const project = event?.data?.project ?? fact.project
  const parent = event?.data?.parentId

  return {
    project: typeof project === 'string' && project ? project : undefined,
    parent: typeof parent === 'string' && parent ? parent : undefined,
  }
}

function failedLog({ issue }: { issue: TitanError }): FileLog {
  return {
    entries: [],
    position: EMPTY,
    fromStart: true,
    issue,
  }
}

function* readFileLogSteps({
  path,
  after = EMPTY,
}: {
  path: string
  after?: LogPosition
}): Generator<void, FileLog> {
  const entries: LogEntry[] = []

  try {
    const position = yield* readLogSteps({
      path,
      after,
      accept: ({ entry }) => entries.push(entry),
    })

    return {
      entries,
      position,
      fromStart: after.bytes === 0,
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EACCES') {
      return failedLog({
        issue: new TitanError({
          code: 'LOG_UNREADABLE',
          message: `cannot open canonical log for recovery: ${path}`,
          cause: error,
        }),
      })
    }

    if (error instanceof TitanError && error.code === 'LOG_POSITION' && after.bytes) {
      return yield* readFileLogSteps({ path })
    }

    if (!(error instanceof TitanError) || error.code !== 'LOG_CORRUPT') {
      if ((error as NodeJS.ErrnoException).code === 'ELOOP') {
        return failedLog({
          issue: new TitanError({
            message: `canonical log must be a regular file: ${path}`,
            code: 'LOG_CORRUPT',
            cause: error,
          }),
        })
      }

      throw error
    }

    return failedLog({ issue: error })
  }
}

function requireDestination({
  home,
  to,
}: {
  home: string
  to: string
}): void {
  const targetTitan = titanFiles({
    home,
    titan: to,
  })
  requireDirectory({ dir: targetTitan })
  const targetLog = lstatSync(
    join(
      targetTitan,
      'titan.log',
    ),
    { throwIfNoEntry: false },
  )

  if (!targetLog?.isFile()) {
    throw new TitanError({
      message: `destination Titan has no regular native log: ${targetTitan}`,
      code: 'INVALID_MOVE',
    })
  }
}

export function moveTaskFiles({
  home,
  from,
  to,
  task,
  after,
  fact,
}: {
  home: string
  from: string
  to: string
  task: string
  after: LogPosition
  fact: LogFact
}): LogPosition {
  const dir = taskFiles({
    home,
    titan: from,
    task,
  })
  requireDirectory({ dir })

  if (indexedTaskOwner({
    home,
    task,
  }) !== from) {
    throw new TitanError({
      code: 'INVALID_MOVE',
      message: `Titan ${from} does not own task ${task}`,
    })
  }

  requireDestination({
    home,
    to,
  })

  if (from === to) {
    return after
  }

  const position = appendLog({
    path: join(
      dir,
      'task.log',
    ),
    after,
    entries: [fact],
  })
  placeTask({
    home,
    task,
    dir,
    titan: to,
  })

  return position
}

function* readTitanFilesSteps({
  home,
  titan,
  checkSnapshot,
  checkMove,
  snapshotFromStateFiles,
}: TitanLocation & RecoveryChecks): Generator<void, TitanFiles> {
  const dir = titanFiles({
    home,
    titan,
  })
  requireDirectory({ dir })
  syncDirectory({ dir: dirname(dir) })
  syncDirectory({ dir })
  let snapshot = readSnapshot({ dir })

  if (snapshot && checkSnapshot && !checkSnapshot({ snapshot })) {
    snapshot = undefined
  }

  const directories = indexedTasksOf({
    home,
    titan,
  }).sort()

  const tasks: [string, FileLog][] = []
  const relocated: string[] = []

  if (!snapshot) {
    const saved = snapshotFromStateFiles?.({ dir })
    const rebuilt = saved && 'next' in saved ? yield* saved : saved

    if (rebuilt && (!checkSnapshot || checkSnapshot({ snapshot: rebuilt }))) {
      snapshot = rebuilt
    }
  }

  for (const name of directories) {
    yield

    const path = join(
      taskFiles({
        home,
        titan,
        task: name,
      }),
      'task.log',
    )
    const previous = snapshot && Object.hasOwn(
      snapshot.tasks,
      name,
    )
      ? snapshot.tasks[name]?.task : undefined
    let task = yield* readFileLogSteps({
      path,
      after: previous,
    })

    if (!task.issue && task.fromStart && task.entries[0]?.t !== 'created') {
      task = failedLog({
        issue: new TitanError({
          message: `task log has no created fact: ${path}`,
          code: 'LOG_CORRUPT',
        }),
      })
    }

    const last = task.entries.at(-1)

    if (last?.t === 'moved' && last.from === titan && typeof last.to === 'string' && last.to !== titan) {
      try {
        const issue = checkMove && (yield* checkMove({
          task: name,
          log: task,
          path,
          snapshot,
        }))

        if (issue) {
          throw issue
        }

        requireDestination({
          home,
          to: last.to,
        })
        placeTask({
          home,
          task: name,
          dir: taskFiles({
            home,
            titan,
            task: name,
          }),
          titan: last.to,
        })
      } catch (error) {
        if (!(error instanceof TitanError)) {
          throw error
        }

        tasks.push([
          name,
          {
            ...task,
            entries: [],
            issue: error,
          },
        ])
        continue
      }

      relocated.push(
        titan,
        last.to,
      )
      continue
    }

    tasks.push([
      name,
      task,
    ])
  }

  const titanLogPath = join(
    dir,
    'titan.log',
  )
  let titanLog = yield* readFileLogSteps({
    path: titanLogPath,
    after: snapshot?.titan,
  })

  if (!titanLog.issue && titanLog.fromStart && titanLog.entries[0]?.t !== 'config') {
    titanLog = failedLog({
      issue: new TitanError({
        message: `Titan log has no config fact: ${titanLogPath}`,
        code: 'LOG_CORRUPT',
      }),
    })
  }

  return {
    dir,
    snapshot,
    titan: titanLog,
    tasks: Object.fromEntries(tasks),
    relocated,
  }
}

function* readKnownTitanSteps({
  home,
  titan,
  checkSnapshot,
  checkMove,
  snapshotFromStateFiles,
}: TitanLocation & RecoveryChecks): Generator<void, TitanFiles> {
  try {
    return yield* readTitanFilesSteps({
      home,
      titan,
      checkSnapshot,
      checkMove,
      snapshotFromStateFiles,
    })
  } catch (error) {
    if (!(error instanceof TitanError)) {
      throw error
    }

    return {
      dir: join(
        resolve(home),
        'titans',
        titan,
      ),
      titan: failedLog({ issue: error }),
      tasks: {},
      relocated: [],
    }
  }
}

export function* readHomeFilesSteps({
  home,
  checkSnapshot,
  checkMove,
  snapshotFromStateFiles,
}: {
  home: string
} & RecoveryChecks): Generator<void, Map<string, TitanFiles>> {
  if (existsSync(home)) {
    syncDirectory({ dir: dirname(resolve(home)) })
    syncDirectory({ dir: resolve(home) })
  }

  indexTaskFolders({
    home,
    sync: true,
  })

  const parent = join(
    resolve(home),
    'titans',
  )

  if (!lstatSync(
    parent,
    { throwIfNoEntry: false },
  )) {
    return new Map()
  }

  requireDirectory({ dir: parent })
  syncDirectory({ dir: parent })
  const entries = readdirSync(
    parent,
    { withFileTypes: true },
  )
  const ids = entries.filter(entry => entry.isDirectory() && TITAN_ID.test(entry.name)
    && existsSync(join(
      parent,
      entry.name,
      'titan.log',
    ))).map(entry => entry.name)
    .sort()
  const titans = new Map<string, TitanFiles>()

  for (const titan of ids) {
    yield
    titans.set(
      titan,
      yield* readKnownTitanSteps({
        home,
        titan,
        checkSnapshot,
        checkMove,
        snapshotFromStateFiles,
      }),
    )
  }

  const relocated = new Set([...titans.values()].flatMap(titan => titan.relocated))

  for (const titan of relocated) {
    titans.set(
      titan,
      yield* readKnownTitanSteps({
        home,
        titan,
        checkSnapshot,
        checkMove,
        snapshotFromStateFiles,
      }),
    )
  }

  return titans
}

export function readTitanFiles({ ...options }: TitanLocation & RecoveryChecks): TitanFiles {
  return finishLoading({ steps: readTitanFilesSteps(options) })
}

export function readHomeFiles({
  ...options
}: Parameters<typeof readHomeFilesSteps>[0]): Map<string, TitanFiles> {
  return finishLoading({ steps: readHomeFilesSteps(options) })
}
