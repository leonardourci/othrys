import { isDeepStrictEqual } from 'node:util'
import type { TitanEvent, TitanState } from './model.ts'
import { emptyTitan } from './empty-titan.ts'
import { recordEventId } from '#cli/command-meta.ts'
import { applyHistory } from '#chat/history.ts'
import { applyTitan } from '#titan/reduce.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import type { Card } from '#tasks/model.ts'
import type { SavedStatus } from '#tasks/state-changes.ts'
import type { AgentSession } from '#workers/model.ts'
import { TitanError } from './errors.ts'
import { plainJson, type LogEntry, type LogFact } from './log.ts'
import type { Output } from '#cli/cli-support.ts'
import { NativePositions } from './native-positions.ts'

interface Inscription {
  id: string
  at: string
  actor: string
  seq: number
  acknowledged: number
  key: string
  phase: 'started' | 'finished' | 'failed'
  throughSeq?: number
  afterSeq?: number
  since?: string
  parent?: string
  blocking?: false
  error?: string
  notices?: TitanEvent['notices']
}

type TitanFields = Omit<TitanState, 'cards' | 'sessions' | 'keys' | 'eventIds' | 'undone' | 'seq' | 'movedOut'>

export interface NativeState {
  fields?: Partial<TitanFields>
  card?: Card
  sessions?: Record<string, AgentSession>
  undone?: Record<string, string>
  moves?: {
    id: string
    n: number
    at: string
    from: string
    to: string
    key?: string
  }[]
  inscriptions?: Inscription[]
  status?: SavedStatus
  receipts?: Record<string, {
    digest: string
    value: Output
  }>
}

export interface NativeChange {
  path: (string | number)[]
  value?: unknown
  remove?: true
  splice?: {
    at: number
    remove: number
    values: unknown[]
  }
}

export interface NativeFact extends LogFact {
  inscribe?: Omit<Inscription, 'id' | 'at'>
  event?: Omit<TitanEvent, 'seq' | 'id' | 'at'>
  change?: NativeChange[]
  receipt?: {
    id: string
    digest: string
    value: Output
  }
}

const METADATA = new Set([
  'cards',
  'sessions',
  'keys',
  'eventIds',
  'undone',
  'seq',
  'movedOut',
  'changedAt',
  'nativeTimes',
])
const MAX_PATH_DEPTH = 128

function record({ value }: { value: unknown }): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined
}

function ownValue({
  value,
  key,
}: {
  value: Record<string, unknown>
  key: string
}): unknown {
  return Object.hasOwn(
    value,
    key,
  ) ? value[key] : undefined
}

function removalSplices({
  before,
  after,
  path,
  start,
}: {
  before: unknown[]
  after: unknown[]
  path: NativeChange['path']
  start: number
}): {
  changes: NativeChange[]
  appended: number
} {
  const runs: {
    at: number
    remove: number
  }[] = []
  let kept = start

  for (let index = start; index < before.length; index++) {
    if (kept < after.length && isDeepStrictEqual(
      before[index],
      after[kept],
    )) {
      kept++
    } else {
      const last = runs.at(-1)

      if (last && last.at + last.remove === index) {
        last.remove++
      } else {
        runs.push({
          at: index,
          remove: 1,
        })
      }
    }
  }

  const appended = after.slice(kept)

  return {
    changes: [
      ...appended.length ? [
        {
          path,
          splice: {
            at: before.length,
            remove: 0,
            values: plainJson({ value: appended }),
          },
        },
      ] : [],
      ...runs.reverse().map(run => ({
        path,
        splice: {
          at: run.at,
          remove: run.remove,
          values: [],
        },
      })),
    ],
    appended: appended.length,
  }
}

