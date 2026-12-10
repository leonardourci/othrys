import type { TitanEvent } from './model.ts'
import type { LogEntry } from '#store/log.ts'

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

// One saved event, filtered by what its log entry already says; only an answer's entries are converted.
export interface IndexedEvent {
  head: TitanEvent
  entry: LogEntry
  scope: string
  departure: boolean
}

type EventOf<Item> = ({ item }: { item: Item }) => TitanEvent

const selectedCards = ({ selection }: { selection: EventSelection }): string[] | undefined =>
  selection.cardIds ?? (selection.cardId === undefined ? undefined : [selection.cardId])

// The cards an event names in its fields; a Titan message also counts for a card its text mentions.
function namedCards({ event }: { event: TitanEvent }): (string | null | undefined)[] {
  if (event.type === 'task.session') {
    return [
      event.cardId,
      event.data.before,
      event.data.after,
    ]
  }

  if (event.type === 'titan.message') {
    return [
      event.cardId,
      event.data.task,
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

// The first position of a list sorted by seq whose seq is at least the one asked for.
function lowerBound<Item>({
  list,
  seq,
  eventOf,
}: {
  list: readonly Item[]
  seq: number
  eventOf: EventOf<Item>
}): number {
  let low = 0
  let high = list.length

  while (low < high) {
    const middle = Math.floor((low + high) / 2)

    if (eventOf({ item: list[middle]! }).seq < seq) {
      low = middle + 1
    } else {
      high = middle
    }
  }

  return low
}

// Matches of a list sorted by seq: it starts at the selection's bounds and stops at its limit.
export function walk<Item>({
  list,
  selection,
  eventOf,
}: {
  list: readonly Item[]
  selection: EventSelection
  eventOf: EventOf<Item>
}): Item[] {
  const from = lowerBound({
    list,
    seq: (selection.after ?? 0) + 1,
    eventOf,
  })
  const to = selection.before === undefined ? list.length : lowerBound({
    list,
    seq: selection.before,
    eventOf,
  })
  const limit = selection.limit ?? Infinity
  const found: Item[] = []

  for (let offset = 0; offset < to - from && found.length < limit; offset += 1) {
    const item = list[selection.descending ? to - 1 - offset : from + offset]!

    if (matches({
      event: eventOf({ item }),
      selection,
    })) {
      found.push(item)
    }
  }

  return found
}

const headOf = ({ item }: { item: IndexedEvent }) => item.head

class SortedRows {
  readonly rows: IndexedEvent[] = []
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
      this.unsorted = false
    }

    return this.rows
  }
}

export class EventIndex {
  // How many entries of each log are indexed.
  readonly read = new Map<string, number>()
  // Rows numbered before the Titan state knew their id: a commit still being written.
  unsettled: IndexedEvent[] = []
  revision = 0
  private readonly all = new SortedRows()
  private readonly byId = new Map<string, IndexedEvent>()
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

  // The first copy of an id wins: a decision is saved in the log of every task it changed.
  add({ row }: { row: IndexedEvent }): void {
    const { head } = row

    if (this.byId.has(head.id)) {
      return
    }

    this.byId.set(
      head.id,
      row,
    )
    this.all.add({ row })
    const keys = new Set([
      `type:${head.type}`,
      `actor:${head.actor}`,
      ...namedCards({ event: head }).flatMap(card => card ? [`card:${card}`] : []),
    ])

    for (const key of keys) {
      this.list({ key }).add({ row })
    }

    if (head.type === 'titan.message') {
      this.messages.push(row)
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

  // The smallest set of sorted lists that holds every match.
  private candidates({ selection }: { selection: EventSelection }): IndexedEvent[][] {
    if (selection.ids) {
      return selection.ids.flatMap(id => {
        const row = this.byId.get(id)

        return row ? [[row]] : []
      })
    }

    const all = this.all.sorted()

    if (selection.seqs) {
      return selection.seqs.map(seq => all.slice(
        lowerBound({
          list: all,
          seq,
          eventOf: headOf,
        }),
        lowerBound({
          list: all,
          seq: seq + 1,
          eventOf: headOf,
        }),
      ))
    }

    const keyed = ({ key }: { key: string }) => this.lists.get(key)?.sorted() ?? []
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
    ) => size({ group: a }) - size({ group: b }))[0] ?? [all]
  }

  select({ selection }: { selection: EventSelection }): IndexedEvent[] {
    const found = this.candidates({ selection }).flatMap(list => walk({
      list,
      selection,
      eventOf: headOf,
    }))

    return [...new Set(found)]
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
