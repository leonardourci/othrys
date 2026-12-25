import type { SnapshotReader } from './file-home.ts'
import { finishLoading } from './loading.ts'
import { startupFile, startupPhase } from '#diagnostics/startup.ts'
import { hash } from 'node:crypto'
import { join } from 'node:path'
import { TitanError } from './errors.ts'
import { readHomeFilesSteps, type FileLog, type TitanFiles } from './file-home.ts'
import { CHAT_KIND, STATE_KIND, plainJson, prepareLog, type LogEntry, type LogFact, type LogPosition } from './log.ts'
import type { FileSnapshot } from './snapshot.ts'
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

interface CachedSegment<Value> {
  value: Value
  accepted: AcceptedFact[]
  workerIdentity?: string
}

interface CachedMemory<Titan, Task> {
  v: typeof STATE_CACHE_VERSION
  content: {
    titan: CachedSegment<Titan> & { worker: number }
    tasks: Record<string, CachedSegment<Task>>
  }
  digest: string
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

// `before` was checked when it was made, so only what is not the same object as in it needs the check.
function plainJsonChange<Value>({
  before,
  after,
}: {
  before: unknown
  after: Value
}): Value {
  if (after !== undefined && Object.is(
    before,
    after,
  )) {
    return after
  }

  if (Array.isArray(before) && Array.isArray(after)) {
    return Array.from(
      after,
      (
        item,
        at,
      ) => plainJsonChange({
        before: before[at],
        after: item,
      }),
    ) as Value
  }

  const earlier = plainRecord({ value: before })
  const current = plainRecord({ value: after })

  if (earlier && current) {
    return Object.fromEntries(Object.entries(current).map(([
      key,
      value,
    ]) => [
      key,
      plainJsonChange({
        before: Object.hasOwn(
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
      before: next.value,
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

const segmentCaches = new WeakMap<object, {
  content: unknown
  digest: string
}>()

function segmentDigest({ content }: { content: unknown }): string {
  return hash(
    'sha256',
    JSON.stringify(content),
  )
}

function cacheDigest({
  snapshot,
  segments,
}: {
  snapshot: Pick<FileSnapshot, 'titan' | 'tasks'>
  segments: {
    titan: string
    tasks: Record<string, string>
  }
}): string {
  return hash(
    'sha256',
    JSON.stringify({
      titan: snapshot.titan,
      tasks: snapshot.tasks,
      segments,
    }),
  )
}

function currentCacheDigest({
  snapshot,
  content,
}: {
  snapshot: Pick<FileSnapshot, 'titan' | 'tasks'>
  content: CachedMemory<unknown, unknown>['content']
}): string {
  return cacheDigest({
    snapshot,
    segments: {
      titan: segmentDigest({ content: content.titan }),
      tasks: Object.fromEntries(Object.entries(content.tasks).map(([
        id,
        segment,
      ]) => [
        id,
        segmentDigest({ content: segment }),
      ])),
    },
  })
}

function earlierCacheDigest({
  snapshot,
  content,
}: {
  snapshot: Pick<FileSnapshot, 'titan' | 'tasks'>
  content: unknown
}): string {
  return digest({
    value: {
      titan: snapshot.titan,
      tasks: snapshot.tasks,
      content,
    },
  })
}

function savedDigestMatches({
  snapshot,
  content,
  saved,
}: {
  snapshot: Pick<FileSnapshot, 'titan' | 'tasks'>
  content: CachedMemory<unknown, unknown>['content']
  saved: string | undefined
}): boolean {
  if (saved === currentCacheDigest({
    snapshot,
    content,
  })) {
    return true
  }

  return saved === earlierCacheDigest({
    snapshot,
    content,
  })
}

function cachedSegment({ value }: { value: unknown }): boolean {
  const segment = value as Partial<CachedSegment<unknown>> | null

  return Boolean(segment && Object.hasOwn(
    segment,
    'value',
  ) && (segment.workerIdentity === undefined || typeof segment.workerIdentity === 'string')
    && Array.isArray(segment.accepted)
    && segment.accepted.every(receipt => receipt && typeof receipt.id === 'string'
      && Number.isSafeInteger(receipt.n) && receipt.n > 0 && typeof receipt.at === 'string'
      && typeof receipt.digest === 'string'))
}

export function cachedMemory<Titan, Task>({
  snapshot,
}: {
  snapshot: FileSnapshot
}): CachedMemory<Titan, Task> | undefined {
  const cache = snapshot.state as Partial<CachedMemory<Titan, Task>> | null

  if (!cache || cache.v !== STATE_CACHE_VERSION || !cache.content
    || !cachedSegment({ value: cache.content.titan })
    || !Number.isSafeInteger(cache.content.titan.worker) || cache.content.titan.worker < 0
    || !cache.content.tasks || typeof cache.content.tasks !== 'object' || Array.isArray(cache.content.tasks)
    || !Object.values(cache.content.tasks).every(value => cachedSegment({ value }))
    || !savedDigestMatches({
      snapshot,
      content: cache.content,
      saved: cache.digest,
    })) {
    return undefined
  }

  return cache as CachedMemory<Titan, Task>
}

function* replayFileSteps<Value>({
  log,
  cached,
  worker = 0,
  reduce,
  id,
  path,
}: {
  log: FileLog
  cached?: CachedSegment<Value>
  worker?: number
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
  const accepted = cached && !log.fromStart ? new Map(cached.accepted.map(receipt => [
    receipt.id,
    receipt,
  ])) : new Map()
  let value = cached && !log.fromStart ? cached.value : undefined
  let cursor: Pick<FileSegment<unknown>, 'worker' | 'workerIdentity'> = { worker: cached && !log.fromStart ? worker : 0 }

  if (cached?.workerIdentity !== undefined && !log.fromStart) {
    cursor.workerIdentity = cached.workerIdentity
  }

  try {
    for (const entry of log.entries) {
      if (accepted.has(entry.id)) {
        throw new Error(`duplicate native id ${entry.id}`)
      }

      value = plainJsonChange({
        before: value,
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
  cache,
}: {
  titan: string
  files: TitanFiles
  reducers: FileReducers<Titan, Task>
  cache?: CachedMemory<Titan, Task>
}): Generator<void, TitanMemory<Titan, Task>> {
  const loaded = yield* replayFileSteps({
    log: files.titan,
    cached: cache?.content.titan,
    worker: cache?.content.titan.worker,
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
        cached: cache?.content.tasks[id],
        worker: files.snapshot?.tasks[id]?.worker,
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
  snapshotFromStateFiles,
}: {
  home: string
  reducers: FileReducers<Titan, Task>
  snapshotFromStateFiles?: SnapshotReader
}): Generator<void, Map<string, TitanMemory<Titan, Task>>> {
  const caches = new WeakMap<FileSnapshot, CachedMemory<Titan, Task>>()
  const files = yield* readHomeFilesSteps({
    home,
    snapshotFromStateFiles,
    checkSnapshot: ({ snapshot }) => {
      const validated = startupPhase({ name: 'snapshot.validate' })
      const cache = cachedMemory<Titan, Task>({ snapshot })
      validated()

      if (!cache) {
        return false
      }

      caches.set(
        snapshot,
        cache,
      )

      return true
    },
    *checkMove({
      task,
      log,
      path,
      snapshot,
    }) {
      const moved = yield* replayFileSteps({
        log,
        cached: snapshot ? caches.get(snapshot)?.content.tasks[task] : undefined,
        worker: snapshot?.tasks[task]?.worker,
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
        cache: located.snapshot ? caches.get(located.snapshot) : undefined,
      }),
    )
  }

  return memory
}

function segmentCache<Value>({
  segment,
  titan = false,
}: {
  segment: FileSegment<Value>
  titan?: boolean
}): {
  content: unknown
  digest: string
} {
  const known = segmentCaches.get(segment)

  if (known) {
    return known
  }

  const cached = {
    value: segment.value,
    accepted: [...segment.accepted.values()],
    ...(segment.workerIdentity === undefined ? {} : { workerIdentity: segment.workerIdentity }),
  }
  const content = titan ? {
    ...cached,
    worker: segment.worker,
  } : cached
  const made = {
    content,
    digest: segmentDigest({ content }),
  }
  segmentCaches.set(
    segment,
    made,
  )

  return made
}

export function fileMemorySnapshot<Titan, Task>({
  memory,
  at,
}: {
  memory: TitanMemory<Titan, Task>
  at: string
}): FileSnapshot {
  const tasks = [...memory.tasks].filter(([
    , segment,
  ]) => !segment.issue).map(([
    id,
    segment,
  ]) => [
    id,
    segment,
    segmentCache({ segment }),
  ] as const)
  const titan = segmentCache({
    segment: memory.titan,
    titan: true,
  })
  const content = {
    titan: titan.content,
    tasks: Object.fromEntries(tasks.map(([
      id,
      , cached,
    ]) => [
      id,
      cached.content,
    ])),
  }
  const positions = {
    titan: memory.titan.position,
    tasks: Object.fromEntries(tasks.map(([
      id,
      segment,
    ]) => [
      id,
      {
        task: segment.position,
        worker: segment.worker,
      },
    ])),
  }

  return {
    v: 1,
    at,
    ...positions,
    state: {
      v: STATE_CACHE_VERSION,
      content,
      digest: cacheDigest({
        snapshot: positions,
        segments: {
          titan: titan.digest,
          tasks: Object.fromEntries(tasks.map(([
            id,
            , cached,
          ]) => [
            id,
            cached.digest,
          ])),
        },
      }),
    },
  }
}

export function loadFileMemory<Titan, Task>({
  ...options
}: Parameters<typeof loadFileMemorySteps<Titan, Task>>[0]): Map<string, TitanMemory<Titan, Task>> {
  return finishLoading({ steps: loadFileMemorySteps(options) })
}