export function nativeChanges({
  before,
  after,
  path = [],
}: {
  before: unknown
  after: unknown
  path?: NativeChange['path']
}): NativeChange[] {
  if (Object.is(
    before,
    after,
  ) || (Array.isArray(before) && Array.isArray(after) && isDeepStrictEqual(
    before,
    after,
  ))) {
    return []
  }

  if (Array.isArray(before) && Array.isArray(after)) {
    let start = 0
    let end = 0

    while (start < before.length && start < after.length && isDeepStrictEqual(
      before[start],
      after[start],
    )) {
      start++
    }

    while (end < before.length - start && end < after.length - start
      && isDeepStrictEqual(
        before[before.length - end - 1],
        after[after.length - end - 1],
      )) {
      end++
    }

    if (before.length - start - end > 0 && after.length - start - end > 0) {
      const removals = removalSplices({
        before,
        after,
        path,
        start,
      })

      if (removals.appended < after.length - start - end) {
        return removals.changes
      }
    }

    const changed = before.slice(
      start,
      before.length - end,
    )

    if (changed.length && changed.length === after.length - start - end
      && changed.every((
        item,
        offset,
      ) => record({ value: item }) && record({ value: after[start + offset] }))) {
      return changed.flatMap((
        item,
        offset,
      ) => nativeChanges({
        before: item,
        after: after[start + offset],
        path: [
          ...path,
          start + offset,
        ],
      }))
    }

    return [
      {
        path,
        splice: {
          at: start,
          remove: before.length - start - end,
          values: plainJson({
            value: after.slice(
              start,
              after.length - end,
            ),
          }),
        },
      },
    ]
  }

  const left = record({ value: before })
  const right = record({ value: after })

  if (left && right) {
    return [
      ...new Set([
        ...Object.keys(left),
        ...Object.keys(right),
      ]),
    ].flatMap(key => nativeChanges({
      before: ownValue({
        value: left,
        key,
      }),
      after: ownValue({
        value: right,
        key,
      }),
      path: [
        ...path,
        key,
      ],
    }))
  }

  if (after === undefined) {
    return [
      {
        path,
        remove: true,
      },
    ]
  }

  return [
    {
      path,
      value: plainJson({ value: after }),
    },
  ]
}

function reconcileNative({
  before,
  after,
  basis,
}: {
  before: unknown
  after: unknown
  basis: unknown
}): unknown {
  if (isDeepStrictEqual(
    before,
    after,
  )) {
    return basis
  }

  if (basis === undefined) {
    return structuredClone(after)
  }

  const left = record({ value: before })
  const right = record({ value: after })
  const saved = record({ value: basis })

  if (left && right && saved) {
    const next = { ...saved }

    for (const key of new Set([
      ...Object.keys(left),
      ...Object.keys(right),
    ])) {
      const beforeValue = ownValue({
        value: left,
        key,
      })
      const afterValue = ownValue({
        value: right,
        key,
      })

      if (isDeepStrictEqual(
        beforeValue,
        afterValue,
      )) {
        continue
      }

      if (afterValue === undefined) {
        delete next[key]
      } else {
        define({
          target: next,
          key,
          value: reconcileNative({
            before: beforeValue,
            after: afterValue,
            basis: ownValue({
              value: saved,
              key,
            }),
          }),
        })
      }
    }

    return next
  }

  if (Array.isArray(before) && Array.isArray(after) && Array.isArray(basis)) {
    const identified = ({ values }: { values: unknown[] }): boolean => values.every(value => typeof record({ value })?.id === 'string')

    if ([
      before,
      after,
      basis,
    ].every(values => identified({ values }))) {
      const key = ({ value }: { value: unknown }): string => record({ value })!.id as string
      const prior = new Map(before.map(value => [
        key({ value }),
        value,
      ]))
      const cached = new Map(basis.map(value => [
        key({ value }),
        value,
      ]))
      const wanted = new Set(after.map(value => key({ value })))
      const retained = basis.filter(value => {
        const id = key({ value })

        return !prior.has(id) && !wanted.has(id)
      })
      const changed = after.flatMap(value => {
        const previous = prior.get(key({ value }))
        const existing = cached.get(key({ value }))

        if (existing === undefined && isDeepStrictEqual(
          previous,
          value,
        )) {
          return []
        }

        return [
          reconcileNative({
            before: previous,
            after: value,
            basis: existing,
          }),
        ]
      })

      return [
        ...retained,
        ...changed,
      ]
    }
  }

  return structuredClone(after)
}

