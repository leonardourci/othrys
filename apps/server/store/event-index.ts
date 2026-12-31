import type { TitanEvent } from './model.ts'
import type { LogEntry } from './log.ts'
import { taskMentions } from '#chat/mentions.ts'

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

export interface IndexedEvent {
  head: TitanEvent
  entry: LogEntry
  scope: string
  departure: boolean
  precedence: number
}

type EventOf<Item> = ({ item }: { item: Item }) => TitanEvent

const selectedCards = ({ selection }: { selection: EventSelection }): string[] | undefined =>
  selection.cardIds ?? (selection.cardId === undefined ? undefined : [selection.cardId])

function namedCards({ event }: { event: TitanEvent }): string[] {
  if (event.type === 'task.session') {
    return [
      event.cardId,
      event.data.before ?? '',
      event.data.after ?? '',
    ]
  }

  if (event.type === 'titan.message') {
    return [
      event.cardId,
      event.data.task ?? '',
      ...taskMentions({ text: event.data.text }).map(mention => mention.id),
    ]
  }

  return [event.cardId]
}

const mentions = ({
  event,
  card,
}: {
  event: TitanEvent
  card: string
}): boolean => event.type === 'titan.message'
  && (event.data.text.includes(card) || event.data.text.includes(encodeURIComponent(card)))

export function matches({
  event,
  selection,
}: {
  event: TitanEvent
  selection: EventSelection
}): boolean {
  if (event.seq <= (selection.after ?? 0)
    || (selection.before !== undefined && event.seq >= selection.before)) {
    return false
  }

  if ((selection.types && !selection.types.includes(event.type))
    || (selection.actor !== undefined && event.actor !== selection.actor)
    || (selection.atOrAfter !== undefined && event.at < selection.atOrAfter)
    || (selection.atOrBefore !== undefined && event.at > selection.atOrBefore)
    || (selection.ids && !selection.ids.includes(event.id))
    || (selection.seqs && !selection.seqs.includes(event.seq))) {
    return false
  }

  const cards = selectedCards({ selection })

  if (!cards) {
    return true
  }

  const named = namedCards({ event })

  return cards.some(card => named.includes(card) || mentions({
    event,
    card,
  }))
}

function firstIndex({
  length,
  reached,
}: {
  length: number
  reached({ at }: { at: number }): boolean
}): number {
  let low = 0
  let high = length

  while (low < high) {
    const middle = Math.floor((low + high) / 2)

    if (reached({ at: middle })) {
      high = middle
    } else {
      low = middle + 1
    }
  }

  return low
}

const firstIndexAtOrAfterSeq = <Item>({
  list,
  seq,
  eventOf,
}: {
  list: readonly Item[]
  seq: number
  eventOf: EventOf<Item>
}): number => firstIndex({
  length: list.length,
  reached: ({ at }) => eventOf({ item: list[at]! }).seq >= seq,
})

export function selectSortedEvents<Item>({
  list,
  selection,
  eventOf,
  accepts,
}: {
  list: readonly Item[]
  selection: EventSelection
  eventOf: EventOf<Item>
  accepts?: ({ item }: { item: Item }) => boolean
}): Item[] {
  const from = firstIndexAtOrAfterSeq({
    list,
    seq: Math.floor(selection.after ?? 0) + 1,
    eventOf,
  })
  const to = selection.before === undefined ? list.length : firstIndexAtOrAfterSeq({
    list,
    seq: selection.before,
    eventOf,
  })
  const limit = selection.limit ?? Infinity
  const found: Item[] = []
  const seqAt = ({ at }: { at: number }) => eventOf({ item: list[at]! }).seq

  const take = ({ at }: { at: number }) => {
    const item = list[at]!

    if (matches({
      event: eventOf({ item }),
      selection,
    }) && (accepts?.({ item }) ?? true)) {
      found.push(item)
    }
  }

  if (!selection.descending) {
    for (let at = from; at < to && found.length < limit; at += 1) {
      take({ at })
    }

    return found
  }

  for (let end = to; end > from && found.length < limit;) {
    let firstAtSequence = end - 1
    const sequence = seqAt({ at: firstAtSequence })

    while (firstAtSequence > from && seqAt({ at: firstAtSequence - 1 }) === sequence) {
      firstAtSequence -= 1
    }

    for (let at = firstAtSequence; at < end && found.length < limit; at += 1) {
      take({ at })
    }

    end = firstAtSequence
  }

  return found
}

const headOf = ({ item }: { item: IndexedEvent }) => item.head

class SortedRows {
  readonly rows: IndexedEvent[] = []
  private readonly latestTimeUpToRow: string[] = []
  private unsorted = false

  add({ row }: { row: IndexedEvent }): void {
    const last = this.rows.at(-1)
    this.unsorted ||= last !== undefined && last.head.seq > row.head.seq
    this.rows.push(row)
  }

  sorted(): IndexedEvent[] {
    if (this.unsorted) {
      this.rows.sort((
        a,
        b,
      ) => a.head.seq - b.head.seq)
      this.latestTimeUpToRow.length = 0
      this.unsorted = false
    }

    return this.rows
  }

  since({ time }: { time: string }): IndexedEvent[] {
    const rows = this.sorted()

    for (let at = this.latestTimeUpToRow.length; at < rows.length; at += 1) {
      const own = rows[at]!.head.at
      const before = this.latestTimeUpToRow[at - 1]
      this.latestTimeUpToRow.push(before !== undefined && before > own ? before : own)
    }

    return rows.slice(firstIndex({
      length: rows.length,
      reached: ({ at }) => this.latestTimeUpToRow[at]! >= time,
    }))
  }
}

