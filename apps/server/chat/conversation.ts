import type { TitanEvent } from '#store/model.ts'
import type { TitanMessage } from '#titan/model.ts'
import type { ThreadEntry, ThreadPage } from './transcripts-read.ts'
import { titanMessages, ownMessage, withoutQuietLine, milestoneLabels } from './chat-messages.ts'
import { foldTurns, type Turn } from './turn-folds.ts'
import { relevantUpdate, type TaskUpdate } from '#tasks/updates.ts'
import { sendOrder, threadEntryOrder } from './thread-order.ts'

interface TaskActions {
  task: string
  title: string
  updates: TaskUpdate[]
}

export interface TurnActions {
  tasks: TaskActions[]
  notes: ThreadEntry[]
}

// The owner's messages among the entries, in the order they were sent.
function ownerMessagesInSendOrder({
  messages,
  entries,
}: {
  messages: TitanMessage[]
  entries: ThreadEntry[]
}) {
  const inSendOrder = messages.toSorted((
    first,
    second,
  ) => sendOrder({
    first,
    second,
  }))
  const sent = new Map(inSendOrder.map((
    message,
    index,
  ) => [
    message.id,
    index,
  ]))

  return entries.flatMap(entry => {
    const index = sent.get(entry.reference ?? '')

    return ownMessage({ entry }) && index !== undefined ? [
      {
        entry,
        index,
      },
    ] : []
  })
    .toSorted((
      a,
      b,
    ) => a.index - b.index)
}

// Claude Code records a message that joins a running turn as an attachment, not a user message, so it keeps its send time.
// An owner message no later than one sent before it is late, so a tie still shows in send order.
function lateOwnerMessages({
  messages,
  entries,
}: {
  messages: TitanMessage[]
  entries: ThreadEntry[]
}) {
  const owner = ownerMessagesInSendOrder({
    messages,
    entries,
  })
  const late = new Map<ThreadEntry, {
    at: string
    index: number
  }>()
  let floor = ''

  for (const {
    entry,
    index,
  } of owner) {
    if (entry.at && entry.at <= floor) {
      late.set(
        entry,
        {
          at: floor,
          index,
        },
      )
    } else if (entry.at) {
      floor = entry.at
    }
  }

  return late
}

// Time order, except that an owner message shows no earlier than the owner messages sent before it.
function conversationOrder({
  messages,
  entries,
}: {
  messages: TitanMessage[]
  entries: ThreadEntry[]
}) {
  const late = lateOwnerMessages({
    messages,
    entries,
  })
  const shownAt = ({ entry }: { entry: ThreadEntry }) => late.get(entry)?.at ?? entry.at

  const order = ({
    first,
    second,
  }: {
    first: ThreadEntry
    second: ThreadEntry
  }) => {
    const before = late.get(first)
    const after = late.get(second)
    const time = (shownAt({ entry: first }) ?? '').localeCompare(shownAt({ entry: second }) ?? '')

    if (time) {
      return time
    }

    // A late message goes after the entries already at the place it takes.
    if (before && !after) {
      return 1
    }

    if (after && !before) {
      return -1
    }

    // Late messages that share a place keep the order they were sent in.
    if (before && after) {
      return before.index - after.index
    }

    return threadEntryOrder({
      first,
      second,
    })
  }

  return {
    shownAt,
    order,
  }
}