function nativeDecisionChanges({
  before,
  after,
  basis,
}: {
  before: NativeState
  after: NativeState
  basis: NativeState
}): NativeChange[] {
  const migrated = basis.card ? {
    ...basis,
    card: currentPauseCard({ card: basis.card }),
  } : basis

  return nativeChanges({
    before: basis,
    after: reconcileNative({
      before,
      after,
      basis: migrated,
    }),
  })
}

function currentPauseCard({ card }: { card: Card }): Card {
  const legacy = card as Card & { hold?: import('#pauses/model.ts').Pause }

  if (!legacy.hold) {
    return card
  }

  const migrated = {
    ...legacy,
    pause: card.pause ?? legacy.hold,
  }
  delete migrated.hold

  return migrated
}

function define({
  target,
  key,
  value,
}: {
  target: Record<string, unknown>
  key: string
  value: unknown
}): void {
  Object.defineProperty(
    target,
    key,
    {
      value,
      configurable: true,
      enumerable: true,
      writable: true,
    },
  )
}

function arrayStep({
  key,
  index,
  length,
}: {
  key: unknown
  index: number
  length: number
}): boolean {
  return Number.isSafeInteger(key) && (key as number) >= 0 && index > 0 && index < length - 1
}

export function reduceNative({
  state = {},
  entry,
}: {
  state?: NativeState
  entry: LogEntry
  id: string
}): NativeState {
  const fact = entry as NativeFact & { n: number }

  const copied = new WeakSet<object>()

  const copy = <Value extends object>({ value }: { value: Value }): Value => {
    const branch = (Array.isArray(value) ? value.slice() : { ...value }) as Value
    copied.add(branch)

    return branch
  }

  let next = copy({ value: state as Record<string, unknown> })

  if (fact.change !== undefined && !Array.isArray(fact.change)) {
    throw new TitanError({
      code: 'INVALID_EVENT',
      message: 'native changes must be an array',
    })
  }

  for (const change of fact.change ?? []) {
    if (!change || !Array.isArray(change.path) || change.path.length > MAX_PATH_DEPTH
      || !change.path.every((
        key,
        index,
      ) => typeof key === 'string' || arrayStep({
        key,
        index,
        length: change.path.length,
      }))) {
      throw new TitanError({
        code: 'INVALID_EVENT',
        message: 'invalid native change path',
      })
    }

    if (!change.path.length) {
      const replacement = record({ value: change.value })

      if (!replacement || change.remove) {
        throw new TitanError({
          code: 'INVALID_EVENT',
          message: 'native state must be an object',
        })
      }

      next = structuredClone(replacement)
      continue
    }

    let parent = next

    for (const [
      index,
      key,
    ] of change.path.slice(
        0,
        -1,
      ).entries()) {
      const current = Object.hasOwn(
        parent,
        key,
      ) ? parent[key] : undefined
      const intoItem = typeof change.path[index + 1] === 'number'
      let child: object | undefined = record({ value: current })

      if (intoItem) {
        child = Array.isArray(current) ? current : undefined
      }

      if (!child) {
        if (intoItem || typeof key === 'number') {
          throw new TitanError({
            code: 'INVALID_EVENT',
            message: 'native change into a missing array item',
          })
        }

        child = copy({ value: {} })
      } else if (!copied.has(child)) {
        child = copy({ value: child })
      }

      define({
        target: parent,
        key: String(key),
        value: child,
      })

      parent = child as Record<string, unknown>
    }

    const key = change.path.at(-1) as string

    if (change.splice) {
      const array = parent[key]
      const splice = change.splice

      if (!Array.isArray(array) || !Number.isInteger(splice.at) || !Number.isInteger(splice.remove)
        || splice.at < 0 || splice.remove < 0 || splice.at + splice.remove > array.length
        || !Array.isArray(splice.values)) {
        throw new TitanError({
          code: 'INVALID_EVENT',
          message: 'invalid native array change',
        })
      }

      const spliced = copy({ value: array })
      spliced.splice(
        splice.at,
        splice.remove,
        ...structuredClone(splice.values),
      )
      define({
        target: parent,
        key,
        value: spliced,
      })
      continue
    }

    if (change.remove) {
      delete parent[key]
    } else {
      define({
        target: parent,
        key,
        value: structuredClone(change.value),
      })
    }
  }

  const value = next as NativeState

  if (fact.inscribe) {
    if (typeof fact.inscribe.key !== 'string'
      || ![
        'started',
        'finished',
        'failed',
      ].includes(fact.inscribe.phase)
      || !Number.isSafeInteger(fact.inscribe.acknowledged) || fact.inscribe.acknowledged < 1) {
      throw new TitanError({
        code: 'INVALID_EVENT',
        message: 'invalid native inscribe decision',
      })
    }

    value.inscriptions = [
      ...value.inscriptions ?? [],
      {
        id: fact.id,
        at: fact.at,
        ...fact.inscribe,
      },
    ]
  }

  if (fact.event?.undoes) {
    value.undone = copy({ value: value.undone ?? {} })
    define({
      target: value.undone,
      key: fact.event.undoes,
      value: fact.id,
    })
  }

  if (fact.receipt) {
    if (typeof fact.receipt.id !== 'string' || typeof fact.receipt.digest !== 'string'
      || !record({ value: fact.receipt.value })) {
      throw new TitanError({
        code: 'INVALID_EVENT',
        message: 'invalid native command receipt',
      })
    }

    value.receipts = copy({ value: value.receipts ?? {} })
    define({
      target: value.receipts,
      key: fact.receipt.id,
      value: {
        digest: fact.receipt.digest,
        value: fact.receipt.value,
      },
    })
  }

  if (fact.t === 'moved') {
    if (typeof fact.from !== 'string' || typeof fact.to !== 'string') {
      throw new TitanError({
        code: 'INVALID_EVENT',
        message: 'native move needs both Titans',
      })
    }

    const move: NonNullable<NativeState['moves']>[number] = {
      id: fact.id,
      n: entry.n,
      at: fact.at,
      from: fact.from,
      to: fact.to,
    }

    if (typeof fact.key === 'string') {
      move.key = fact.key
    }

    value.moves = [
      ...value.moves ?? [],
      move,
    ]
  }

  return value
}

