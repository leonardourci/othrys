import { finishLoading } from './loading.ts'
import { startupFile } from '#diagnostics/startup.ts'
import { hash } from 'node:crypto'
import { join } from 'node:path'
import { TitanError } from './errors.ts'
import { readHomeFilesSteps, type FileLog, type SavedMemoryReader, type TitanFiles } from './file-home.ts'
import { CHAT_KIND, STATE_KIND, plainJson, prepareLog, type LogEntry, type LogFact, type LogPosition } from './log.ts'
import { taskFolderIn } from './task-index.ts'

export const STATE_CACHE_VERSION = 2
const FIELDS_OUTSIDE_INTENT = new Set([
  'n',
  'v',
  'at',
])

export interface AcceptedFact {
  id: string
  n: number
  at: string
  digest: string
}

export interface FileSegment<Value> {
  value?: Value
  position: LogPosition
  accepted: Map<string, AcceptedFact>
  worker: number
  workerIdentity?: string
  issue?: TitanError
}

export interface TitanMemory<Titan, Task> {
  titan: FileSegment<Titan>
  tasks: Map<string, FileSegment<Task>>
}

export type FileFold<Value> = ({
  state,
  entry,
  id,
}: {
  state?: Value
  entry: LogEntry
  id: string
}) => Value

export interface FileReducers<Titan, Task> {
  reduceTitan: FileFold<Titan>
  reduceTask: FileFold<Task>
}

function orderedJson({ value }: { value: unknown }): unknown {
  if (Array.isArray(value)) {
    return value.map(item => orderedJson({ value: item }))
  }

  if (!value || typeof value !== 'object') {
    return value
  }

  const fields = value as Record<string, unknown>

  return Object.fromEntries(Object.keys(fields).sort()
    .map(key => [
      key,
      orderedJson({ value: fields[key] }),
    ]))
}

function digest({ value }: { value: unknown }): string {
  const encoded = JSON.stringify(orderedJson({ value }))

  return hash(
    'sha256',
    encoded,
  )
}

function factDigest({ entry }: { entry: LogFact }): string {
  const intent = Object.fromEntries(
    Object.entries(entry).filter(([key]) => !FIELDS_OUTSIDE_INTENT.has(key)),
  )

  return digest({ value: intent })
}

export function emptyFileSegment<Value>(): FileSegment<Value> {
  return {
    position: {
      bytes: 0,
      n: 0,
    },
    accepted: new Map(),
    worker: 0,
  }
}

function workerOffset({
  entry,
  segment,
}: {
  entry: LogEntry
  segment: Pick<FileSegment<unknown>, 'worker' | 'workerIdentity'>
}): Pick<FileSegment<unknown>, 'worker' | 'workerIdentity'> {
  if (entry.by !== 'worker' || (entry.t !== 'worker' && entry.t !== 'link') || entry.off === undefined) {
    return segment
  }

  const identity = typeof entry.identity === 'string' ? entry.identity : segment.workerIdentity
  const replaced = identity !== undefined && identity !== segment.workerIdentity
  const truncated = identity !== undefined && identity === segment.workerIdentity && entry.code === 'invalid' && entry.off === segment.worker

  if (!Number.isSafeInteger(entry.off) || Number(entry.off) < 0
    || (!replaced && !truncated && Number(entry.off) <= segment.worker)) {
    throw new TitanError({
      code: 'INVALID_EVENT',
      message: 'worker offsets must advance within the same file',
    })
  }

  const next: Pick<FileSegment<unknown>, 'worker' | 'workerIdentity'> = { worker: Number(entry.off) }

  if (identity !== undefined) {
    next.workerIdentity = identity
  }

  return next
}

function plainRecord({ value }: { value: unknown }): Record<string, unknown> | undefined {
  const isPlain = value !== null && typeof value === 'object'
    && Object.getPrototypeOf(value) === Object.prototype
    && !Object.getOwnPropertySymbols(value).length

  return isPlain ? value as Record<string, unknown> : undefined
}

