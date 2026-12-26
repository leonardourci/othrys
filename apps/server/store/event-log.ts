import { startupPhase } from '#diagnostics/startup.ts'
import { join } from 'node:path'
import { log } from '#diagnostics/diagnostics.ts'
import { oneDecimal } from '#diagnostics/log-line.ts'
import { EventIndex, matches, selectSortedEvents, type EventSelection, type IndexedEvent } from './event-index.ts'
import { nativeHome, openedNativeHome } from './native-home.ts'
import { finishLoading, finishLoadingAsync, LOADING_YIELD_MS } from './loading.ts'
import { nativeEvent, nativeId, type NativeFact } from './native-state.ts'
import { durableEvent } from './event-policy.ts'
import type { TitanEvent } from './model.ts'
import { heldTitan } from './store.ts'
import { readLogSteps, type LogEntry, type LogPosition } from './log.ts'
import { titanFiles, taskFiles } from './file-home.ts'

interface CachedLog {
  position: LogPosition
  entries: LogEntry[]
}

interface IndexedHome {
  logs: Map<string, CachedLog>
  indexes: Map<string, EventIndex>
}

interface EventLogScope {
  foreign: boolean
  precedence: number
  scope: string
  path: string
  entries: LogEntry[]
}

const INDEX_ROWS_PER_STEP = 128

const PRECEDENCE = {
  titan: 0,
  task: 1,
  turns: 2,
  movedAway: 3,
}

const homes = new WeakMap<ReturnType<typeof nativeHome>, IndexedHome>()

function* cachedLogEntries({
  logs,
  path,
  through,
}: {
  logs: Map<string, CachedLog>
  path: string
  through: LogPosition
}): Generator<void, LogEntry[]> {
  let cached = logs.get(path)

  if (!cached || cached.position.bytes > through.bytes) {
    cached = {
      position: {
        n: 0,
        bytes: 0,
      },
      entries: [],
    }
    logs.set(
      path,
      cached,
    )
  }

  if (cached.position.bytes < through.bytes) {
    const start = cached.entries.length
    const appended: LogEntry[] = []
    const position = yield* readLogSteps({
      path,
      after: cached.position,
      through,
      readOnly: true,
      // KEEP: only a replay reads `change`, and it is half of what the history takes in memory.
      accept: ({ entry }) => appended.push({
        ...entry,
        change: undefined,
      }),
    })

    if (position.bytes > cached.position.bytes) {
      const alreadyCached = cached.entries.length - start

      for (const entry of appended.slice(alreadyCached)) {
        cached.entries.push(entry)
      }

      cached.position = position
    }
  }

  return cached.entries
}

function* titanEventLogs({
  home,
  logs,
  titanId,
  cardId,
}: {
  home: ReturnType<typeof nativeHome>
  logs: Map<string, CachedLog>
  titanId: string
  cardId?: string
}): Generator<void, EventLogScope[]> {
  const view = home.files.segments({ titan: titanId })

  if (!view) {
    return []
  }

  if (view.issue) {
    throw view.issue
  }

  const scopes: EventLogScope[] = []
  const moved = home.read({ titan: titanId }).state.movedOut ?? {}

  for (const task of Object.keys(moved)) {
    if (view.tasks.has(task)) {
      continue
    }

    const located = home.files.locateTask({ task })
    const segment = located && home.files.segments({ titan: located.titan })?.tasks.get(task)

    if (located && segment && !segment.issue) {
      const path = join(
        located.dir,
        'task.log',
      )
      const activity = home.activityLog({ dir: located.dir })
      scopes.push(
        {
          foreign: true,
          precedence: PRECEDENCE.movedAway,
          scope: task,
          path,
          entries: yield* cachedLogEntries({
            logs,
            path,
            through: segment.position,
          }),
        },
        {
          foreign: true,
          precedence: PRECEDENCE.movedAway,
          scope: task,
          path: activity.path,
          entries: activity.entries,
        },
      )
    }
  }

  const titanLog = join(
    titanFiles({
      home: home.path,
      titan: titanId,
    }),
    'titan.log',
  )
  scopes.push({
    foreign: false,
    precedence: PRECEDENCE.titan,
    scope: titanId,
    path: titanLog,
    entries: yield* cachedLogEntries({
      logs,
      path: titanLog,
      through: view.position,
    }),
  })

  for (const [
    task,
    segment,
  ] of view.tasks) {
    if (segment.issue) {
      if (cardId === task) {
        throw segment.issue
      }

      continue
    }

    const path = `${taskFiles({
      home: home.path,
      titan: titanId,
      task,
    })}/task.log`
    scopes.push({
      foreign: false,
      precedence: PRECEDENCE.task,
      scope: task,
      path,
      entries: yield* cachedLogEntries({
        logs,
        path,
        through: segment.position,
      }),
    })
  }

  for (const {
    scope,
    activity,
  } of home.turnLogs({ titan: titanId })) {
    scopes.push({
      foreign: false,
      precedence: PRECEDENCE.turns,
      scope,
      path: activity.path,
      entries: activity.entries,
    })
  }

  return scopes
}