export function titanConversation({
  messages,
  transcript,
  reconciled = false,
  provider,
  actions,
  working,
  tools,
  thinking,
  titles = {},
  oldest,
  currentTurn,
  receipts = true,
  held = new Set<string>(),
}: {
  held?: Set<string>
  reconciled?: boolean
  messages: TitanMessage[]
  transcript: ThreadEntry[]
  provider?: string
  // Only a Titan Othrys runs reports when it took a message.
  receipts?: boolean
  actions: TitanEvent[]
  working: boolean
  tools: boolean
  thinking: boolean
  titles?: Record<string, string>
  oldest?: string
  currentTurn?: ThreadPage['currentTurn']
}) {
  const inputs = transcript.map(entry => withoutQuietLine({ entry }))

  if (currentTurn && !currentTurn.owner) {
    inputs.unshift({
      id: `turn:${currentTurn.at}`,
      at: currentTurn.at,
      kind: 'message',
      role: 'user',
      text: '',
      hidden: true,
    })
  }

  const labels = milestoneLabels({ messages })
  const currentInputs = inputs.map(entry => entry.kind === 'divider' ? {
    ...entry,
    text: labels.get(entry.id) ?? entry.text,
  } : entry)
  const merged = reconciled ? currentInputs : titanMessages({
    messages,
    transcript: inputs,
    provider,
    boundaries: true,
    waiting: working ? 'Titan is in the middle of a step' : undefined,
    receipts,
  })
  const {
    shownAt,
    order,
  } = conversationOrder({
    messages,
    entries: merged,
  })
  const ordered = merged.filter(entry => {
    const at = shownAt({ entry })

    return oldest === undefined || at === undefined || at >= oldest
  }).sort((
    first,
    second,
  ) => order({
    first,
    second,
  }))
  const turns: Turn[] = [{ entries: [] }]

  const heldEntries: ThreadEntry[] = []

  for (const entry of ordered) {
    const undelivered = held.has(entry.reference ?? '') || entry.receipt === 'failed'

    if (ownMessage({ entry }) && undelivered) {
      if (!entry.hidden) {
        heldEntries.push(entry)
      }

      continue
    }

    if (ownMessage({ entry })) {
      turns.push({
        input: entry,
        entries: [],
      })
    } else {
      turns.at(-1)!.entries.push(entry)
    }
  }

  const orderedActions = actions.toSorted((
    a,
    b,
  ) => a.seq - b.seq)
  const {
    entries,
    steps,
    trailing,
    timings,
    lastReplies,
  } = foldTurns({
    turns,
    running: working ? turns.at(-1) : undefined,
    tools,
    thinking,
    shownAt,
  })
  const folds = new Map<string, TurnActions>([...steps].map(([
    id,
    notes,
  ]) => [
    id,
    {
      tasks: [],
      notes,
    },
  ]))

  for (const [
    index,
    turn,
  ] of turns.entries()) {
    const ownerStarted = turn.input !== undefined && !turn.input.hidden

    if (!ownerStarted) {
      continue
    }

    const last = lastReplies.get(turn)
    const start = shownAt({ entry: turn.input! })
    const next = turns[index + 1]?.input
    const nextAt = next && shownAt({ entry: next })
    const tasks = new Map<string, TaskUpdate[]>()

    for (const event of orderedActions) {
      const afterStart = start !== undefined && event.at >= start
      const beforeNext = nextAt === undefined || event.at < nextAt
      const inTurn = afterStart && beforeNext

      if (!inTurn || event.actor !== 'titan') {
        continue
      }

      const row = relevantUpdate({
        event: {
          id: event.id,
          seq: event.seq,
          at: event.at,
          actor: event.actor,
          type: event.type,
          reason: event.reason,
          details: event.details,
          data: { ...event.data },
        },
      })

      if (!row || row.kind === 'titan' || row.kind === 'ask') {
        continue
      }

      const updates = tasks.get(event.cardId) ?? []
      updates.push({
        ...row,
        id: event.id,
        at: event.at,
        seq: event.seq,
      })
      tasks.set(
        event.cardId,
        updates,
      )
    }

    if (tasks.size) {
      const anchor = last?.id ?? turn.input!.id
      folds.set(
        anchor,
        {
          tasks: [...tasks].map(([
            task,
            updates,
          ]) => ({
            task,
            title: titles[task] ?? task,
            updates,
          })),
          notes: folds.get(anchor)?.notes ?? [],
        },
      )
    }
  }

  entries.push(...heldEntries)
  entries.sort((
    first,
    second,
  ) => order({
    first,
    second,
  }))

  return {
    entries,
    timings,
    folds,
    trailing,
  }
}