function plainJsonChange<Value>({
  provenPlain,
  after,
}: {
  provenPlain: unknown
  after: Value
}): Value {
  if (after !== undefined && Object.is(
    provenPlain,
    after,
  )) {
    return after
  }

  if (Array.isArray(provenPlain) && Array.isArray(after)) {
    return Array.from(
      after,
      (
        item,
        at,
      ) => plainJsonChange({
        provenPlain: provenPlain[at],
        after: item,
      }),
    ) as Value
  }

  const earlier = plainRecord({ value: provenPlain })
  const current = plainRecord({ value: after })

  if (earlier && current) {
    return Object.fromEntries(Object.entries(current).map(([
      key,
      value,
    ]) => [
      key,
      plainJsonChange({
        provenPlain: Object.hasOwn(
          earlier,
          key,
        ) ? earlier[key] : undefined,
        after: value,
      }),
    ])) as Value
  }

  return plainJson({ value: after })
}

export function applyFileFacts<Value>({
  segment,
  facts,
  reduce,
  path,
  id,
}: {
  segment: FileSegment<Value>
  facts: readonly LogFact[]
  reduce: FileFold<Value>
  path: string
  id: string
}): {
  segment: FileSegment<Value>
  appended: LogFact[]
  receipts: (AcceptedFact & { duplicate: boolean })[]
} {
  if (segment.issue) {
    throw segment.issue
  }

  const next = {
    ...segment,
    accepted: new Map(segment.accepted),
  }
  const appended: LogFact[] = []
  const receipts: (AcceptedFact & { duplicate: boolean })[] = []

  for (const fact of facts) {
    const prepared = prepareLog({
      path,
      after: next.position,
      entries: [fact],
    })

    if (fact.t === CHAT_KIND) {
      next.position = prepared.position
      appended.push(fact)
      receipts.push({
        id: fact.id,
        n: prepared.position.n,
        at: fact.at,
        digest: '',
        duplicate: false,
      })
      continue
    }

    const fingerprint = factDigest({ entry: fact })
    const known = next.accepted.get(fact.id)

    if (known) {
      if (known.digest !== fingerprint) {
        throw new TitanError({
          code: 'IDEMPOTENCY_CONFLICT',
          message: `native id ${fact.id} was used for different contents`,
        })
      }

      receipts.push({
        ...known,
        duplicate: true,
      })
      continue
    }

    const entry = prepared.entries[0]!
    const value = reduce({
      state: next.value,
      entry: structuredClone(entry),
      id,
    })
    next.value = plainJsonChange({
      provenPlain: next.value,
      after: value,
    })
    next.position = prepared.position

    if (fact.t === STATE_KIND) {
      appended.push(fact)
      receipts.push({
        id: fact.id,
        n: entry.n,
        at: entry.at,
        digest: '',
        duplicate: false,
      })
      continue
    }

    Object.assign(
      next,
      workerOffset({
        entry,
        segment: next,
      }),
    )

    const receipt = {
      id: entry.id,
      n: entry.n,
      at: entry.at,
      digest: fingerprint,
    }
    next.accepted.set(
      entry.id,
      receipt,
    )
    appended.push(fact)
    receipts.push({
      ...receipt,
      duplicate: false,
    })
  }

  return {
    segment: next,
    appended,
    receipts,
  }
}