function indexedEvent({
  home,
  titanId,
  eventIds,
  log: {
    foreign,
    precedence,
    scope,
  },
  entry,
}: {
  home: ReturnType<typeof nativeHome>
  titanId: string
  eventIds: Record<string, number>
  log: EventLogScope
  entry: LogEntry
}): IndexedEvent | undefined {
  const departure = foreign && entry.t === 'moved' && entry.from === titanId
  const decision = (entry as NativeFact).event

  if (!decision || (foreign && !departure && decision.titanId !== titanId)) {
    return undefined
  }

  const seq = home.position({
    titan: titanId,
    id: entry.id,
    scope,
    seq: Object.hasOwn(
      eventIds,
      entry.id,
    ) ? eventIds[entry.id] : undefined,
  })
  const head = {
    ...decision,
    id: entry.id,
    at: entry.at,
    seq,
  } as TitanEvent

  return {
    head: departure ? {
      ...head,
      titanId,
      type: 'task.moved-out',
      data: { to: entry.to },
    } as TitanEvent : head,
    entry,
    scope,
    departure,
    precedence,
  }
}

function* refreshEventIndexSteps({
  titanId,
  cardId,
}: {
  titanId: string
  cardId?: string
}): Generator<void, EventIndex> {
  const finished = startupPhase({
    name: 'events.index',
    titanId,
  })
  const indexStarted = performance.now()
  const home = nativeHome()
  const cache = homes.get(home) ?? {
    logs: new Map<string, CachedLog>(),
    indexes: new Map<string, EventIndex>(),
  }
  homes.set(
    home,
    cache,
  )
  const scopes = yield* titanEventLogs({
    home,
    logs: cache.logs,
    titanId,
    cardId,
  })
  const { eventIds } = home.read({ titan: titanId }).state
  const references = home.references({ titan: titanId })
  const revision = references.revision
  const lengths = new Map(scopes.map(log => [
    log.path,
    log.entries.length,
  ]))
  let index = cache.indexes.get(titanId)
  const renumbered = index?.rowsNumberedAhead.some(({ head }) => Object.hasOwn(
    eventIds,
    head.id,
  ) && eventIds[head.id] !== head.seq)
  const shrunk = [...index?.indexedEntryCounts ?? []].some(([
    path,
    count,
  ]) => (lengths.get(path) ?? -1) < count)

  let rebuildReason: string | undefined

  if (!index) {
    rebuildReason = 'first'
  } else if (renumbered) {
    rebuildReason = 'renumbered'
  } else if (shrunk) {
    rebuildReason = 'shrunk'
  } else if (index.revision !== revision) {
    rebuildReason = 'references'
  }

  if (!index || rebuildReason) {
    index = new EventIndex()
    cache.indexes.set(
      titanId,
      index,
    )
  }

  const { rowsNumberedAhead } = index
  index.rowsNumberedAhead = rowsNumberedAhead.filter(({ head }) => !Object.hasOwn(
    eventIds,
    head.id,
  ))

  for (const log of scopes) {
    for (let at = index.indexedEntryCounts.get(log.path) ?? 0; at < log.entries.length; at += 1) {
      if (at % INDEX_ROWS_PER_STEP === 0) {
        index.indexedEntryCounts.set(
          log.path,
          at,
        )
        yield

        at = index.indexedEntryCounts.get(log.path) ?? at

        if (at >= log.entries.length) {
          break
        }
      }

      const entry = log.entries[at]!
      const alreadyNumbered = Object.hasOwn(
        eventIds,
        entry.id,
      ) || references.has(nativeId({
        scope: log.scope,
        id: entry.id,
      }))
      const row = indexedEvent({
        home,
        titanId,
        eventIds,
        log,
        entry,
      })

      if (row) {
        index.addFirstCopy({ row })

        if (!alreadyNumbered) {
          index.rowsNumberedAhead.push(row)
        }
      }
    }

    index.indexedEntryCounts.set(
      log.path,
      log.entries.length,
    )
  }

  index.revision = revision

  finished()

  if (rebuildReason) {
    const ms = performance.now() - indexStarted
    let count = 0

    for (const entries of index.indexedEntryCounts.values()) {
      count += entries
    }

    log({
      operation: 'events.index',
      name: rebuildReason,
      titanId,
      count,
      ms,
    })
  }

  return index
}

