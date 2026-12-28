import { DEFAULT_POLIS } from '#memory/owner-polis.ts'
import { nightWorkspace } from './workspace.ts'
import { readSettingsFile } from '#settings/file.ts'
import { TITAN_MARK } from '#titan/titan-names.ts'
import { nightSubjectKey } from './subject-key.ts'
import { ranBetween, stretchesBetween } from '#tasks/times.ts'
import { loadTitan } from '#store/store.ts'
import { scanEvents } from '#store/event-log.ts'
import { indexedTaskOwner } from '#store/task-index.ts'
import { othrysHome } from '#store/paths.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { taskMention, reference } from '#chat/mentions.ts'
import { waitingOnOwner } from '#tasks/worker-wait.ts'
import { cardStatus } from '#tasks/card-status.ts'
import type { TitanEvent } from '#store/model.ts'
import type { NightRecord } from './records.ts'
import { readRecords, recordGaps } from './records.ts'
import { nightRecipients } from './steering.ts'
import { readOpened } from './opened.ts'
import type { SavedNight } from './model.ts'

interface WorkedTask {
  taskId: string
  titanId: string
  spans: {
    from: string
    to: string
  }[]
  activity?: Awaited<ReturnType<typeof ranBetween>>['tasks'][number]['spans']
}

export async function nightCatchUp({
  saved,
  now,
}: {
  saved: SavedNight
  now: string
}) {
  const { night } = saved
  const range = {
    from: night.startedAt,
    to: night.endedAt ?? (night.wakeAt < now ? night.wakeAt : now),
  }
  const history = readRecords({ night })
  const warnings = [...history.warnings]
  const titans = new Set([
    ...saved.events.flatMap(event => event.recipients),
    ...nightRecipients({ workspaceId: night.workspaceId }),
    night.titanId,
  ])
  const worked = new Map<string, WorkedTask>()
  const factsById = new Map<string, TitanEvent>()

  for (const titanId of titans) {
    try {
      for (const event of scanEvents({
        titanId,
        atOrAfter: range.from,
        atOrBefore: range.to,
        types: [
          'card.outcome',
          'card.linked',
          'task.worker-line',
          'titan.message',
        ],
      })) {
        if (titans.has(event.titanId ?? titanId)) {
          factsById.set(
            `${event.titanId ?? titanId}:${event.id}`,
            event,
          )
        }
      }
    } catch {
      warnings.push(`Task history for Titan ${titanId} could not be read`)
    }
  }

  const facts = [...factsById.values()].sort((
    a,
    b,
  ) => a.at.localeCompare(b.at))

  if (range.from < range.to) {
    const period = {
      from: Date.parse(range.from),
      to: Date.parse(range.to),
    }
    const ran = await ranBetween({
      period: range,
      now,
    })
    const stretches = await stretchesBetween({ period })

    for (const titanId of ran.unreadable ?? []) {
      if (titans.has(titanId)) {
        warnings.push(`Activity for Titan ${titanId} could not be read`)
      }
    }

    for (const stretch of stretches) {
      if (!titans.has(stretch.titan) || stretch.from >= period.to || stretch.to <= period.from) {
        continue
      }

      const key = nightSubjectKey({
        taskId: stretch.task,
        titanId: stretch.titan,
      })
      const item = worked.get(key) ?? {
        taskId: stretch.task,
        titanId: stretch.titan,
        spans: [],
      }
      item.spans.push({
        from: new Date(Math.max(
          period.from,
          stretch.from,
        )).toISOString(),
        to: new Date(Math.min(
          period.to,
          stretch.to,
        )).toISOString(),
      })
      worked.set(
        key,
        item,
      )
    }

    for (const item of worked.values()) {
      const row = ran.tasks.find(task => task.task === item.taskId
        && (item.taskId !== TITAN_CARD || task.titan === item.titanId))

      if (row) {
        item.activity = row.spans
      }
    }
  }

  const subjects = new Map(worked)

  for (const record of history.records) {
    const key = nightSubjectKey(record)
    subjects.set(
      key,
      subjects.get(key) ?? {
        taskId: record.taskId,
        titanId: record.titanId,
        spans: [],
      },
    )
  }

  for (const event of facts) {
    const ownerWait = event.type === 'task.worker-line' && waitingOnOwner({
      card: {},
      line: {
        ...event.data,
        at: event.at,
      },
    })
      || event.type === 'titan.message' && event.data.toOwner
    const delivery = event.type === 'card.outcome' || event.type === 'card.linked'

    if (!ownerWait && !delivery) {
      continue
    }

    const taskId = event.type === 'titan.message' ? event.data.task ?? event.cardId : event.cardId
    const titanId = event.titanId ?? night.titanId
    const key = nightSubjectKey({
      taskId,
      titanId,
    })
    subjects.set(
      key,
      subjects.get(key) ?? {
        taskId,
        titanId,
        spans: [],
      },
    )
  }

  const registry = readSettingsFile().document.titans
  const rows = [...subjects.values()].map(subject => {
    const {
      taskId,
      titanId,
    } = subject
    const owner = taskId === TITAN_CARD ? titanId : indexedTaskOwner({
      home: othrysHome(),
      task: taskId,
    })
    let current: ReturnType<typeof loadTitan> | undefined

    try {
      current = owner ? loadTitan({ titanId: owner }) : undefined
    } catch {
      warnings.push(`Task ${taskId} is unavailable; its recorded history is retained`)
    }

    const card = current?.state.cards[taskId]
    const subjectKey = nightSubjectKey(subject)
    const reports = history.records.filter(record => nightSubjectKey(record) === subjectKey)
    const result = reports.findLast(record => record.kind === 'result')
    const events = facts.filter(event => {
      const target = event.type === 'titan.message' ? event.data.task ?? event.cardId : event.cardId

      return target === taskId && (taskId !== TITAN_CARD || event.titanId === titanId)
    })
    const outcome = events.findLast(event => event.type === 'card.outcome')
    const identity = registry[owner ?? titanId]
    const titanName = identity?.name ?? current?.state.config?.name ?? titanId
    const titanIcon = identity?.icon ?? current?.state.config?.icon ?? TITAN_MARK
    const title = taskId === TITAN_CARD ? titanName : card?.title ?? taskId
    const status = card && current ? cardStatus({
      card,
      cards: current.state.cards,
      sessions: current.state.sessions,
    }) : null
    const waitingForOwner = card && waitingOnOwner({ card })
    const ownerQuestion = card?.needsYou ?? card?.workerLog?.latest ?? null
    const attention = waitingForOwner ? ownerQuestion : null
    const recordedOutcome = outcome?.type === 'card.outcome' ? outcome.data.after : null
    const ownOutcome = card ? card.outcome : recordedOutcome
    const nativeDone = ownOutcome?.state === 'done'
    const done = result?.state === 'done' || nativeDone

    return {
      ...subject,
      title,
      titanName,
      titanIcon,
      ownerTitanId: card && current ? owner ?? null : null,
      link: taskId === TITAN_CARD ? reference({
        kind: 'titan',
        value: titanId,
        label: title,
      }) : taskMention({
        id: taskId,
        title,
      }),
      summary: result?.summary ?? null,
      result: result ?? null,
      reports,
      status,
      attention,
      outcome: recordedOutcome,
      currentOutcome: card?.outcome ?? null,
      links: events.filter(event => event.type === 'card.linked').map(event => event.data.after)
        .filter(link => link !== null),
      done,
      worked: worked.has(subjectKey),
    }
  })

  const decisions = history.records.filter(record => record.kind === 'decision').map(record => {
    const row = rows.find(row => nightSubjectKey(row) === nightSubjectKey(record))!

    return {
      ...record,
      gaps: recordGaps({ record }),
      subject: {
        taskId: row.taskId,
        titanId: row.titanId,
        title: row.title,
        titanName: row.titanName,
        titanIcon: row.titanIcon,
        ownerTitanId: row.ownerTitanId,
      },
      link: row.link,
      instructions: instructionAt({
        saved,
        record,
      }),
    }
  })

  const opened = readOpened({ night })
  const workspace = currentWorkspace({ workspaceId: night.workspaceId })

  return {
    night: night.id,
    workspace: workspace.name,
    details: night,
    openedAt: opened.openedAt,
    history: saved.events,
    records: history.records,
    range,
    recordState: history.recordState,
    warnings: [
      ...new Set([
        ...warnings,
        ...workspace.warnings,
        ...opened.warnings,
      ]),
    ],
    decisions,
    done: rows.filter(row => row.done),
    open: rows.filter(row => row.result !== null && !row.done),
    needsYou: rows.filter(row => row.attention),
    stillRunning: rows.filter(row => row.status?.kind === 'working'),
    withoutWrapUp: rows.filter(row => row.worked && !row.reports.some(record => record.kind === 'result')),
    tasks: rows,
  }
}

