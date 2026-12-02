import type { TitanEvent } from '#app/model.ts'
import type { ThreadEntry, ThreadPage } from './transcripts-read.ts'

interface ItemChanges<Value> {
  // New ids before every kept one, such as an older page read back.
  prepend: Value[]
  upsert: Value[]
  remove: string[]
  // Every id in its new order, sent only when kept rows moved.
  order?: string[]
}

type Conversation = NonNullable<ThreadPage['conversation']>
type RecordChanges<Value> = Record<string, Value | null>
type ThreadIdentity = Pick<ThreadPage, 'card' | 'session' | 'epoch' | 'stream'>

export interface ThreadDelta {
  base: number
  page: Omit<ThreadPage, 'entries' | 'actions' | 'conversation'>
  entries: ItemChanges<ThreadEntry>
  actions: ItemChanges<TitanEvent> | null
  conversation: {
    through: number
    entries: ItemChanges<ThreadEntry>
    folds: RecordChanges<Conversation['folds'][string]>
    timings: RecordChanges<Conversation['timings'][string]>
    trailing: RecordChanges<ThreadEntry[]>
  } | null
}

// Keeps the existing order, puts prepended ids first and appends other new ids without sorting, so the server and
// the page build the same list; a delta whose rows moved carries their order instead.
function applyItems<Value extends { id: string }>({
  before,
  changes,
}: {
  before: Value[]
  changes: ItemChanges<Value>
}): Value[] {
  const unchanged = !changes.prepend.length && !changes.upsert.length && !changes.remove.length

  if (unchanged && !changes.order) {
    return before
  }

  const removed = new Set(changes.remove)
  const entries = new Map(before.filter(entry => !removed.has(entry.id)).map(entry => [
    entry.id,
    entry,
  ]))

  for (const entry of changes.upsert) {
    entries.set(
      entry.id,
      entry,
    )
  }

  if (changes.order) {
    const rows = new Map([
      ...changes.prepend.map(entry => [
        entry.id,
        entry,
      ] as const),
      ...entries,
    ])

    return changes.order.map(id => rows.get(id)!)
  }

  return [
    ...changes.prepend,
    ...entries.values(),
  ]
}

function changedItems<Value extends { id: string }>({
  before,
  after,
}: {
  before: Value[]
  after: Value[]
}): ItemChanges<Value> {
  const saved = new Map(before.map(entry => [
    entry.id,
    entry,
  ]))
  const current = new Set(after.map(entry => entry.id))
  // New rows ahead of the first row the page already holds go first; a held row that moved ahead of it needs order.
  const held = before.find(entry => current.has(entry.id))
  const heldAt = held ? after.findIndex(entry => entry.id === held.id) : 0
  const prepend = after.slice(
    0,
    heldAt,
  ).filter(entry => !saved.has(entry.id))
  const prepended = new Set(prepend.map(entry => entry.id))
  const changes = {
    prepend,
    upsert: after.filter(entry => !prepended.has(entry.id)
      && JSON.stringify(entry) !== JSON.stringify(saved.get(entry.id))),
    remove: before.filter(entry => !current.has(entry.id)).map(entry => entry.id),
  }
  const applied = applyItems({
    before,
    changes,
  })
  const sameOrder = applied.length === after.length && applied.every((
    entry,
    index,
  ) => entry.id === after[index].id)

  return sameOrder ? changes : {
    ...changes,
    order: after.map(entry => entry.id),
  }
}

function changedRecord<Value>({
  before,
  after,
}: {
  before: Record<string, Value>
  after: Record<string, Value>
}): RecordChanges<Value> {
  const changes = new Map<string, Value | null>()

  for (const key of Object.keys(before)) {
    if (!Object.hasOwn(
      after,
      key,
    )) {
      changes.set(
        key,
        null,
      )
    }
  }

  for (const [
    key,
    value,
  ] of Object.entries(after)) {
    if (JSON.stringify(value) !== JSON.stringify(before[key])) {
      changes.set(
        key,
        value,
      )
    }
  }

  return Object.fromEntries(changes)
}

function applyRecord<Value>({
  before,
  changes,
}: {
  before: Record<string, Value>
  changes: RecordChanges<Value>
}): Record<string, Value> {
  if (!Object.keys(changes).length) {
    return before
  }

  const result = new Map(Object.entries(before))

  for (const [
    key,
    value,
  ] of Object.entries(changes)) {
    if (value === null) {
      result.delete(key)
    } else {
      result.set(
        key,
        value,
      )
    }
  }

  return Object.fromEntries(result)
}

function sameThread({
  before,
  page,
}: {
  before: ThreadIdentity
  page: ThreadIdentity
}) {
  return before.card === page.card && before.session === page.session
    && before.epoch === page.epoch && before.stream === page.stream
}

export function threadDelta({
  before,
  after,
}: {
  before: ThreadPage | undefined
  after: ThreadPage
}): ThreadDelta | undefined {
  if (!before?.stream || before.version === undefined || !sameThread({
    before,
    page: after,
  })) {
    return undefined
  }

  const {
    entries,
    actions,
    conversation,
    ...page
  } = after
  const changed = changedItems({
    before: before.entries,
    after: entries,
  })
  const changedActions = actions && changedItems({
    before: before.actions ?? [],
    after: actions,
  })
  const changedConversation = conversation && changedItems({
    before: before.conversation?.entries ?? [],
    after: conversation.entries,
  })

  return {
    base: before.version,
    page,
    entries: changed,
    actions: changedActions ?? null,
    conversation: conversation && changedConversation ? {
      through: conversation.through,
      entries: changedConversation,
      folds: changedRecord({
        before: before.conversation?.folds ?? {},
        after: conversation.folds,
      }),
      timings: changedRecord({
        before: before.conversation?.timings ?? {},
        after: conversation.timings,
      }),
      trailing: changedRecord({
        before: before.conversation?.trailing ?? {},
        after: conversation.trailing,
      }),
    } : null,
  }
}

export function receivedThread({
  before,
  latest,
}: {
  before: ThreadPage | null
  latest: ThreadPage
}): ThreadPage {
  if (!before || !sameThread({
    before,
    page: latest,
  })) {
    return latest
  }

  return (before.version ?? 0) > (latest.version ?? 0) ? before : latest
}

export function applyThreadDelta({
  before,
  delta,
}: {
  before: ThreadPage | null
  delta: ThreadDelta
}): ThreadPage | null {
  if (!before || !sameThread({
    before,
    page: delta.page,
  })) {
    return null
  }

  const alreadyApplied = before.version !== undefined && delta.page.version !== undefined
    && before.version >= delta.page.version

  if (alreadyApplied) {
    return before
  }

  const continuesBase = before.version === delta.base && delta.page.version === delta.base + 1

  if (!continuesBase) {
    return null
  }

  const page: ThreadPage = {
    ...delta.page,
    entries: applyItems({
      before: before.entries,
      changes: delta.entries,
    }),
  }

  if (delta.actions) {
    page.actions = applyItems({
      before: before.actions ?? [],
      changes: delta.actions,
    })
  }

  if (delta.conversation) {
    const old = before.conversation
    page.conversation = {
      through: delta.conversation.through,
      entries: applyItems({
        before: old?.entries ?? [],
        changes: delta.conversation.entries,
      }),
      folds: applyRecord({
        before: old?.folds ?? {},
        changes: delta.conversation.folds,
      }),
      timings: applyRecord({
        before: old?.timings ?? {},
        changes: delta.conversation.timings,
      }),
      trailing: applyRecord({
        before: old?.trailing ?? {},
        changes: delta.conversation.trailing,
      }),
    }
  }

  return page
}