function* replayFileSteps<Value>({
  log,
  cached,
  reduce,
  id,
  path,
}: {
  log: FileLog
  cached?: FileSegment<Value>
  reduce: FileFold<Value>
  id: string
  path: string
}): Generator<void, FileSegment<Value>> {
  if (log.issue) {
    return {
      ...emptyFileSegment<Value>(),
      issue: log.issue,
    }
  }

  const finished = startupFile({
    name: 'log.replay',
    path,
  })
  let replayed = 0
  const start = cached && !log.fromStart ? cached : emptyFileSegment<Value>()
  const accepted = new Map(start.accepted)
  let { value } = start
  let cursor: Pick<FileSegment<unknown>, 'worker' | 'workerIdentity'> = { worker: start.worker }

  if (start.workerIdentity !== undefined) {
    cursor.workerIdentity = start.workerIdentity
  }

  try {
    for (const entry of log.entries) {
      if (accepted.has(entry.id)) {
        throw new Error(`duplicate native id ${entry.id}`)
      }

      value = plainJsonChange({
        provenPlain: value,
        after: reduce({
          state: value,
          entry: structuredClone(entry),
          id,
        }),
      })

      // KEEP: a state line is no record of its own: numbering it would shift the numbers other records get at a restart.
      if (entry.t === STATE_KIND) {
        replayed += 1
        yield
        continue
      }

      accepted.set(
        entry.id,
        {
          id: entry.id,
          n: entry.n,
          at: entry.at,
          digest: factDigest({ entry }),
        },
      )

      cursor = workerOffset({
        entry,
        segment: cursor,
      })
      replayed += 1
      yield
    }

    return {
      value,
      position: log.position,
      accepted,
      ...cursor,
    }
  } catch (cause) {
    return {
      ...emptyFileSegment<Value>(),
      issue: new TitanError({
        code: 'LOG_CORRUPT',
        message: `cannot replay ${path}`,
        cause,
      }),
    }
  } finally {
    finished({
      bytes: log.position.bytes,
      count: replayed,
    })
  }
}

function* loadTitanMemorySteps<Titan, Task>({
  titan,
  files,
  reducers,
}: {
  titan: string
  files: TitanFiles
  reducers: FileReducers<Titan, Task>
}): Generator<void, TitanMemory<Titan, Task>> {
  const saved = files.saved as TitanMemory<Titan, Task> | undefined
  const loaded = yield* replayFileSteps({
    log: files.titan,
    cached: saved?.titan,
    reduce: reducers.reduceTitan,
    id: titan,
    path: join(
      files.dir,
      'titan.log',
    ),
  })
  yield
  const tasks = new Map<string, FileSegment<Task>>()

  for (const [
    id,
    log,
  ] of Object.entries(files.tasks)) {
    tasks.set(
      id,
      yield* replayFileSteps({
        log,
        cached: saved?.tasks.get(id),
        reduce: reducers.reduceTask,
        id,
        path: join(
          taskFolderIn({
            titanDir: files.dir,
            task: id,
          }),
          'task.log',
        ),
      }),
    )
    yield
  }

  return {
    titan: loaded,
    tasks,
  }
}

export function* loadFileMemorySteps<Titan, Task>({
  home,
  reducers,
  readSavedMemory,
}: {
  home: string
  reducers: FileReducers<Titan, Task>
  readSavedMemory?: SavedMemoryReader
}): Generator<void, Map<string, TitanMemory<Titan, Task>>> {
  const files = yield* readHomeFilesSteps({
    home,
    readSavedMemory,
    *checkMove({
      task,
      log,
      path,
      saved,
    }) {
      const moved = yield* replayFileSteps({
        log,
        cached: saved?.tasks.get(task) as FileSegment<Task> | undefined,
        reduce: reducers.reduceTask,
        id: task,
        path,
      })

      return moved.issue
    },
  })

  const memory = new Map<string, TitanMemory<Titan, Task>>()

  for (const [
    titan,
    located,
  ] of files) {
    memory.set(
      titan,
      yield* loadTitanMemorySteps({
        titan,
        files: located,
        reducers,
      }),
    )
  }

  return memory
}

export function loadFileMemory<Titan, Task>({
  ...options
}: Parameters<typeof loadFileMemorySteps<Titan, Task>>[0]): Map<string, TitanMemory<Titan, Task>> {
  return finishLoading({ steps: loadFileMemorySteps(options) })
}
