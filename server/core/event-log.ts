import { join } from 'node:path'
import { log } from './diagnostics.ts'
import { oneDecimal } from './log-line.ts'
import { nativeHome } from './native-home.ts'
import { nativeEvent, type NativeFact } from './native-state.ts'
import { durableEvent } from './event-policy.ts'
import type { TitanEvent } from './model.ts'
import { heldTitan } from './store.ts'
import { readLog, type LogEntry, type LogPosition } from '#store/log.ts'
import { titanFiles, taskFiles } from '#store/file-home.ts'

export interface EventSelection {
  titanId: string
  cardId?: string
  cardIds?: string[]
  types?: string[]
  after?: number
  before?: number
  ids?: string[]
  seqs?: number[]
  limit?: number
  descending?: boolean
  atOrAfter?: string
  atOrBefore?: string
  actor?: string
}

interface CachedLog {
  position: LogPosition
  entries: LogEntry[]
}

const homes = new WeakMap<ReturnType<typeof nativeHome>, Map<string, CachedLog>>()

const matchesSequenceAndType = ({
  seq,
  type,
  selection,
}: {
  seq: number
  type: string
  selection: EventSelection
}) => {
  if (seq <= (selection.after ?? 0)
    || (selection.before !== undefined && seq >= selection.before)) {
    return false
  }

  return selection.types === undefined || selection.types.includes(type)
}

function matchesActorAndTime({
  at,
  actor,
  selection,
}: {
  at: string
  actor: string
  selection: EventSelection
}): boolean {
  return (selection.actor === undefined || actor === selection.actor)
    && (selection.atOrAfter === undefined || at >= selection.atOrAfter)
    && (selection.atOrBefore === undefined || at <= selection.atOrBefore)
}

function savedEvents({ selection }: { selection: EventSelection }): TitanEvent[] {
  const {
    titanId,
    cardId,
  } = selection
  const home = nativeHome()
  const logs = homes.get(home) ?? new Map<string, CachedLog>()
  homes.set(
    home,
    logs,
  )
  const view = home.files.positions({ titan: titanId })

  if (!view) {
    return []
  }

  if (view.issue) {
    throw view.issue
  }

  const scopes = [
    {
      foreign: false,
      scope: titanId,
      path: join(
        titanFiles({
          home: home.path,
          titan: titanId,
        }),
        'titan.log',
      ),
      ...view,
    },
  ]

  for (const [
    task,
    scope,
  ] of view.tasks) {
    if (scope.issue) {
      if (cardId === task) {
        throw scope.issue
      }

      continue
    }

    scopes.push({
      foreign: false,
      scope: task,
      path: join(
        taskFiles({
          home: home.path,
          titan: titanId,
          task,
        }),
        'task.log',
      ),
      ...scope,
      tasks: new Map(),
    })
  }

  const activityEntries = new Map<string, LogEntry[]>()

  for (const {
    scope,
    activity,
  } of home.turnLogs({ titan: titanId })) {
    activityEntries.set(
      activity.path,
      activity.entries,
    )
    scopes.push({
      foreign: false,
      scope,
      path: activity.path,
      position: activity.position,
      accepted: new Map(),
      issue: undefined,
      tasks: new Map(),
    })
  }

  const { state } = home.read({ titan: titanId })
  const moved = state.movedOut ?? {}
  const eventIds = state.eventIds
  const references = home.references({ titan: titanId })

  for (const task of Object.keys(moved)) {
    if (view.tasks.has(task)) {
      continue
    }

    const located = home.files.locateTask({ task })
    const scope = located && home.files.positions({ titan: located.titan })?.tasks.get(task)

    if (located && scope && !scope.issue) {
      scopes.push({
        foreign: true,
        scope: task,
        path: join(
          located.dir,
          'task.log',
        ),
        ...scope,
        tasks: new Map(),
      })
      const activity = home.activityLog({ dir: located.dir })
      activityEntries.set(
        activity.path,
        activity.entries,
      )
      scopes.push({
        foreign: true,
        scope: task,
        path: activity.path,
        position: activity.position,
        accepted: new Map(),
        issue: undefined,
        tasks: new Map(),
      })
    }
  }

  return scopes.flatMap(scope => {
    const turns = activityEntries.get(scope.path)
    let cached = logs.get(scope.path)

    if (!cached || cached.position.bytes > scope.position.bytes) {
      cached = {
        position: {
          n: 0,
          bytes: 0,
        },
        entries: [],
      }
      logs.set(
        scope.path,
        cached,
      )
    }

    if (!turns && cached.position.bytes < scope.position.bytes) {
      const appended: LogEntry[] = []
      const position = readLog({
        path: scope.path,
        after: cached.position,
        through: scope.position,
        readOnly: true,
        accept: ({ entry }) => appended.push(entry),
      })
      cached.position = position

      for (const entry of appended) {
        cached.entries.push(entry)
      }
    }

    return (turns ?? cached.entries).flatMap(entry => {
      const departure = scope.foreign && entry.t === 'moved' && entry.from === titanId
      const decision = (entry as NativeFact).event

      if (!decision || (scope.foreign && !departure && decision.titanId !== titanId)) {
        return []
      }

      if (!matchesActorAndTime({
        at: entry.at,
        actor: decision.actor,
        selection,
      })) {
        return []
      }

      const seq = home.position({
        titan: titanId,
        id: entry.id,
        scope: scope.scope,
        seq: Object.hasOwn(
          eventIds,
          entry.id,
        ) ? eventIds[entry.id] : undefined,
      })

      if (!matchesSequenceAndType({
        seq,
        type: departure ? 'task.moved-out' : decision.type,
        selection,
      })) {
        return []
      }

      const event = nativeEvent({
        entry,
        ids: references,
        scope: scope.scope,
      })

      if (!event) {
        return []
      }

      if (departure) {
        return [
          {
            ...event,
            titanId: titanId,
            type: 'task.moved-out',
            data: { to: entry.to },
          } as TitanEvent,
        ]
      }

      return [event]
    })
  })
}