export const nativeId = ({
  scope,
  id,
}: {
  scope: string
  id: string
}): string => `${scope}\0${id}`

export const nativeEventId = ({ key }: { key: string }): string => key.slice(key.indexOf('\0') + 1)

const STATE_FIELDS = new Set([
  'fields',
  'card',
  'sessions',
  'undone',
  'moves',
  'inscriptions',
  'status',
  'receipts',
])
const SEQUENCE_FIELDS = new Set([
  'seq',
  'createdSeq',
  'updatedSeq',
  'sentSeq',
  'turnEndedSeq',
  'turnFinishedSeq',
  'throughSeq',
  'afterSeq',
  'finishedThrough',
  'steeringGeneration',
  'stateSeq',
  'titanHandledSeq',
])
const HELPER_SEQUENCE_FIELDS = new Set([
  'delivered',
  'seqs',
])
const GENERATION_PARENTS = new Set([
  'claim',
  'queuedFor',
])
const THROUGH_PARENTS = new Set([
  'data',
  'historyMilestones',
  'titanOperation',
  'titanAgentChange',
  'receipt',
  'value',
])
const AFTER_PARENTS = new Set([
  'historyMilestones',
  'titanContext',
  'titanStatus',
  'titanOperation',
  'titanAgentChange',
])