function refreshEventIndex({ ...selection }: EventSelection): EventIndex {
  return finishLoading({ steps: refreshEventIndexSteps(selection) })
}

export async function prepareEvents({ titanId }: { titanId: string }): Promise<void> {
  if (!openedNativeHome()) {
    return
  }

  await finishLoadingAsync({
    steps: refreshEventIndexSteps({ titanId }),
    yieldAfterMs: LOADING_YIELD_MS,
  })
}

const savedEventsWithNativeReferences = ({
  selection,
}: {
  selection: EventSelection
}): TitanEvent[] =>
  refreshEventIndex(selection).select({ selection })
    .map(row => row.head)

function readSaved({ selection }: { selection: EventSelection }): TitanEvent[] {
  const rows = refreshEventIndex(selection).select({ selection })
  const ids = nativeHome().references({ titan: selection.titanId })

  return rows.map(({
    head,
    entry,
    scope,
    departure,
  }) => {
    const event = {
      ...nativeEvent({
        entry,
        ids,
        scope,
      })!,
      seq: head.seq,
    }

    return departure ? {
      ...event,
      titanId: selection.titanId,
      type: 'task.moved-out',
      data: { to: entry.to },
    } as TitanEvent : event
  })
}

const US_PER_MS = 1000
const SLOW_READ_MS = 100
const totals = {
  reads: 0,
  readMs: 0,
  readCpuMs: 0,
}

export function takeReadTotals() {
  const taken = {
    reads: totals.reads,
    readMs: oneDecimal({ value: totals.readMs }),
    readCpuMs: oneDecimal({ value: totals.readCpuMs }),
  }
  totals.reads = 0
  totals.readMs = 0
  totals.readCpuMs = 0

  return taken
}

function measuredRead({
  name,
  selection,
  read,
}: {
  name?: string
  selection: EventSelection
  read: () => TitanEvent[]
}): TitanEvent[] {
  const cpu = process.cpuUsage()
  const started = performance.now()
  let events: TitanEvent[] | undefined

  try {
    events = read()

    return events
  } finally {
    const ms = performance.now() - started
    const used = process.cpuUsage(cpu)
    const cpuMs = (used.user + used.system) / US_PER_MS
    totals.reads += 1
    totals.readMs += ms
    totals.readCpuMs += cpuMs

    if (events) {
      log({
        operation: 'events.read',
        name,
        titanId: selection.titanId,
        taskId: selection.cardId,
        count: events.length,
        pages: name === 'scan' ? 1 : undefined,
        ms,
        cpuMs: oneDecimal({ value: cpuMs }),
        detailed: ms < SLOW_READ_MS,
      })
    }
  }
}

export function readEvents({ ...selection }: EventSelection): TitanEvent[] {
  return measuredRead({
    selection,
    read: () => readSaved({ selection }),
  })
}

