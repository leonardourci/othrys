import type { TitanEvent } from '#store/model.ts'
import { PROVIDERS, type Harness } from '#agents/providers.ts'
import { COMPUTER_SERVER } from '#computer/model.ts'
import { localAgentName, ownerActor } from '#titan/actors.ts'
import type { RepliedEvent, WorkerCode, WorkerLine } from './model.ts'
import type { Link } from '#tasks/delivery/model.ts'
import { reportActor } from '#titan/titan.ts'
import { taskMentions } from '#chat/mentions.ts'

// Updates and the CLI history name a brief change the same way; a rewritten Intent is never folded as bookkeeping.
export const briefChange = ({ data }: {
  data: {
    before?: unknown
    after?: unknown
    intent?: unknown
  }
}) =>
  !data.intent ? 'Brief updated' : data.before === data.after ? 'Intent updated' : 'Brief and Intent updated'

export const UPDATES_PAGE = 50
export const UPDATES_MAX_PAGE = 200

export type UpdatesPage = {
  task: string
  // Newest first; each is capped so one huge event cannot make a page heavy.
  events: TitanEvent[]
  // The `before` that reads the next older page; absent on the last page.
  older?: number
}

export interface TaskEvent {
  id: string
  seq: number
  at: string
  type: string
  data?: Record<string, unknown>
  actor?: string
  reason?: string
  details?: string
}

// titan: a chat paragraph that starts with the task's chip; told: Titan to the worker.
export type UpdateKind = 'ask' | 'titan' | 'told' | 'status' | 'worker' | 'link' | 'created' | 'renamed' | 'done' | 'report' | 'plain'

export interface TaskUpdate {
  id: string
  at: string
  kind: UpdateKind
  state: string
  note: string
  seq?: number
  link?: Link
}

type Row = Omit<TaskUpdate, 'id' | 'at' | 'seq'> & {
  // A note recorded later than the moment it describes carries its own time.
  at?: string
}

const LINK_VERBS: Record<string, string> = {
  merged: 'merged',
  closed: 'closed',
}

const linkName = ({ link }: { link: Link }) => {
  if (link.kind === 'github_pr') {
    return `PR #${link.number}`
  }

  return link.kind === 'linear' ? link.title ?? 'Ticket' : 'Link'
}

const linked = ({ data }: { data: Record<string, unknown> }): Row | undefined => {
  const before = data.before as Link | null
  const after = data.after as Link | null

  if (!after) {
    return before ? {
      kind: 'link',
      state: 'Link removed',
      note: '',
      link: before,
    } : undefined
  }

  if (!before) {
    return {
      kind: 'link',
      state: 'Link attached',
      note: '',
      link: after,
    }
  }

  // A refresh that finds the same state says nothing new.
  const verb = after.state !== before.state ? LINK_VERBS[after.state ?? ''] : undefined

  return verb ? {
    kind: 'link',
    state: `${linkName({ link: after })} ${verb}`,
    note: '',
    link: after,
  } : undefined
}

const outcome = ({ data }: { data: Record<string, unknown> }): Row | undefined => {
  const after = data.after as {
    state: string
    note?: string
  } | null

  // A harness closing its session records "ended"; that is not an outcome anyone set.
  if (after?.state === 'ended') {
    return undefined
  }

  const note = after?.note ?? ''

  if (after?.state === 'done') {
    return {
      kind: 'done',
      state: 'Done',
      note,
    }
  }

  if (after?.state === 'cancelled') {
    return {
      kind: 'plain',
      state: 'Cancelled',
      note,
    }
  }

  return after ? {
    kind: 'plain',
    state: after.state,
    note: after.note ?? '',
  } : {
    kind: 'plain',
    state: 'Outcome cleared',
    note: '',
  }
}

const renamed = ({ data }: { data: Record<string, unknown> }): Row | undefined => {
  const before = data.before as Record<string, unknown> | undefined

  return before && 'title' in before && typeof data.title === 'string' ? {
    kind: 'renamed',
    state: 'Renamed',
    note: data.title,
  } : undefined
}

const askedBy = ({ actor }: { actor?: string }) => {
  const agent = localAgentName({ actor })

  return agent ? `${agent} asked` : 'You asked'
}

const replied = ({
  data,
  actor,
}: {
  data: RepliedEvent['data']
  actor?: string
}): Row | undefined => {
  if (data.state !== 'queued' || !data.text?.trim() || data.control || data.decision || data.answers) {
    return undefined
  }

  if (actor === 'titan') {
    return {
      kind: 'told',
      state: 'Told the worker',
      note: data.text,
    }
  }

  return ownerActor({ actor }) ? {
    kind: 'ask',
    state: askedBy({ actor }),
    note: data.text,
  } : undefined
}

// Transcript summaries a harvest collects stay out.
const noted = ({ data }: { data: Record<string, unknown> }): Row | undefined => {
  const text = String(data.text ?? '')
  const at = typeof data.at === 'string' ? { at: data.at } : {}

  if (data.source === 'titan') {
    return {
      kind: 'titan',
      state: 'Titan replied',
      note: text,
      ...at,
    }
  }

  if (data.source === 'owner') {
    return {
      kind: 'ask',
      state: 'You asked',
      note: text,
      ...at,
    }
  }

  if (data.source === COMPUTER_SERVER) {
    return {
      kind: 'ask',
      state: 'Computer',
      note: text,
      ...at,
    }
  }

  return undefined
}