export function nativeReferences({
  value,
  ids,
  restore = false,
  references = true,
  kind = 'state',
}: {
  value: unknown
  ids: NativePositions
  restore?: boolean
  references?: boolean
  kind?: 'state' | 'card' | 'event' | 'inscribe' | 'receipt'
}): unknown {
  const convert = ({
    value,
    path = [],
    owner,
    enabled = references,
  }: {
    value: unknown
    path?: string[]
    owner?: Record<string, unknown>
    enabled?: boolean
  }): unknown => {
    const key = path.at(-1) ?? ''
    const parent = path.at(-2) ?? ''
    const unknownRoot = kind === 'state' && path.length === 1 && !STATE_FIELDS.has(key)
    const permissionPayload = (key === 'input' || key === 'values') && typeof owner?.tool === 'string'
      && typeof owner.session === 'string' && typeof owner.status === 'string'
    const internal = enabled && !unknownRoot && !permissionPayload
    const fields = record({ value })
    const sequence = SEQUENCE_FIELDS.has(key) || (key === 'generation' && GENERATION_PARENTS.has(parent))
      || (kind === 'state' && path[0] === 'fields' && path[1] === 'helper' && HELPER_SEQUENCE_FIELDS.has(key))
      || (key === 'through' && THROUGH_PARENTS.has(parent))
      || (key === 'after' && (AFTER_PARENTS.has(parent)
        || (kind === 'event' && path.length === 2 && parent === 'data'
          && owner?.kind === 'compaction' && typeof owner.id === 'string')))

    if (restore && internal && (sequence || key === 'through' || key === 'after')
      && typeof fields?.native === 'string' && Object.keys(fields).length === 1) {
      return ids.get(fields.native) ?? 0
    }

    if (!restore && internal && sequence && typeof value === 'number' && value > 0) {
      const found = ids.newestIdAt({ position: value })

      return found ? { native: found } : 0
    }

    if (Array.isArray(value)) {
      return value.map(item => convert({
        value: item,
        path,
        enabled: internal,
      }))
    }

    const prototype = fields && Object.getPrototypeOf(fields)
    const plain = prototype === Object.prototype || prototype === null

    if (fields && (!plain || Object.getOwnPropertySymbols(fields).length > 0)) {
      throw new TitanError({
        code: 'INVALID_EVENT',
        message: 'native decision values must be plain objects',
      })
    }

    return fields ? Object.fromEntries(Object.entries(fields).filter(([
      , item,
    ]) => item !== undefined)
      .map(([
        field,
        item,
      ]) => [
        field,
        convert({
          value: item,
          path: [
            ...path,
            field,
          ],
          owner: fields,
          enabled: internal,
        }),
      ])) : value
  }

  return convert({ value })
}

export const nativeJson = <Value>({ value }: { value: Value }): Value => plainJson({
  value: nativeReferences({
    value,
    ids: new NativePositions(),
    references: false,
  }) as Value,
})

const sessionIn = ({
  state,
  session,
  task,
}: {
  state: TitanState
  session: AgentSession
  task?: string
}): boolean => {
  const owner = session.taskId ?? session.originCardId

  return task === undefined ? owner === TITAN_CARD || !state.cards[owner] : owner === task
}

export function projectNative({
  state,
  omitSameAs,
  task,
  ids = new NativePositions({ entries: Object.entries(state.eventIds) }),
}: {
  state: TitanState
  omitSameAs?: TitanState
  task?: string
  ids?: NativePositions
}): NativeState {
  const id = task ?? TITAN_CARD
  const card = state.cards[id]
  const sameSession = ({
    key,
    session,
  }: {
    key: string
    session: AgentSession
  }): boolean => omitSameAs !== undefined && omitSameAs.sessions?.[key] === session && sessionIn({
    state: omitSameAs,
    session,
    task,
  })
  const sessions = Object.fromEntries(Object.entries(state.sessions ?? {}).filter(([
    key,
    session,
  ]) => sessionIn({
    state,
    session,
    task,
  }) && !sameSession({
    key,
    session,
  })))
  const projected: NativeState = { sessions }

  if (card && card !== omitSameAs?.cards[id]) {
    projected.card = card
  }

  if (task === undefined) {
    const fields = Object.entries(state).filter(([
      key,
      value,
    ]) => !METADATA.has(key) && !(omitSameAs && omitSameAs[key as keyof TitanState] === value))
    projected.fields = Object.fromEntries(fields)
  }

  return nativeReferences({
    value: projected,
    ids,
  }) as NativeState
}