function matches({
  event,
  selection,
}: {
  event: TitanEvent
  selection: EventSelection
}): boolean {
  if (!matchesActorAndTime({
    at: event.at,
    actor: event.actor,
    selection,
  }) || !matchesSequenceAndType({
    seq: event.seq,
    type: event.type,
    selection,
  })) {
    return false
  }

  if (selection.ids && !selection.ids.includes(event.id)) {
    return false
  }

  if (selection.seqs && !selection.seqs.includes(event.seq)) {
    return false
  }

  const cards = selection.cardIds
    ?? (selection.cardId === undefined ? undefined : [selection.cardId])

  if (!cards || cards.includes(event.cardId)) {
    return true
  }

  if (event.type === 'task.session') {
    return cards.includes(event.data.before ?? '') || cards.includes(event.data.after ?? '')
  }

  return event.type === 'titan.message' && (cards.includes(event.data.task ?? '') || cards.some(card =>
    event.data.text.includes(card) || event.data.text.includes(encodeURIComponent(card))))
}

function selected({
  events,
  selection,
}: {
  events: Iterable<TitanEvent>
  selection: EventSelection
}): TitanEvent[] {
  return [...events].filter(event => matches({
    event,
    selection,
  }))
    .sort((
      a,
      b,
    ) => selection.descending ? b.seq - a.seq : a.seq - b.seq)
    .slice(
      0,
      selection.limit,
    )
}

function readSaved({ selection }: { selection: EventSelection }): TitanEvent[] {
  const saved = new Map(savedEvents({ selection }).map(event => [
    event.id,
    event,
  ]))

  return selected({
    events: saved.values(),
    selection,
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
  const events = read()
  const ms = performance.now() - started
  const used = process.cpuUsage(cpu)
  const cpuMs = (used.user + used.system) / US_PER_MS
  totals.reads += 1
  totals.readMs += ms
  totals.readCpuMs += cpuMs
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

  return events
}

export function readEvents({ ...selection }: EventSelection): TitanEvent[] {
  return measuredRead({
    selection,
    read: () => readSaved({ selection }),
  })
}

function savedAndLive({ selection }: { selection: EventSelection }): TitanEvent[] {
  const live = heldTitan({ titanId: selection.titanId })
  const receipts = live?.state.historyMilestones
    ?.flatMap(milestone => milestone.receipts ?? []) ?? []
  const events = new Map(savedEvents({ selection }).map(event => [
    event.id,
    event,
  ]))

  for (const event of [
    ...live?.pending ?? [],
    ...live?.changes ?? [],
    ...receipts,
  ]) {
    events.set(
      event.id,
      event,
    )
  }

  return selected({
    events: events.values(),
    selection,
  })
}

export function readChanges({ ...selection }: EventSelection): TitanEvent[] {
  return measuredRead({
    name: 'changes',
    selection,
    read: () => savedAndLive({ selection }),
  })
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
  const events = readChanges({ titanId }).map(event => ({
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