function savedAndLive({
  selection,
  savedRead = readSaved,
}: {
  selection: EventSelection
  savedRead?: ({ selection }: { selection: EventSelection }) => TitanEvent[]
}): TitanEvent[] {
  const live = heldTitan({ titanId: selection.titanId })
  const receipts = live?.state.historyMilestones
    ?.flatMap(milestone => milestone.receipts ?? []) ?? []
  const idsReplacedByReceipts = new Set(receipts.map(receipt => receipt.id))
  const { limit } = selection
  const savedLimit = limit === undefined ? undefined : limit + idsReplacedByReceipts.size
  const saved = savedRead({
    selection: {
      ...selection,
      limit: savedLimit,
    },
  })
  const events = new Map(saved.filter(event => !idsReplacedByReceipts.has(event.id)).map(event => [
    event.id,
    event,
  ]))
  const inMemory = [
    live?.pending ?? [],
    live?.changes ?? [],
  ].flatMap(list => selectSortedEvents({
    list,
    selection,
    eventOf: ({ item }) => item,
  }))

  for (const event of [
    ...inMemory,
    ...receipts.filter(event => matches({
      event,
      selection,
    })),
  ]) {
    events.set(
      event.id,
      event,
    )
  }

  return [...events.values()]
    .sort((
      a,
      b,
    ) => selection.descending ? b.seq - a.seq : a.seq - b.seq)
    .slice(
      0,
      selection.limit,
    )
}

export function readChanges({ ...selection }: EventSelection): TitanEvent[] {
  return measuredRead({
    name: 'changes',
    selection,
    read: () => savedAndLive({ selection }),
  })
}

const readChangeFacts = ({ titanId }: { titanId: string }): TitanEvent[] => measuredRead({
  name: 'changes',
  selection: { titanId },
  read: () => savedAndLive({
    selection: { titanId },
    savedRead: savedEventsWithNativeReferences,
  }),
})

export function scanEventFacts({ ...selection }: Omit<EventSelection, 'limit'>): TitanEvent[] {
  return measuredRead({
    name: 'scan',
    selection,
    read: () => savedEventsWithNativeReferences({ selection }),
  })
}

interface ReadThrough {
  index: EventIndex
  count: number
  through: number
}

export function followEventFacts({
  titanId,
  types,
}: {
  titanId: string
  types: string[]
}): () => {
  events: TitanEvent[]
  restarted: boolean
} {
  let last: ReadThrough | undefined

  return () => {
    let restarted = false
    const events = measuredRead({
      name: 'follow',
      selection: { titanId },
      read: () => {
        const index = refreshEventIndex({ titanId })
        const previous = last
        const unchanged = previous !== undefined && previous.index === index
          && index.progress({
            types,
            seq: previous.through,
          }).count === previous.count
        restarted = !unchanged
        const after = unchanged ? previous.through : undefined
        last = {
          index,
          ...index.progress({ types }),
        }

        return index.select({
          selection: {
            titanId,
            types,
            after,
          },
        }).map(row => row.head)
      },
    })

    return {
      events,
      restarted,
    }
  }
}

export function* scanEvents({ ...selection }: Omit<EventSelection, 'limit'>): Generator<TitanEvent> {
  yield* measuredRead({
    name: 'scan',
    selection,
    read: () => readSaved({ selection }),
  })
}

export function* scanChanges({ ...selection }: Omit<EventSelection, 'limit'>): Generator<TitanEvent> {
  yield* readChanges(selection)
}

interface EventClock {
  seq: number
  at: string
  time: number
  complete?: boolean
}

const isTurnRecord = ({ event }: { event: TitanEvent }) => event.type === 'session.observed'

