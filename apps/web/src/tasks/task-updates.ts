import type { Card } from '#tasks/model.ts'
import { relevantUpdate, type TaskEvent, type TaskUpdate } from '#tasks/updates.ts'
import { mentionId, TASK_MENTION } from '#titan/mentions.ts'

const OWN_CHIP = new RegExp(`^${TASK_MENTION.source}\\s*`)

// The card already names its task, so its own chip would only repeat the title.
const withoutOwnChip = ({
  text,
  cardId,
}: {
  text: string
  cardId: string
}) => {
  const lead = OWN_CHIP.exec(text)

  return lead && mentionId({ href: lead[2]! }) === cardId ? text.slice(lead[0].length) : text
}

export function taskTimeline({
  card,
  events,
}: {
  card: Card
  events: TaskEvent[]
}): TaskUpdate[] {
  const updates = new Map<string, TaskUpdate>()
  let latestStatusOrMove = ''

  for (const event of events.toSorted((
    a,
    b,
  ) => a.seq - b.seq)) {
    const row = relevantUpdate({
      event,
    })

    if (!row) {
      continue
    }

    const update: TaskUpdate = {
      id: event.id,
      at: event.at,
      seq: event.seq,
      ...row,
    }

    if (row.kind === 'ask') {
      update.note = withoutOwnChip({
        text: update.note,
        cardId: card.id,
      })
    }

    if (event.type === 'card.moved' && latestStatusOrMove && update.note.endsWith(latestStatusOrMove)) {
      update.note = ''
    }

    if (update.note && (row.kind === 'status' || event.type === 'card.moved')) {
      latestStatusOrMove = update.note
    }

    updates.set(
      update.id,
      update,
    )
  }

  return closings({ updates: [...updates.values()] }).sort((
    a,
    b,
  ) =>
    b.at.localeCompare(a.at) || (b.seq ?? 0) - (a.seq ?? 0))
}

// Closing a task records a move, an outcome and a status at the same moment: one Done row.
function closings({ updates }: { updates: TaskUpdate[] }): TaskUpdate[] {
  const kept = new Map<string, TaskUpdate>()
  const rest: TaskUpdate[] = []

  for (const update of updates) {
    const prior = update.kind === 'done' ? kept.get(update.at) : undefined

    if (update.kind !== 'done') {
      rest.push(update)
    } else if (!prior) {
      kept.set(
        update.at,
        { ...update },
      )
    } else {
      prior.state = 'Done'
      prior.note ||= update.note
    }
  }

  return [
    ...rest,
    ...kept.values(),
  ]
}

type UpdateGroupType = 'single' | 'workers' | 'changes' | 'moment' | 'exchange'

export interface UpdateGroup {
  type: UpdateGroupType
  // Oldest first, whichever way the list reads.
  updates: TaskUpdate[]
}

const EXCHANGE_MS = 10 * 60_000

const spoken = ({ update }: { update?: TaskUpdate }) => update?.kind === 'ask' || update?.kind === 'titan' || update?.kind === 'told' || update?.kind === 'report'

const bookkeeping = ({ update }: { update?: TaskUpdate }) => update?.kind === 'renamed'
  || (update?.kind === 'moved' && !update.note)
  || (update?.kind === 'plain' && update.state === 'Brief updated')

// A group of one shows as its entry: only two or more related entries fold.
export function groupUpdates({ updates }: { updates: TaskUpdate[] }): UpdateGroup[] {
  const groups: UpdateGroup[] = []

  for (const update of updates) {
    const last = groups.at(-1)
    const prev = last?.updates.at(-1)

    if (update.kind === 'status') {
      if (last?.type === 'workers') {
        last.updates.push(update)
      } else {
        groups.push({
          type: 'workers',
          updates: [update],
        })
      }
    } else if (last && prev?.at === update.at && !spoken({ update }) && !spoken({ update: prev })
      && [
        'single',
        'moment',
      ].includes(last.type)) {
      last.updates.push(update)
      last.type = 'moment'
    } else if ((update.kind === 'titan' || update.kind === 'told') && last?.type === 'single' && prev?.kind === 'ask'
      && Date.parse(update.at) - Date.parse(prev.at) <= EXCHANGE_MS) {
      last.type = 'exchange'
      last.updates.push(update)
    } else if (bookkeeping({ update }) && (last?.type === 'changes' || (last?.type === 'single' && bookkeeping({ update: prev })))) {
      last.type = 'changes'
      last.updates.push(update)
    } else {
      groups.push({
        type: 'single',
        updates: [update],
      })
    }
  }

  return groups.map(group => group.updates.length === 1 ? {
    type: 'single',
    updates: group.updates,
  } : group)
}

interface UpdateLayout {
  signature: string
  groups: {
    id: string
    ids: string[]
    folded: boolean
  }[]
  open: Set<string>
}

export function updateLayout({
  groups,
  previous,
}: {
  groups: UpdateGroup[]
  previous?: UpdateLayout
}): UpdateLayout {
  const layout = groups.map(group => ({
    id: group.updates[0]!.id,
    ids: group.updates.map(update => update.id),
    folded: group.type === 'workers' || group.type === 'changes',
  }))
  const signature = JSON.stringify(layout)

  if (previous?.signature === signature) {
    return previous
  }

  const visible = new Set(previous?.groups.flatMap(group =>
    !group.folded || previous.open.has(group.id) ? group.ids : []) ?? [])

  return {
    signature,
    groups: layout,
    open: new Set(layout.filter(group => group.folded
      && (previous?.open.has(group.id) || group.ids.some(id => visible.has(id))))
      .map(group => group.id)),
  }
}