function currentWorkspace({ workspaceId }: { workspaceId: string }) {
  const { document } = readSettingsFile()
  const poleis = new Set([
    ...Object.keys(document.poleis ?? {}),
    DEFAULT_POLIS,
    ...Object.values(document.titans).map(titan => titan.polis ?? DEFAULT_POLIS),
  ])
  const warnings: string[] = []
  let name: string | null = null

  for (const polis of poleis) {
    try {
      if (nightWorkspace({ polis }).id === workspaceId) {
        name ??= polis
      }
    } catch (error) {
      warnings.push(`Workspace ${polis} could not be read: ${(error as Error).message}`)
    }
  }

  return {
    name,
    warnings,
  }
}

function instructionAt({
  saved,
  record,
}: {
  saved: SavedNight
  record: NightRecord
}) {
  let version = 0
  let rules = ''
  let note = ''
  let wakeAt = ''

  for (const event of saved.events) {
    if (event.type === 'started') {
      version = 1
      ;({
        rules,
        note,
        wakeAt,
      } = event.night)
    } else if (event.type === 'instructions') {
      version++
      ;({
        rules,
        note,
      } = event)
    } else if (event.type === 'wake-changed') {
      version++
      wakeAt = event.wakeAt
    }

    if (version === record.instructionVersion) {
      return {
        version,
        rules,
        note,
        wakeAt,
      }
    }
  }

  return null
}