function factType({ event }: { event: TitanEvent }): string {
  switch (event.type) {
    case 'task.created': return 'created'
    case 'task.brief': return 'brief'
    case 'task.session':
    case 'task.launched': return 'agent'
    case 'card.replied':
    case 'titan.message': return 'say'
    case 'task.worker-line': return 'worker'
    case 'card.linked': return 'link'
    case 'card.outcome': return 'outcome'
    case 'task.held': return 'hold'
    case 'task.released': return 'release'
    case 'task.queue': return 'queue'
    case 'titan.configured': return 'config'
    case 'titan.project': return 'project'
    case 'titan.view': return 'layout'
    case 'session.observed': return 'activity'
    default: return event.type.replace(
      /^(task|card|titan)\./,
      '',
    )
  }
}

export function author({ actor }: { actor: string }): LogFact['by'] {
  if (actor.startsWith('worker:')) {
    return 'worker'
  }

  if (actor === 'titan') {
    return 'titan'
  }

  return actor === 'owner' || actor === 'cli' || actor === 'web' ? 'owner' : 'daemon'
}

export function nativeInscribe({
  event,
  ids,
  basis,
  beforeSeq,
}: {
  event: Extract<TitanEvent, { type: 'titan.operation' }>
  ids: NativePositions
  basis: NativeState
  beforeSeq: number
}): NativeFact {
  const previous = basis.inscriptions?.findLast(item => item.key === event.data.id)
  const boundary = event.data.through === beforeSeq ? event.seq : event.data.through

  return {
    t: 'memory',
    id: event.id,
    at: event.at,
    by: author({ actor: event.actor }),
    inscribe: nativeReferences({
      kind: 'inscribe',
      ids,
      value: {
        actor: event.actor,
        seq: event.seq,
        acknowledged: event.seq,
        key: event.data.id,
        phase: event.data.state,
        throughSeq: previous?.throughSeq ?? boundary,
        afterSeq: event.data.after ?? previous?.afterSeq,
        since: event.data.historySince ?? previous?.since,
        parent: event.data.parent ?? previous?.parent,
        blocking: event.data.blocking ?? previous?.blocking,
        error: event.data.error,
        notices: event.notices,
      },
    }) as NativeFact['inscribe'],
  }
}

export function nativeSessionSource({
  session,
  previous,
  event,
}: {
  session: AgentSession
  previous?: AgentSession
  event: TitanEvent
}): NativeFact | undefined {
  const agent = nativeJson({ value: session.agent })

  if (agent.host === 'othrys' || !agent.transcriptPath || isDeepStrictEqual(
    previous?.agent,
    agent,
  )) {
    return undefined
  }

  const saved: AgentSession = previous ? {
    ...previous,
    agent,
  } : {
    id: session.id,
    agent,
    originCardId: session.originCardId,
    taskId: session.taskId,
    attention: [],
    sourceRefs: [],
    launch: {
      via: 'hooks',
      at: event.at,
      folder: agent.cwd,
      harness: agent.provider,
    },
  }

  return {
    t: 'config',
    id: `native-source:${event.id}:${session.id}`,
    at: event.at,
    by: author({ actor: event.actor }),
    change: nativeChanges({
      before: previous,
      after: nativeJson({ value: saved }),
      path: [
        'sessions',
        session.id,
      ],
    }),
  }
}

