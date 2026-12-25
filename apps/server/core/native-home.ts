import { withPauseFiles, clearPauseFiles, pauseFilesRevision } from '#pauses/files.ts'
import { withWakeAttention } from '#titan/wake-items.ts'
import { withAccountWaits } from '#workers/account-waits.ts'
import { finishLoading, finishLoadingAsync, LOADING_YIELD_MS } from '#store/loading.ts'
import { startupPhase } from '#diagnostics/startup.ts'
import { randomUUID } from 'node:crypto'
import { recordEventId } from './command-meta.ts'
import { existsSync, linkSync, lstatSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { openFileStore, openFileStoreAsync } from '#store/file-store.ts'
import { titanFiles, taskFiles } from '#store/file-home.ts'
import { relocateTaskFolder } from '#store/task-index.ts'
import { canonical, othrysHome, taskRuntimeDir } from '#store/paths.ts'
import { privateDir, writeDurably } from '#store/storage.ts'
import { TitanError } from '#store/errors.ts'
import type { TitanEvent, TitanState } from './model.ts'
import type { Card } from '#tasks/model.ts'
import { TASK_STATE_WRITES_PER_PASS, writeTaskStates, writeTaskStateSteps } from '#tasks/state-file.ts'
import { assembleNative, reduceNative, nativeReferences, nativeId, nativeEventId, type NativeState } from './native-state.ts'
import { snapshotFromStateFiles, snapshotFromStateFilesSteps } from './card-files.ts'
import { saveExistingEventNumbersOnce } from './numbers-file.ts'
import { NativePositions, nextNativePosition } from './native-positions.ts'
import { background } from './background.ts'
import { log } from './diagnostics.ts'
import { withSettings } from '#settings/overlay.ts'
import { readSettingsFile, type SettingsDocument } from '#settings/file.ts'
import { activityPath, readActivity, readActivitySteps, restoreTurns, type ActivityEntry, type ActivityLog } from './activity-log.ts'
import type { Output } from './cli-support.ts'

const SNAPSHOT_MS = 5 * 60_000
const TASK_STATES_DELAY_MS = 1000
const TASK_FILES_RECHECK_MS = 60_000

export interface NativeHeld {
  dir: string
  state: TitanState
  committed: number
  changes: TitanEvent[]
  pending: TitanEvent[]
  stale?: boolean
  appliedSettings?: SettingsDocument
  refreshed?: {
    state: TitanState
    pauses: number
  }
  changed(): void
}

interface TaskStatePass {
  titan: string
  changed?: Iterable<string>
  onlyChanged?: boolean
}

function refreshRecordSettings({
  record,
  titan,
}: {
  record: NativeHeld
  titan: string
}): NativeHeld {
  const read = readSettingsFile()

  if (record.appliedSettings !== read.document) {
    record.state = withSettings({
      state: record.state,
      titanId: titan,
      read,
    })
    record.appliedSettings = read.document
  }

  const state = withAccountWaits({ state: record.state })
  const pauses = pauseFilesRevision()

  if (record.refreshed?.state === state && record.refreshed.pauses === pauses) {
    return record
  }

  record.state = withWakeAttention({
    state: withPauseFiles({
      state,
      titanId: titan,
    }),
  })
  record.refreshed = {
    state: record.state,
    pauses,
  }

  return record
}

type NativeFiles = ReturnType<typeof openFileStore<NativeState, NativeState>>
type NativeView = NonNullable<ReturnType<NativeFiles['read']>>

const homes = new Map<string, NativeHome>()
const keptClosed = new Set<string>()

function errorCard({
  id,
  issue,
}: {
  id: string
  issue: TitanError
}): Card {
  return {
    id,
    key: id,
    title: `Unreadable task ${id}`,
    workspace: '',
    tags: [],
    attention: [
      {
        kind: 'storage',
        key: 'native-log',
        blocking: true,
        text: `${issue.code}: ${issue.message}`,
      },
    ],
    links: [],
    sourceRefs: [],
    revision: 0,
    createdSeq: 0,
    updatedSeq: 0,
    updatedAt: '',
    workerLog: {
      latest: {
        identity: 'native-log',
        off: 0,
        gen: 0,
        tail: '',
        at: '',
        code: 'invalid',
        text: `${issue.code}: ${issue.message}`,
      },
    },
  }
}

function* loadedStateSteps({
  view,
  positions,
  turns,
}: {
  view: NativeView
  positions: NativePositions
  turns: ActivityEntry[]
}): Generator<void, TitanState> {
  if (view.issue) {
    throw view.issue
  }

  const tasks: [string, NativeState][] = []

  for (const [
    id,
    value,
  ] of view.tasks) {
    if (value.state) {
      tasks.push([
        id,
        nativeReferences({
          value: value.state,
          ids: positions,
          restore: true,
        }) as NativeState,
      ])
    }

    yield
  }

  const state = assembleNative({
    positions,
    titan: nativeReferences({
      value: view.state,
      ids: positions,
      restore: true,
    }) as NativeState,
    tasks,
  })

  for (const [
    id,
    value,
  ] of view.tasks) {
    if (value.issue) {
      state.cards[id] = errorCard({
        id,
        issue: value.issue,
      })
      state.keys[id] = id
    }
  }

  restoreTurns({
    state,
    entries: turns,
    ids: positions,
  })

  return state
}

function linkFile({
  source,
  destination,
}: {
  source: string
  destination: string
}): void {
  const target = lstatSync(
    destination,
    {
      throwIfNoEntry: false,
      bigint: true,
    },
  )
  const original = lstatSync(
    source,
    { bigint: true },
  )

  if (!original.isFile()) {
    throw new TitanError({
      code: 'LOG_CORRUPT',
      message: `native task file is not a regular file: ${source}`,
    })
  }

  if (target?.isFile() && target.dev === original.dev && target.ino === original.ino) {
    return
  }

  if (target) {
    unlinkSync(destination)
  }

  linkSync(
    source,
    destination,
  )
}

export function bindNativeTask({
  home,
  titan,
  card,
}: {
  home: string
  titan: string
  card: Card
}): void {
  const task = taskFiles({
    home,
    titan,
    task: card.id,
  })
  const runtime = card.workerLogDir ?? taskRuntimeDir({ task: card.id })
  privateDir({ dir: runtime })
  const report = join(
    runtime,
    'worker.log',
  )
  const taskReport = join(
    task,
    'worker.log',
  )

  if (!existsSync(report)) {
    if (existsSync(taskReport)) {
      linkFile({
        source: taskReport,
        destination: report,
      })
    } else {
      writeFileSync(
        report,
        '',
        {
          flag: 'wx',
          mode: 0o600,
        },
      )
    }
  }

  linkFile({
    source: report,
    destination: taskReport,
  })
  linkFile({
    source: join(
      task,
      'task.log',
    ),
    destination: join(
      runtime,
      'task.log',
    ),
  })
  const brief = join(
    task,
    'brief.md',
  )
  const text = card.brief ?? ''

  if (!existsSync(brief) || readFileSync(
    brief,
    'utf8',
  ) !== text) {
    writeDurably({
      path: brief,
      data: text,
      flag: 'w',
    })
  }

  linkFile({
    source: brief,
    destination: join(
      runtime,
      'brief.md',
    ),
  })
}

export class NativeHome {
  readonly epoch = randomUUID()
  readonly openedAt = new Date().toISOString()
  readonly path: string
  readonly files: NativeFiles
  readonly records = new Map<string, NativeHeld>()
  readonly held = new Set<string>()
  private readonly activity = new Map<string, ActivityLog>()
  readonly writtenTaskStates = new Map<string, string>()
  private readonly pendingTaskStates = new Map<string, Set<string>>()
  private readonly taskStatePasses = new Set<string>()
  readonly writtenCardFiles = new Map<string, string>()
  private readonly timelines = new Map<string, NativePositions>()
  private readonly clocks = new Map<string, number>()
  readonly receipts = new Map<string, Map<string, {
    digest: string
    value: Output
  }>>()

  private tail: Promise<unknown> = Promise.resolve()
  private closing?: Promise<void>
  private snapshotTimer?: ReturnType<typeof setInterval>
  private taskFilesRecheckTimer?: ReturnType<typeof setInterval>
  private readonly taskFilesRecheckMs: number
  private readonly taskStateTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private dirty = false

  constructor({
    path,
    files,
    initialize = true,
    taskFilesRecheckMs = TASK_FILES_RECHECK_MS,
  }: {
    path: string
    files?: NativeFiles
    initialize?: boolean
    taskFilesRecheckMs?: number
  }) {
    this.path = path
    this.taskFilesRecheckMs = taskFilesRecheckMs
    this.files = files ?? openFileStore({
      home: path,
      reduceTitan: reduceNative,
      reduceTask: reduceNative,
      snapshotFromStateFiles,
    })

    if (initialize) {
      finishLoading({ steps: this.initializeSteps() })
    }
  }

  *initializeSteps(): Generator<void> {
    const path = this.path
    const indexed = startupPhase({ name: 'home.references' })
    const timelines = new Map<string, {
      scope: string
      id: string
      at: string
      n: number
    }[]>()

    const add = ({
      titan,
      scope,
      entries,
    }: {
      titan: string
      scope: string
      entries: {
        id: string
        at: string
        n: number
      }[]
    }) => {
      timelines.set(
        titan,
        [
          ...timelines.get(titan) ?? [],
          ...entries.map(entry => ({
            ...entry,
            scope,
          })),
        ],
      )
    }

    for (const titan of this.files.titans()) {
      const view = this.files.read({ titan })!
      add({
        titan,
        scope: titan,
        entries: [...view.accepted.values()],
      })

      const activityDirs = [
        titanFiles({
          home: path,
          titan,
        }),
        ...[...view.tasks].filter(([
          , task,
        ]) => !task.issue).map(([task]) => taskFiles({
          home: path,
          titan,
          task,
        })),
      ]

      for (const dir of activityDirs) {
        const activityFile = activityPath({ dir })
        const activity = yield* readActivitySteps({
          path: activityFile,
          readOnly: false,
          cached: this.activity.get(activityFile),
        })
        this.activity.set(
          activityFile,
          activity,
        )
        yield
      }

      for (const turns of this.turnLogs({ titan })) {
        yield
        add({
          titan,
          scope: turns.scope,
          entries: turns.activity.entries,
        })

        const previousTitans = new Set(turns.activity.entries.map(entry => entry.event.titanId))
        previousTitans.delete(titan)

        for (const previous of previousTitans) {
          if (previous) {
            add({
              titan: previous,
              scope: turns.scope,
              entries: turns.activity.entries.filter(entry => entry.event.titanId === previous),
            })
          }
        }
      }

      for (const [
        task,
        stored,
      ] of view.tasks) {
        yield
        const accepted = [...stored.accepted.values()].sort((
          a,
          b,
        ) => a.n - b.n)
        add({
          titan,
          scope: task,
          entries: accepted,
        })
        const moves = stored.state?.moves ?? []
        let owner = moves[0]?.from ?? titan

        for (const entry of accepted) {
          if (owner !== titan) {
            add({
              titan: owner,
              scope: task,
              entries: [entry],
            })
          }

          const move = moves.find(move => move.n === entry.n)

          if (move) {
            owner = move.to
          }
        }
      }
    }

    for (const [
      titan,
      entries,
    ] of timelines) {
      entries.sort((
        a,
        b,
      ) => a.at.localeCompare(b.at) || a.n - b.n || a.id.localeCompare(b.id))

      for (const entry of entries) {
        yield
        this.position({
          titan,
          scope: entry.scope,
          id: entry.id,
        })
      }
    }

    for (const titan of this.files.titans()) {
      this.saveNumbers({ titan })
      rmSync(
        join(
          titanFiles({
            home: path,
            titan,
          }),
          'harvest.json',
        ),
        { force: true },
      )
    }

    indexed()
    this.snapshotTimer = setInterval(
      () => {
        if (this.dirty) {
          void this.run({
            fn: async () => {
              await this.files.snapshot()
              this.dirty = false
            },
          }).catch(error => log({
            level: 'error',
            operation: 'native.snapshot',
            error,
          }))
        }
      },
      SNAPSHOT_MS,
    ).unref()
    this.taskFilesRecheckTimer = setInterval(
      () => this.recheckTaskFilesForHandEdits(),
      this.taskFilesRecheckMs,
    ).unref()
  }

  private recheckTaskFilesForHandEdits(): void {
    for (const titan of this.records.keys()) {
      this.scheduleTaskStates({ titan })
    }
  }

  private saveNumbers({ titan }: { titan: string }): void {
    saveExistingEventNumbersOnce({
      dir: titanFiles({
        home: this.path,
        titan,
      }),
      positions: this.references({ titan }),
    })
  }

  references({ titan }: { titan: string }): NativePositions {
    const known = this.timelines.get(titan)

    if (known) {
      return known
    }

    const positions = new NativePositions()
    this.timelines.set(
      titan,
      positions,
    )

    return positions
  }

  position({
    titan,
    id,
    scope,
    seq,
  }: {
    titan: string
    id: string
    scope: string
    seq?: number
  }): number {
    const positions = this.references({ titan })
    const key = nativeId({
      scope,
      id,
    })
    const known = positions.get(key)
    const clock = this.clocks.get(titan) ?? 0
    const position = seq ?? known ?? nextNativePosition({
      after: clock,
      id,
    })
    this.clocks.set(
      titan,
      Math.max(
        clock,
        position,
      ),
    )
    positions.set(
      key,
      position,
    )

    return position
  }

  cardForMove({
    from,
    to,
    card,
    state,
  }: {
    from: string
    to: string
    card: Card
    state: TitanState
  }): Card {
    const source = this.references({ titan: from })
    const destination = this.references({ titan: to })
    let through = Math.max(
      this.clocks.get(to) ?? 0,
      state.seq,
    )
    state.eventIds = { ...state.eventIds }

    for (const [key] of source) {
      if (!destination.has(key)) {
        through = nextNativePosition({
          after: through,
          id: nativeEventId({ key }),
        })
        destination.set(
          key,
          through,
        )
      }

      if (key.startsWith(`${card.id}\0`)) {
        recordEventId({
          state,
          id: key.slice(card.id.length + 1),
          seq: destination.get(key)!,
        })
      }
    }

    this.clocks.set(
      to,
      through,
    )
    state.seq = through
    const saved = nativeReferences({
      kind: 'card',
      value: card,
      ids: source,
    })

    return nativeReferences({
      kind: 'card',
      value: saved,
      ids: destination,
      restore: true,
    }) as Card
  }

  run<Value>({ fn }: { fn(): Promise<Value> | Value }): Promise<Value> {
    const pending = this.tail.then(fn)
    this.tail = pending.then(
      () => undefined,
      () => undefined,
    )

    return pending
  }

  activityLog({ dir }: { dir: string }): ActivityLog {
    const path = activityPath({ dir })
    const activity = readActivity({
      path,
      readOnly: false,
      cached: this.activity.get(path),
    })
    this.activity.set(
      path,
      activity,
    )

    return activity
  }

  private activityLogForRead({ dir }: { dir: string }): ActivityLog {
    return this.activity.get(activityPath({ dir })) ?? this.activityLog({ dir })
  }

  relocateTask({
    task,
    project,
  }: {
    task: string
    project?: string
  }): ReturnType<typeof relocateTaskFolder> {
    const moved = relocateTaskFolder({
      home: this.path,
      task,
      project,
    })

    if (moved) {
      this.activity.delete(activityPath({ dir: moved.from }))
    }

    return moved
  }

  forgetMovedTaskTurnLogs({
    from,
    to,
    task,
  }: {
    from: string
    to: string
    task: string
  }): void {
    for (const titan of [
      from,
      to,
    ]) {
      const dir = taskFiles({
        home: this.path,
        titan,
        task,
      })
      this.activity.delete(activityPath({ dir }))
    }
  }

  turnLogs({ titan }: { titan: string }): {
    scope: string
    activity: ActivityLog
  }[] {
    const view = this.files.segments({ titan })

    return [
      {
        scope: titan,
        activity: this.activityLogForRead({
          dir: titanFiles({
            home: this.path,
            titan,
          }),
        }),
      },
      ...[...view?.tasks ?? []].filter(([
        , task,
      ]) => !task.issue).map(([task]) => ({
        scope: task,
        activity: this.activityLogForRead({
          dir: taskFiles({
            home: this.path,
            titan,
            task,
          }),
        }),
      })),
    ]
  }

  private turnsInSequence({ titan }: { titan: string }): ActivityEntry[] {
    const positions = this.references({ titan })
    const entries = this.turnLogs({ titan }).flatMap(({
      scope,
      activity,
    }) => activity.entries.map(entry => ({
      entry,
      seq: positions.get(nativeId({
        scope,
        id: entry.id,
      })) ?? 0,
    })))

    return entries.sort((
      a,
      b,
    ) => a.seq - b.seq).map(({ entry }) => entry)
  }

  read({ titan }: { titan: string }): NativeHeld {
    return finishLoading({ steps: this.readSteps({ titan }) })
  }

  *readSteps({ titan }: { titan: string }): Generator<void, NativeHeld> {
    const current = this.records.get(titan)

    if (current && !current.stale) {
      return refreshRecordSettings({
        record: current,
        titan,
      })
    }

    const assembled = startupPhase({
      name: 'state.assemble',
      titanId: titan,
    })
    const view = this.files.read({ titan })
    const state = view ? yield* loadedStateSteps({
      view,
      positions: this.references({ titan }),
      turns: this.turnsInSequence({ titan }),
    }) : assembleNative({ tasks: [] })
    const receipts = this.receipts.get(titan) ?? new Map<string, {
      digest: string
      value: Output
    }>()

    const scopes = [
      view?.state,
      ...[...view?.tasks.values() ?? []].map(task => task.state),
    ]

    for (const scope of scopes) {
      yield
      const restored = nativeReferences({
        value: scope,
        ids: this.references({ titan }),
        restore: true,
      }) as NativeState | undefined

      for (const [
        id,
        receipt,
      ] of Object.entries(restored?.receipts ?? {})) {
        receipts.set(
          id,
          receipt,
        )
      }
    }

    this.receipts.set(
      titan,
      receipts,
    )
    assembled()
    const record: NativeHeld = {
      dir: titanFiles({
        home: this.path,
        titan,
      }),
      state,
      committed: state.seq,
      pending: [],
      changes: [],
      changed: current?.changed ?? (() => {}),
    }

    if (current) {
      Object.assign(
        current,
        record,
        { stale: false },
      )
      delete current.appliedSettings

      return refreshRecordSettings({
        record: current,
        titan,
      })
    }

    this.records.set(
      titan,
      record,
    )

    return refreshRecordSettings({
      record,
      titan,
    })
  }

  async ensure({ titan }: { titan: string }): Promise<void> {
    if (this.files.titans().includes(titan)) {
      return
    }

    const folder = titanFiles({
      home: this.path,
      titan,
    })

    if (existsSync(folder) && readdirSync(folder).some(name => name !== 'memory.md')) {
      throw new TitanError({
        code: 'FRESH_HOME_REQUIRED',
        message: 'this release needs an empty OTHRYS_HOME; existing Titan data is left untouched',
      })
    }

    await this.files.createTitan({
      titan,
      facts: [
        {
          at: new Date().toISOString(),
          by: 'daemon',
          t: 'config',
          id: `native-create:${titan}`,
          titan,
          change: [
            {
              path: ['fields'],
              value: { v: 1 },
            },
          ],
        },
      ],
    })
  }

  remember({
    titan,
    state,
    events,
    dirty,
  }: {
    titan: string
    state: TitanState
    events: TitanEvent[]
    dirty: boolean
  }): void {
    const record = this.read({ titan })
    record.state = state
    delete record.appliedSettings
    refreshRecordSettings({
      record,
      titan,
    })
    record.committed = state.seq
    record.pending = record.pending.concat(events)
    this.dirty = this.dirty || dirty
  }

  writeChangedTaskStates({
    titan,
    changed,
  }: {
    titan: string
    changed: Iterable<string>
  }): void {
    this.writeTaskStates({
      titan,
      changed,
      onlyChanged: true,
    })
    this.scheduleTaskStates({ titan })
  }

  writeTaskStatesNow({ titan }: { titan: string }): void {
    clearTimeout(this.taskStateTimers.get(titan))
    this.taskStateTimers.delete(titan)
    this.writeTaskStates({ titan })
  }

  private async writeTaskStatesInTurns({ titan }: { titan: string }): Promise<void> {
    this.taskStateTimers.delete(titan)

    if (this.taskStatePasses.has(titan)) {
      this.scheduleTaskStates({ titan })

      return
    }

    this.taskStatePasses.add(titan)

    try {
      await finishLoadingAsync({
        steps: this.untilClosing({ steps: this.taskStateSteps({ titan }) }),
        yieldAfterMs: LOADING_YIELD_MS,
      })
    } finally {
      this.taskStatePasses.delete(titan)
    }
  }

  private* untilClosing({ steps }: { steps: Generator<void> }): Generator<void> {
    for (const step of steps) {
      if (this.closing) {
        return
      }

      yield step
    }
  }

  private writeTaskStates({ ...options }: TaskStatePass): void {
    finishLoading({ steps: this.taskStateSteps(options) })
  }

  private* taskStateSteps({
    titan,
    changed = [],
    onlyChanged = false,
  }: TaskStatePass): Generator<void> {
    this.read({ titan })
    const pending = this.pendingTaskStates.get(titan) ?? new Set<string>()
    this.pendingTaskStates.set(
      titan,
      pending,
    )
    const due = new Set([
      ...changed,
      ...pending,
    ])
    pending.clear()
    const more = yield* writeTaskStateSteps({
      home: this.path,
      titan,
      state: () => this.records.get(titan)?.state,
      written: this.writtenTaskStates,
      limit: TASK_STATE_WRITES_PER_PASS,
      changed: due,
      onlyChanged,
      pending,
    })

    if (more) {
      this.scheduleTaskStates({
        titan,
        delayMs: 0,
      })
    }
  }

  scheduleTaskStates({
    titan,
    delayMs = TASK_STATES_DELAY_MS,
  }: {
    titan: string
    delayMs?: number
  }): void {
    if (this.taskStateTimers.has(titan) || this.closing) {
      return
    }

    this.taskStateTimers.set(
      titan,
      setTimeout(
        () => background({
          name: 'native.task-states',
          context: { titanId: titan },
          run: () => this.writeTaskStatesInTurns({ titan }),
        }),
        delayMs,
      ).unref(),
    )
  }

  applySettings(): void {
    for (const [
      titan,
      record,
    ] of this.records) {
      if (!record.stale) {
        refreshRecordSettings({
          record,
          titan,
        })
        record.changed()
      }
    }
  }

  reload({ titan }: { titan: string }): void {
    const record = this.records.get(titan)

    if (record) {
      record.stale = true
    }

    this.read({ titan })
  }

  restoreMoves(): void {
    finishLoading({ steps: this.restoreMoveSteps() })
  }

  *restoreMoveSteps(): Generator<void> {
    for (const owner of this.files.titans()) {
      const view = this.files.read({ titan: owner })

      for (const [
        task,
        stored,
      ] of view?.tasks ?? []) {
        yield
        const moves = stored.state?.moves ?? []
        let ownerAt = moves[0]?.from ?? owner

        for (const accepted of [...stored.accepted.values()].sort((
          a,
          b,
        ) => a.n - b.n)) {
          if (ownerAt !== owner && !this.files.saved({ titan: ownerAt })?.issue) {
            const original = this.read({ titan: ownerAt }).state
            recordEventId({
              state: original,
              id: accepted.id,
              seq: this.references({ titan: ownerAt }).get(nativeId({
                scope: task,
                id: accepted.id,
              })) ?? 0,
            })
          }

          const move = moves.find(move => move.n === accepted.n)

          if (move) {
            ownerAt = move.to
          }
        }

        for (const move of moves) {
          if (move.from === owner || this.files.saved({ titan: move.from })?.issue) {
            continue
          }

          const source = this.read({ titan: move.from }).state
          source.movedOut ??= {}
          source.movedOut[task] = {
            to: move.to,
            at: move.at,
            move: move.id,
            key: move.key ?? task,
          }
          recordEventId({
            state: source,
            id: move.id,
            seq: this.references({ titan: move.from }).get(nativeId({
              scope: task,
              id: move.id,
            })) ?? 0,
          })
        }
      }
    }
  }

  close(): Promise<void> {
    if (!this.closing) {
      clearInterval(this.snapshotTimer)
      clearInterval(this.taskFilesRecheckTimer)
      this.taskStateTimers.forEach(timer => clearTimeout(timer))
      this.taskStateTimers.clear()
      this.closing = this.run({
        fn: () => this.files.close(),
      }).finally(() => {
        homes.delete(this.path)
        clearPauseFiles()
      })
    }

    return this.closing
  }
}

export const closeNativeHomes = (): Promise<void[]> =>
  Promise.all([...homes.values()].map(home => home.close()))

export function keepNativeHomeClosed(): void {
  const home = openedNativeHome()

  if (home) {
    keptClosed.add(home.path)
  }
}

export function openedNativeHome(): NativeHome | undefined {
  const requested = resolve(othrysHome())
  const known = homes.get(requested)

  if (known) {
    return known
  }

  return homes.get(canonical({ path: requested }) ?? requested)
}

export function nativeHome(): NativeHome {
  const known = openedNativeHome()

  if (known) {
    return known
  }

  const requested = resolve(othrysHome())
  privateDir({ dir: dirname(requested) })
  privateDir({ dir: requested })
  const path = canonical({ path: requested })!

  if (keptClosed.has(path)) {
    throw new TitanError({
      code: 'STORE_CLOSED',
      message: 'the server that held this home has stopped',
    })
  }

  const home = new NativeHome({ path })
  homes.set(
    path,
    home,
  )
  home.restoreMoves()

  for (const titan of home.files.titans()) {
    if (home.files.saved({ titan })?.issue) {
      continue
    }

    const { state } = home.read({ titan })
    writeTaskStates({
      home: path,
      titan,
      state: () => state,
      written: home.writtenTaskStates,
    })
  }

  return home
}

export async function openNativeHome({
  taskFilesRecheckMs,
}: {
  taskFilesRecheckMs?: number
} = {}): Promise<NativeHome> {
  const requested = resolve(othrysHome())
  privateDir({ dir: dirname(requested) })
  privateDir({ dir: requested })
  const path = canonical({ path: requested })!
  const known = homes.get(path)

  if (known) {
    return known
  }

  const files = await openFileStoreAsync({
    home: path,
    reduceTitan: reduceNative,
    reduceTask: reduceNative,
    snapshotFromStateFiles: snapshotFromStateFilesSteps,
  })
  const home = new NativeHome({
    path,
    files,
    initialize: false,
    taskFilesRecheckMs,
  })

  try {
    await finishLoadingAsync({ steps: home.initializeSteps() })

    for (const titan of files.titans()) {
      if (!files.segments({ titan })?.issue) {
        await finishLoadingAsync({ steps: home.readSteps({ titan }) })
      }
    }

    await finishLoadingAsync({ steps: home.restoreMoveSteps() })

    for (const titan of files.titans()) {
      if (!files.segments({ titan })?.issue) {
        const { state } = home.read({ titan })
        await finishLoadingAsync({
          steps: writeTaskStateSteps({
            home: path,
            titan,
            state: () => state,
            written: home.writtenTaskStates,
          }),
        })
      }
    }

    homes.set(
      path,
      home,
    )
    keptClosed.delete(path)

    return home
  } catch (error) {
    await home.close()
    throw error
  }
}
