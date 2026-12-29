import { scanEventFacts } from '#store/event-log.ts'
import type { TitanEvent } from '#store/model.ts'
import { nativeHome } from '#store/native-home.ts'
import { activityFacts } from './activity.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { ownerActor } from '#titan/actors.ts'
import { completedOutcome } from '#tasks/delivery/model.ts'
import type { HypnosDrawing, HypnosFact } from './page.ts'
import type { PeriodLocation } from './paths.ts'
import { scheduleFacts } from './schedule-facts.ts'

const eventTypes = [
  'task.session',
  'session.observed',
  'task.worker-line',
  'card.outcome',
  'card.linked',
  'titan.message',
  'task.drawing',
  'task.reminder',
  'task.reminder-due',
] satisfies TitanEvent['type'][]

const waitTypes = [
  'titan.message',
  'titan.input-stopped',
  'task.worker-line',
  'task.steering.queued',
  'card.replied',
  'card.outcome',
] satisfies TitanEvent['type'][]

const LINES_WITHIN_A_WAIT = new Set([
  'waiting',
  'note',
  'link',
])

type Description = Pick<HypnosFact, 'kind' | 'text' | 'url'>

function description({
  event,
  startedAt,
}: {
  event: TitanEvent
  startedAt?: string
}): Description | undefined {
  switch (event.type) {
    case 'task.session':
      if (event.data.started) {
        return {
          kind: 'activity',
          text: 'Worker started',
        }
      }

      return event.data.before && !event.data.after ? {
        kind: 'activity',
        text: 'Worker stopped',
      } : undefined
    case 'session.observed': {
      const activity = 'fields' in event.data ? event.data.fields.activity : event.data.activity

      return activity ? {
        kind: 'activity',
        text: activity,
      } : undefined
    }
    case 'task.worker-line': {
      const {
        code,
        text,
      } = event.data

      if ([
        'waiting',
        'needs-you',
        'blocked',
      ].includes(code)) {
        return {
          kind: 'wait',
          text: `${code} · ${text}`,
        }
      }

      return code === 'done' ? {
        kind: 'activity',
        text: `Worker reported done · ${text}`,
      } : undefined
    }
    case 'card.outcome': {
      const outcome = event.data.after

      return {
        kind: 'outcome',
        text: outcome ? [
          outcome.state,
          outcome.note,
        ].filter(Boolean).join(' · ') : 'Outcome cleared',
      }
    }
    case 'card.linked': {
      const {
        before,
        after,
        url,
      } = event.data

      if (before && after && before.state === after.state && before.title === after.title
        && before.mergeProof?.commit === after.mergeProof?.commit) {
        return
      }

      if (after?.state === 'merged' && before?.state !== 'merged') {
        const mergedAt = after.mergeProof?.mergedAt

        if (mergedAt && startedAt && Date.parse(mergedAt) < Date.parse(startedAt)) {
          return {
            kind: 'link',
            url,
            text: `Confirmed an earlier merge from ${mergedAt} · ${after.title ?? url}`,
          }
        }

        return {
          kind: 'merge',
          url,
          text: [
            'Merged',
            after.title,
            mergedAt,
            after.mergeProof?.commit,
          ].filter(Boolean).join(' · '),
        }
      }

      return {
        kind: 'link',
        url,
        text: after ? after.title ?? url : 'Link removed',
      }
    }
    case 'titan.message':
      return event.data.toOwner ? {
        kind: 'wait',
        text: event.data.text,
      } : undefined
    case 'task.drawing':
      return {
        kind: 'drawing',
        text: `${event.data.title} · version ${event.data.version.number}`,
      }
    case 'task.reminder':
      return {
        kind: 'schedule',
        text: event.data.after ?? 'Reminder cleared',
      }
    case 'task.reminder-due':
      return {
        kind: 'schedule',
        text: event.data.message.text,
      }
  }
}

function subject({ event }: { event: TitanEvent }) {
  return event.type === 'titan.message' ? event.data.task ?? TITAN_CARD : event.cardId
}

const workerInstruction = ({ event }: { event: TitanEvent }) => event.type === 'card.replied'
  && event.data.state === 'queued' && Boolean(event.data.text) && !event.data.control

const ownerReply = ({ event }: { event: TitanEvent }) => ownerActor({ actor: event.actor })
  && (event.type === 'titan.message' && !event.data.toOwner || workerInstruction({ event }))

interface OpenWait {
  id: string
  titanId: string
  taskId: string
  byWorker: boolean
}

function closesWait({
  event,
  titanId,
  wait,
}: {
  event: TitanEvent
  titanId: string
  wait: OpenWait
}): boolean {
  if (event.type === 'titan.input-stopped') {
    return !wait.byWorker && wait.titanId === titanId && event.data.messages.includes(wait.id)
  }

  if (wait.taskId !== subject({ event })) {
    return false
  }

  switch (event.type) {
    case 'titan.message':
      return ownerReply({ event })
    case 'card.replied':
      return workerInstruction({ event }) && (wait.byWorker || event.data.answersTitan === true)
    case 'task.steering.queued':
      // A reply's steering comes just before the reply itself, which closes the wait.
      return wait.byWorker && event.data.message.reply === undefined
    case 'task.worker-line':
      return wait.byWorker && !LINES_WITHIN_A_WAIT.has(event.data.code)
    case 'card.outcome':
      return completedOutcome({ outcome: event.data.after })
    default:
      return false
  }
}