export function nativeDecision({
  event,
  ids,
}: {
  event: TitanEvent
  ids: NativePositions
}): NativeFact['event'] {
  const decision = Object.fromEntries(Object.entries(event).filter(([key]) => ![
    'seq',
    'id',
    'at',
  ].includes(key)))

  return nativeReferences({
    kind: 'event',
    value: decision,
    ids,
  }) as NativeFact['event']
}

export function nativeFact({
  event,
  before,
  after,
  task,
  ids,
  basis,
}: {
  event: TitanEvent
  before: TitanState
  after: TitanState
  task?: string
  ids?: NativePositions
  basis?: NativeState
}): NativeFact {
  return {
    at: event.at,
    by: author({ actor: event.actor }),
    t: factType({ event }),
    id: event.id,
    event: nativeDecision({
      event,
      ids: ids ?? new NativePositions({ entries: Object.entries(after.eventIds) }),
    }),
    change: nativeDecisionChanges({
      before: projectNative({
        state: before,
        omitSameAs: after,
        task,
        ids,
      }),
      after: projectNative({
        state: after,
        omitSameAs: before,
        task,
        ids,
      }),
      basis: basis ?? projectNative({
        state: before,
        omitSameAs: after,
        task,
        ids,
      }),
    }),
  }
}

export function nativeEvent({
  entry,
  ids,
  scope,
}: {
  entry: LogEntry
  ids: NativePositions
  scope: string
}): TitanEvent | undefined {
  const fact = entry as NativeFact

  return fact.event ? {
    ...nativeReferences({
      kind: 'event',
      value: fact.event,
      ids,
      restore: true,
    }) as TitanEvent,
    id: entry.id,
    at: entry.at,
    seq: ids.get(nativeId({
      scope,
      id: entry.id,
    })) ?? 0,
  } : undefined
}

export function assembleNative({
  titan,
  tasks,
  positions = new Map(),
}: {
  titan?: NativeState
  tasks: Iterable<[string, NativeState]>
  positions?: ReadonlyMap<string, number>
}): TitanState {
  const state = {
    ...emptyTitan(),
    ...titan?.fields,
  }

  if (titan?.card) {
    state.cards[TITAN_CARD] = titan.card
    state.keys[TITAN_CARD] = TITAN_CARD
  }

  state.sessions = { ...titan?.sessions }
  state.undone = { ...titan?.undone }

  for (const inscription of titan?.inscriptions ?? []) {
    const event: Extract<TitanEvent, { type: 'titan.operation' }> = {
      v: 1,
      id: inscription.id,
      seq: inscription.seq,
      at: inscription.at,
      actor: inscription.actor,
      cardId: TITAN_CARD,
      type: 'titan.operation',
      data: {
        id: inscription.key,
        kind: 'inscribe',
        state: inscription.phase,
        through: inscription.throughSeq,
        after: inscription.afterSeq,
        historySince: inscription.since,
        parent: inscription.parent,
        blocking: inscription.blocking,
        error: inscription.error,
      },
      notices: inscription.notices,
    }
    applyHistory({
      state,
      event,
    })
    applyTitan({
      state,
      event,
    })
    const milestone = state.historyMilestones?.find(item => item.id === inscription.key)
    const receipt = milestone?.receipts?.at(-1)

    if (receipt?.id === inscription.id) {
      receipt.seq = inscription.acknowledged
    }
  }

  for (const [
    id,
    value,
  ] of tasks) {
    if (value.card) {
      state.cards[id] = value.card
      define({
        target: state.keys,
        key: value.card.key,
        value: id,
      })
      state.seq = Math.max(
        state.seq,
        value.card.updatedSeq,
      )
    }

    Object.assign(
      state.sessions,
      value.sessions,
    )
    Object.assign(
      state.undone,
      value.undone,
    )
  }

  for (const [
    key,
    seq,
  ] of positions) {
    recordEventId({
      state,
      id: nativeEventId({ key }),
      seq,
    })
    state.seq = Math.max(
      state.seq,
      seq,
    )
  }

  for (const card of Object.values(state.cards)) {
    state.cards[card.id] = currentPauseCard({ card })
  }

  return state
}