const WORKER_LINE_TITLES: Partial<Record<WorkerCode, string>> = {
  'needs-you': 'Needs you',
  note: 'Worker note',
  invalid: 'Invalid worker.log line',
}

const workerLine = ({
  data: {
    code,
    text,
  },
}: {
  data: WorkerLine
}): Row | undefined => {
  if (code === 'link') {
    return undefined
  }

  if (code === 'reply') {
    return {
      kind: 'report',
      state: 'Reported to Titan',
      note: text,
    }
  }

  return {
    kind: code === 'done' ? 'done' : 'status',
    state: WORKER_LINE_TITLES[code] ?? code.replace(
      /^./,
      letter => letter.toUpperCase(),
    ),
    note: text,
  }
}

// Receipts, worker attachments, reminders and project changes stay in recorded history.
function updateRow({
  event,
}: {
  event: TaskEvent
}): Row | undefined {
  const data = event.data ?? {}

  switch (event.type) {
    case 'project.refreshed': return {
      kind: 'status',
      state: `Project copy ${data.state}`,
      note: `${data.path}${data.reason ? `: ${data.reason}` : ''}`,
    }
    case 'card.replied': return replied({
      data: data as RepliedEvent['data'],
      actor: event.actor,
    })
      // KEEP: The queued reply already represents this message in Activity.
    case 'titan.message': {
      if (data.toOwner) {
        return {
          kind: 'titan',
          state: `${event.actor === 'titan' ? 'Titan' : event.actor} to you`,
          note: String(data.text ?? ''),
        }
      }

      if (reportActor({ actor: event.actor ?? '' }) && typeof data.text === 'string' && data.text.trim()) {
        return {
          kind: 'report',
          state: 'Reported to Titan',
          note: data.text,
        }
      }

      const ownerMessage = ownerActor({ actor: event.actor }) && data.action === 'send'
      const meaningful = typeof data.text === 'string' && data.text.trim()

      if (!event.id.startsWith('task-context:') && ownerMessage && meaningful) {
        return {
          kind: 'ask',
          state: askedBy({ actor: event.actor }),
          note: String(data.text),
        }
      }

      return undefined
    }
    case 'task.worker-line': return workerLine({ data: data as unknown as WorkerLine })
    case 'task.owner-ask': return {
      kind: 'ask',
      state: 'You asked',
      note: String(data.text),
      at: String(data.at),
    }
    case 'task.created': return {
      kind: 'created',
      state: 'Created',
      note: event.reason ?? '',
    }
    case 'task.launched': return {
      kind: 'worker',
      state: 'Worker started',
      note: [
        PROVIDERS[String(data.harness) as Harness]?.name,
        event.reason,
      ].filter(Boolean).join('. '),
    }
    case 'task.drawing': return {
      kind: 'plain',
      state: `Drawing, version ${(data.version as { number: number }).number}`,
      note: String(data.title),
    }
    case 'task.brief': return {
      kind: 'plain',
      state: briefChange({ data }),
      note: event.reason ?? '',
    }
    case 'task.reminder-due': return {
      kind: 'plain',
      state: 'Reminder due',
      note: String((data.message as { text?: unknown } | undefined)?.text ?? ''),
    }
    case 'task.visibility': return data.automatic ? undefined : {
      kind: 'plain',
      state: data.after ? 'Hidden from Titan' : 'Back on the Titan',
      note: event.reason ?? '',
    }
    case 'card.linked': return linked({ data })
    case 'card.outcome': return outcome({ data })
    case 'task.edited':
      return renamed({ data })
    case 'card.noted': return noted({ data })
    default: return undefined
  }
}

export function relevantUpdate({
  event,
}: {
  event: TaskEvent
}): Row | undefined {
  const row = updateRow({
    event,
  })

  if (!row || !event.details?.trim()) {
    return row
  }

  return {
    ...row,
    note: [
      row.note,
      event.details,
    ].filter(Boolean).join('\n\n'),
  }
}

// A Titan chat message belongs to its task and to every task it names with a chip.
const taggedTasks = ({ event }: { event: TitanEvent }): string[] => {
  if (event.type !== 'titan.message') {
    return []
  }

  const mentioned = taskMentions({ text: event.data.text }).map(mention => mention.id)

  return event.data.task ? [
    event.data.task,
    ...mentioned,
  ] : mentioned
}

export function tagsTask({
  event,
  ids,
}: {
  event: TitanEvent
  ids: Set<string>
}): boolean {
  return taggedTasks({ event }).some(id => ids.has(id))
}

// Every task whose history lists the event: its own card and the tasks it tags.
export const historyTasks = ({ event }: { event: TitanEvent }): string[] => [
  ...new Set([
    event.cardId,
    ...taggedTasks({ event }),
  ]),
]

// The tasks whose Updates list shows the event.
export const updateTasks = ({ event }: { event: TitanEvent }): string[] =>
  showsUpdate({ event }) ? historyTasks({ event }) : []

// Whether the event adds or changes a row in its task's Updates list.
export function showsUpdate({ event }: { event: TitanEvent }): boolean {
  return !!updateRow({
    event: {
      ...event,
    } as TaskEvent,
  })
}