function waitAnswers({
  titanId,
  period,
  titles,
}: PeriodLocation & { titles: ReadonlyMap<string, string> }): HypnosFact[] {
  const facts: HypnosFact[] = []
  let open: OpenWait[] = []
  // A moved task's earlier events are numbered when it arrives, so their times give the order.
  const events = scanEventFacts({
    titanId,
    types: waitTypes,
    atOrBefore: period.endedAt,
  }).toSorted((
    a,
    b,
  ) => a.at.localeCompare(b.at))

  for (const event of events) {
    const recordedTitan = event.titanId ?? titanId
    const closed = open.filter(wait => closesWait({
      event,
      titanId: recordedTitan,
      wait,
    }))

    if (closed.length) {
      open = open.filter(wait => !closed.includes(wait))
    }

    const withdrawn = event.type === 'titan.input-stopped'
    const inPeriod = event.at >= period.startedAt && recordedTitan === titanId

    if (inPeriod && (withdrawn || ownerReply({ event }))) {
      for (const taskId of new Set(closed.map(wait => wait.taskId))) {
        facts.push({
          titanId,
          taskId,
          title: titles.get(taskId) ?? taskId,
          at: event.at,
          kind: 'wait',
          text: withdrawn ? 'Question withdrawn' : 'Owner answered',
        })
      }
    }

    const byWorker = event.type === 'task.worker-line' && event.data.code === 'needs-you'

    if (byWorker || event.type === 'titan.message' && event.data.toOwner) {
      open.push({
        id: event.id,
        titanId: recordedTitan,
        taskId: subject({ event }),
        byWorker,
      })
    }
  }

  return facts
}

export function changesSummary({ events }: { events: readonly TitanEvent[] }) {
  return events.some(event => {
    if (event.type === 'titan.input-stopped' || ownerReply({ event })) {
      return true
    }

    const taskId = subject({ event })

    if (taskId.startsWith('$') && event.type !== 'titan.message') {
      return false
    }

    return event.type === 'task.edited' && event.data.title !== undefined
      || event.type === 'task.moved-in' || event.type === 'task.moved-out'
      || description({ event }) !== undefined
  })
}

function taskHistory({
  titanId,
  period,
}: PeriodLocation) {
  const owners = new Map<string, {
    at: string
    titan: string
  }[]>()
  const titles = new Map<string, string>([
    [
      TITAN_CARD,
      `Titan ${titanId}`,
    ],
  ])

  for (const event of scanEventFacts({
    titanId,
    types: [
      'task.created',
      'task.edited',
      'task.moved-in',
      'task.moved-out',
    ],
    atOrBefore: period.endedAt,
  })) {
    if (event.type === 'task.created' || event.type === 'task.moved-in' || event.type === 'task.moved-out') {
      const history = owners.get(event.cardId) ?? []
      const titan = event.type === 'task.moved-out' ? event.data.to : event.titanId ?? titanId
      history.push({
        at: event.at,
        titan,
      })
      owners.set(
        event.cardId,
        history,
      )
    }

    if (event.type === 'task.moved-in') {
      titles.set(
        event.cardId,
        event.data.card.title,
      )
    } else if ((event.type === 'task.created' || event.type === 'task.edited') && event.data.title) {
      titles.set(
        event.cardId,
        event.data.title,
      )
    }
  }

  const ownerAt = ({
    task,
    at,
  }: {
    task: string
    at: string
  }) =>
    owners.get(task)?.findLast(change => change.at <= at)?.titan

  return {
    titles,
    ownerAt,
  }
}

export function nativeFacts({
  titanId,
  period,
}: PeriodLocation) {
  const warnings: string[] = []
  const drawings = new Map<string, HypnosDrawing>()
  const facts: HypnosFact[] = []
  const location = {
    titanId,
    period,
  }
  const home = nativeHome()

  for (const [
    task,
    segment,
  ] of home.files.segments({ titan: titanId })?.tasks ?? []) {
    if (segment.issue) {
      warnings.push(`Task history for ${task} could not be read.`)
    }
  }

  for (const {
    scope,
    activity,
  } of home.turnLogs({ titan: titanId })) {
    if (activity.unreadable && scope !== titanId) {
      warnings.push(`Activity for ${scope} could not be read.`)
    }
  }

  const {
    titles,
    ownerAt,
  } = taskHistory(location)
  const spans = activityFacts({
    ...location,
    titles,
    ownerAt,
  })
  facts.push(...spans)
  const covered = new Set(spans.map(span => span.taskId))
  const events = scanEventFacts({
    titanId,
    types: eventTypes,
    atOrAfter: period.startedAt,
    atOrBefore: period.endedAt,
  })

  for (const event of events) {
    if (event.titanId !== undefined && event.titanId !== titanId) {
      continue
    }

    const taskId = subject({ event })

    if (taskId.startsWith('$') && event.type !== 'titan.message') {
      continue
    }

    if (covered.has(taskId) && (event.type === 'session.observed'
      || event.type === 'task.session' && event.data.started)) {
      continue
    }

    const detail = description({
      event,
      startedAt: period.startedAt,
    })

    if (!detail) {
      continue
    }

    const { at } = event
    const title = event.type === 'card.outcome' ? event.data.card.title : titles.get(taskId) ?? taskId
    facts.push({
      titanId,
      taskId,
      title,
      at,
      ...detail,
    })

    if (event.type === 'task.drawing') {
      const {
        name,
        title,
        version,
      } = event.data
      drawings.set(
        `${taskId}/${name}`,
        {
          titanId,
          taskId,
          at,
          name,
          title,
          ...version,
        },
      )
    }
  }

  facts.push(
    ...waitAnswers({
      ...location,
      titles,
    }),
    ...scheduleFacts({
      ...location,
      warnings,
    }),
  )
  facts.sort((
    a,
    b,
  ) => a.at.localeCompare(b.at) || a.taskId.localeCompare(b.taskId))

  return {
    facts,
    warnings,
    drawings: [...drawings.values()],
  }
}