export class EventIndex {
  readonly indexedEntryCounts = new Map<string, number>()
  rowsNumberedAhead: IndexedEvent[] = []
  revision = 0
  private readonly all = new SortedRows()
  private readonly byId = new Map<string, IndexedEvent | IndexedEvent[]>()
  private readonly lists = new Map<string, SortedRows>()
  private readonly messages: IndexedEvent[] = []
  private readonly mentioned = new Map<string, {
    checked: number
    rows: SortedRows
  }>()

  private list({ key }: { key: string }): SortedRows {
    const known = this.lists.get(key)

    if (known) {
      return known
    }

    const list = new SortedRows()
    this.lists.set(
      key,
      list,
    )

    return list
  }

  addFirstCopy({ row }: { row: IndexedEvent }): void {
    const { head } = row
    const known = this.byId.get(head.id)

    if (known) {
      const copies = Array.isArray(known) ? known : [known]
      const decisionAlreadyIndexed = copies.some(({ head: other }) =>
        other.type === head.type && other.cardId === head.cardId)

      if (decisionAlreadyIndexed) {
        return
      }

      copies.push(row)
      this.byId.set(
        head.id,
        copies,
      )
    } else {
      this.byId.set(
        head.id,
        row,
      )
    }

    this.all.add({ row })
    const keys = new Set([
      `type:${head.type}`,
      `actor:${head.actor}`,
      ...namedCards({ event: head }).map(card => `card:${card}`),
    ])

    for (const key of keys) {
      this.list({ key }).add({ row })
    }

    if (head.type === 'titan.message') {
      this.messages.push(row)
    }
  }

  progress({
    types,
    seq = Infinity,
  }: {
    types: string[]
    seq?: number
  }): {
    count: number
    through: number
  } {
    const lists = types.map(type => this.lists.get(`type:${type}`)?.sorted() ?? [])

    return {
      count: lists.reduce(
        (
          sum,
          list,
        ) => sum + firstIndexAtOrAfterSeq({
          list,
          seq: seq + 1,
          eventOf: headOf,
        }),
        0,
      ),
      through: Math.max(
        0,
        ...lists.map(list => list.at(-1)?.head.seq ?? 0),
      ),
    }
  }

  private mentionsOf({ card }: { card: string }): IndexedEvent[] {
    const known = this.mentioned.get(card) ?? {
      checked: 0,
      rows: new SortedRows(),
    }
    this.mentioned.set(
      card,
      known,
    )

    for (const row of this.messages.slice(known.checked)) {
      if (mentions({
        event: row.head,
        card,
      })) {
        known.rows.add({ row })
      }
    }

    known.checked = this.messages.length

    return known.rows.sorted()
  }

  private smallestCandidateGroup({ selection }: { selection: EventSelection }): IndexedEvent[][] {
    if (selection.ids) {
      return selection.ids.flatMap(id => {
        const known = this.byId.get(id)

        if (!known) {
          return []
        }

        const copies = Array.isArray(known) ? known : [known]

        return copies.map(row => [row])
      })
    }

    if (selection.seqs) {
      const all = this.all.sorted()

      return selection.seqs.map(seq => all.slice(
        firstIndexAtOrAfterSeq({
          list: all,
          seq,
          eventOf: headOf,
        }),
        firstIndexAtOrAfterSeq({
          list: all,
          seq: seq + 1,
          eventOf: headOf,
        }),
      ))
    }

    const { atOrAfter } = selection
    const inTime = ({ list }: { list: SortedRows }) =>
      atOrAfter === undefined ? list.sorted() : list.since({ time: atOrAfter })

    const keyed = ({ key }: { key: string }) => {
      const list = this.lists.get(key)

      return list ? inTime({ list }) : []
    }

    const cards = selectedCards({ selection })
    const groups = [
      cards?.flatMap(card => [
        keyed({ key: `card:${card}` }),
        this.mentionsOf({ card }),
      ]),
      selection.types?.map(type => keyed({ key: `type:${type}` })),
      selection.actor === undefined ? undefined : [keyed({ key: `actor:${selection.actor}` })],
    ].flatMap(group => group ? [group] : [])
    const size = ({ group }: { group: IndexedEvent[][] }) => group.reduce(
      (
        sum,
        list,
      ) => sum + list.length,
      0,
    )

    return groups.sort((
      a,
      b,
    ) => size({ group: a }) - size({ group: b }))[0] ?? [inTime({ list: this.all })]
  }

  select({ selection }: { selection: EventSelection }): IndexedEvent[] {
    const resolvedCopies = new Map<string, IndexedEvent>()

    const accepts = ({ item }: { item: IndexedEvent }): boolean => {
      const { id } = item.head
      const copies = this.byId.get(id)!

      if (!Array.isArray(copies)) {
        return true
      }

      let winner = resolvedCopies.get(id)

      if (!winner) {
        winner = item

        for (const copy of copies) {
          if (copy.precedence > winner.precedence && matches({
            event: copy.head,
            selection,
          })) {
            winner = copy
          }
        }

        resolvedCopies.set(
          id,
          winner,
        )
      }

      return winner === item
    }

    const found = this.smallestCandidateGroup({ selection }).flatMap(list => selectSortedEvents({
      list,
      selection,
      eventOf: headOf,
      accepts,
    }))
    const winners = new Set(found)

    return [...winners]
      .sort((
        a,
        b,
      ) => selection.descending ? b.head.seq - a.head.seq : a.head.seq - b.head.seq)
      .slice(
        0,
        selection.limit,
      )
  }
}