function clocks({ titanId }: { titanId: string }): EventClock[] {
  const live = heldTitan({ titanId })
  const events = readChangeFacts({ titanId }).map(event => ({
    seq: event.seq,
    at: event.at,
    time: Date.parse(event.at),
    complete: event.type === 'session.observed' && 'fields' in event.data
      && event.data.fields.activity === 'finished',
    decision: durableEvent({ event }) && !isTurnRecord({ event }),
  }))
  const lastDecisionTime = events.reduce(
    (
      latest,
      event,
    ) => event.decision && Number.isFinite(event.time)
      ? Math.max(
        latest,
        event.time,
      ) : latest,
    -Infinity,
  )
  const lastDecisionSeq = events.reduce(
    (
      latest,
      event,
    ) => event.decision ? Math.max(
      latest,
      event.seq,
    ) : latest,
    0,
  )
  const inLiveTail = ({
    time,
    seq,
  }: {
    time: number
    seq: number
  }) =>
    Number.isFinite(time) && (seq <= lastDecisionSeq || time >= lastDecisionTime)
  const observed: EventClock[] = live?.state.nativeTimes?.map(clock => ({
    ...clock,
    time: Date.parse(clock.at),
    complete: true,
  })) ?? []

  if (live?.state.changedAt) {
    observed.push({
      seq: live.state.seq,
      at: live.state.changedAt,
      time: Date.parse(live.state.changedAt),
    })
  }

  return [
    ...events.filter(event => event.decision ? Number.isFinite(event.time) : inLiveTail(event)),
    ...observed.filter(inLiveTail),
  ]
}

export function eventPositions({
  titanId,
  entries,
}: {
  titanId: string
  entries: {
    id: string
    at?: string
  }[]
}): Map<string, number> {
  const events = clocks({ titanId }).sort((
    a,
    b,
  ) => a.time - b.time
    || Number(Boolean(a.complete)) - Number(Boolean(b.complete))
    || a.seq - b.seq)
  const next = events.reduce(
    (
      last,
      event,
    ) => Math.max(
      last,
      event.seq,
    ),
    heldTitan({ titanId })?.state.seq ?? 0,
  ) + 1
  const positions = new Map<string, number>()

  for (const entry of entries) {
    const time = Date.parse(entry.at ?? '')

    if (Number.isFinite(time)) {
      let low = 0
      let high = events.length

      while (low < high) {
        const middle = Math.floor((low + high) / 2)
        const event = events[middle]!

        if (event.time > time || (event.complete && event.time === time)) {
          high = middle
        } else {
          low = middle + 1
        }
      }

      positions.set(
        entry.id,
        events[low]?.seq ?? next,
      )
    }
  }

  return positions
}

export function eventTime({
  titanId,
  seq,
  exact = false,
}: {
  titanId: string
  seq: number
  exact?: boolean
}): string | undefined {
  if (exact) {
    const retained = readChanges({
      titanId,
      seqs: [seq],
    })[0]

    if (retained) {
      return retained.at
    }
  }

  const found = clocks({ titanId })
    .filter(clock => exact ? clock.seq === seq : clock.seq <= seq)
    .sort((
      a,
      b,
    ) => {
      if (exact) {
        return 0
      }

      return b.time - a.time || Number(Boolean(b.complete)) - Number(Boolean(a.complete))
    })[0]

  if (!found || exact || !found.complete) {
    return found?.at
  }

  const timeAfterCompletion = found.time + 1

  return new Date(timeAfterCompletion).toISOString()
}

export function seqsAround({
  titanId,
  time,
}: {
  titanId: string
  time: number
}): {
  first: number
  last: number
} {
  const events = clocks({ titanId })

  return {
    first: events.reduce(
      (
        first,
        event,
      ) => event.time >= time - 1000 ? Math.min(
        first,
        event.seq,
      ) : first,
      Infinity,
    ),
    last: events.reduce(
      (
        last,
        event,
      ) => event.time <= time + 1000 ? Math.max(
        last,
        event.seq,
      ) : last,
      0,
    ),
  }
}

export function eventSeq({
  titanId,
  id,
}: {
  titanId: string
  id: string
}): number | undefined {
  const { state } = nativeHome().read({ titan: titanId })

  return Object.hasOwn(
    state.eventIds,
    id,
  ) ? state.eventIds[id] : undefined
}

export const replySeq = ({
  titanId,
  card,
  reply,
}: {
  titanId: string
  card: string
  reply: string
}): number | undefined =>
  readEvents({
    titanId,
    cardId: card,
    types: ['card.replied'],
  }).find(event =>
    event.type === 'card.replied' && event.data.reply === reply)?.seq
