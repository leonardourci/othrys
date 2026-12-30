import { REFUSED_ALARM_PREFIX, type Card, type WorkerLine } from './model.ts'
import type { TitanEvent, TitanState } from '#store/model.ts'
import { refreshTasks } from './refresh.ts'
import { touch } from './touch.ts'
import { placedByChoice } from './order.ts'
import { applySteering } from '#messages/steering.ts'
import { doneSince } from '#tasks/delivery/model.ts'

const sameLine = ({
  line,
  other,
}: {
  line: Pick<WorkerLine, 'code' | 'text'>
  other?: Pick<WorkerLine, 'code' | 'text'>
}) => line.code === other?.code && line.text === other.text

function takeWorkerLine({
  card,
  latest,
  event,
}: {
  card: Card
  latest: WorkerLine
  event: TitanEvent
}) {
  const changesStatus = [
    'needs-you',
    'blocked',
    'done',
  ].includes(latest.code)
  card.workerLog = {
    latest,
    status: changesStatus ? latest : card.workerLog?.status,
  }

  if (changesStatus || latest.code === 'waiting') {
    card.workerAlarmReset = event.id
    delete card.workerAlarm
  }

  // KEEP: Workers often ask the owner and write their wait, a note or a link with it, so these take nothing back.
  const goesWithQuestion = [
    'waiting',
    'note',
    'link',
  ].includes(latest.code) && card.needsYou && card.turnStartedAt
    && Date.parse(card.needsYou.at) >= Date.parse(card.turnStartedAt)

  if (card.needsYou?.audience === 'titan' && !goesWithQuestion) {
    card.needsYou = null
  }

  if (latest.code === 'needs-you' && card.needsYou?.audience !== 'owner') {
    card.needsYou = {
      id: event.id,
      at: event.at,
      actor: event.actor,
      audience: 'titan',
      text: latest.text,
    }
  }

  touch({
    card,
    event,
  })
}

export function applyTask({
  state,
  event,
}: {
  state: TitanState
  event: TitanEvent
}): boolean {
  if (event.type === 'titan.task-order-migrated') {
    if (event.actor === 'drag-history') {
      state.chosenOrder ??= {}

      for (const id of Object.keys(event.data.ranks)) {
        state.chosenOrder[id] = true
      }

      state.rankBaseline ??= Object.fromEntries(Object.values(state.cards).flatMap(card =>
        card.rank === undefined ? [] : [
          [
            card.id,
            card.rank,
          ],
        ]))

      return true
    }

    for (const [
      id,
      rank,
    ] of Object.entries(event.data.ranks)) {
      const card = state.cards[id]

      if (!card) {
        continue
      }

      if (rank === null) {
        delete card.rank
        delete card.rankSeen
      } else {
        card.rank = rank
        card.rankSeen = rank
      }

      // The upgrade's own ranks came from card states, and an undo takes a drag back.
      if (event.undoes) {
        const arrangedAt = event.data.arrangedAt?.[id]

        if (arrangedAt) {
          card.arrangedAt = arrangedAt
        } else {
          delete card.arranged
          delete card.arrangedAt
        }
      } else if (event.actor !== 'migration') {
        card.arranged = true
        card.arrangedAt = event.at
      }
    }

    state.manualTaskOrder = true

    if (event.undoes) {
      state.undone[event.undoes] = event.id
    }

    return true
  }

  if (event.type === 'task.branch') {
    const card = state.cards[event.cardId]

    const recorded = card?.branches?.some(branch => branch.repository === event.data.repository
      && branch.branch === event.data.branch)

    if (card && !recorded) {
      card.branches = [
        ...card.branches ?? [],
        { ...event.data },
      ]
      touch({
        card,
        event,
      })
    }

    return true
  }

  if (event.type === 'task.worker-log') {
    const workerLog = state.cards[event.cardId]?.workerLog

    const {
      lastLineAgain: line,
      ...place
    } = event.data

    if (workerLog && line && !sameLine({
      line,
      other: workerLog.latest,
    })) {
      const { status } = workerLog
      const card = state.cards[event.cardId]!
      takeWorkerLine({
        card,
        latest: {
          ...place,
          ...line,
          at: event.at,
        },
        event,
      })

      if (sameLine({
        line,
        other: status,
      })) {
        card.workerLog!.status = status
      }
    } else if (workerLog) {
      workerLog.latest = {
        ...workerLog.latest,
        ...place,
      }

      if (line) {
        delete workerLog.latest.discarding
      }
    }

    return true
  }

  if (event.type === 'task.worker-alarm') {
    const card = state.cards[event.cardId]

    if (card) {
      const alarm = {
        ...event.data,
        at: event.at,
      }

      if (alarm.alarm.startsWith(REFUSED_ALARM_PREFIX)) {
        card.workerRefusalAlarm = alarm
      } else if (alarm.kind === 'wait-lapsed' || alarm.reset === undefined
        || alarm.reset === (card.workerAlarmReset ?? '')) {
        card.workerAlarm = alarm
      }
    }

    return true
  }

  if (event.type === 'task.wait-rechecked') {
    const workerLog = state.cards[event.cardId]?.workerLog
    const latest = workerLog?.latest

    if (workerLog && latest?.code === 'waiting'
      && latest.gen === event.data.gen && latest.off === event.data.off) {
      workerLog.rechecked = {
        at: event.at,
        count: event.data.count,
      }
    }

    return true
  }

  if (event.type === 'task.worker-line') {
    const card = state.cards[event.cardId]
    const said = card?.workerLog

    if (said && event.data.refusedLink) {
      const {
        identity,
        off,
        gen,
        tail,
      } = event.data
      said.latest = {
        ...said.latest,
        identity,
        off,
        gen,
        tail,
      }
      touch({
        card,
        event,
      })

      return true
    }

    if (card) {
      const latest = {
        ...event.data,
        at: event.at,
      }
      takeWorkerLine({
        card,
        latest,
        event,
      })
    }

    return true
  }

  if (event.type === 'task.tools-applied') {
    const card = state.cards[event.cardId]

    if (card?.toolsRevision === event.data.revision) {
      card.toolsApplied = event.data.revision
      touch({
        card,
        event,
      })
    }

    return true
  }

  if (event.type === 'task.tools') {
    const card = state.cards[event.cardId]

    if (card) {
      card.tools = [...event.data.after]
      card.toolsRevision = event.id
      touch({
        card,
        event,
      })
    }

    return true
  }

  if (event.type === 'task.wait-resumed') {
    const card = state.cards[event.cardId]

    if (card?.wait?.id !== event.data.wait) {
      return true
    }

    applySteering({
      state,
      event: {
        ...event,
        type: 'task.steering.queued',
        data: { message: event.data.message },
      },
    })

    delete card.wait

    return true
  }

  if (event.type === 'task.held' || event.type === 'task.released') {
    const card = state.cards[event.cardId]

    if (card) {
      if (event.type === 'task.held') {
        card.workerAlarmReset = event.id

        if (card.workerAlarm?.kind === 'stopped') {
          delete card.workerAlarm
        }

        card.pause = {
          id: event.id,
          at: event.at,
          actor: event.actor,
          reason: event.data.reason,
        }
      } else if (card.pause?.id === event.data.hold) {
        delete card.pause
      }

      touch({
        card,
        event,
      })
    }

    return true
  }

  if (event.type === 'task.owner-ask') {
    const card = state.cards[event.cardId]

    if (card) {
      card.ask = [
        ...(card.ask ?? []),
        structuredClone(event.data),
      ]
      touch({
        card,
        event,
      })
    }

    return true
  }

  if (event.type === 'task.brief' || event.type === 'task.visibility') {
    const card = state.cards[event.cardId]

    if (card) {
      if (event.type === 'task.brief') {
        card.brief = event.data.after

        if (event.data.intent) {
          card.intent = event.data.intent
        }
      } else {
        card.hidden = event.data.after

        if (event.data.automatic) {
          card.expired = true
        } else {
          delete card.expired

          if (!event.data.after && doneSince({ card })) {
            card.keepDone = true
          }
        }
      }

      touch({
        card,
        event,
      })
    }

    return true
  }

  if (event.type === 'task.created') {
    const {
      key,
      title,
      project,
      base,
      brief,
      parentId,
      folder,
    } = event.data

    state.cards[event.cardId] = {
      id: event.cardId,
      key,
      title,
      ...(project ? { project } : {}),
      ...(base ? { base } : {}),
      ...(brief !== undefined ? {
        brief,
        initialPrompt: brief,
      } : {}),
      ...(event.data.hold ? {
        pause: {
          id: event.id,
          at: event.at,
          actor: event.actor,
          reason: event.data.hold,
        },
      } : {}),
      ask: event.data.ask ? [structuredClone(event.data.ask)] : [],
      titleSet: true,
      workspace: 'unassigned',
      tags: [],
      attention: [],
      links: [],
      sourceRefs: [],
      sessionIds: [],
      ...(parentId ? { parentId } : {}),
      ...(folder ? { folder } : {}),
      ...(event.data.workerLogDir ? { workerLogDir: event.data.workerLogDir } : {}),
      revision: 1,
      createdSeq: event.seq,
      createdAt: event.at,
      updatedSeq: event.seq,
      updatedAt: event.at,
    }

    if (event.data.rank !== undefined) {
      const created = state.cards[event.cardId]!
      created.rank = event.data.rank
      created.rankSeen = event.data.rank

      if (placedByChoice({
        state,
        card: created,
      })) {
        created.arranged = true
      }
    }

    if (event.data.unstarted) {
      state.cards[event.cardId]!.unstarted = event.data.unstarted
    }

    if (event.data.intent) {
      state.cards[event.cardId]!.intent = event.data.intent
    }

    state.keys[key] = event.cardId
    refreshTasks({
      state,
      ids: [event.cardId],
    })

    return true
  }

  if (event.type === 'task.deslop') {
    const card = state.cards[event.cardId]

    if (card) {
      card.deslop = event.data.after ?? undefined
      touch({
        card,
        event,
      })
    }

    return true
  }

  if (event.type === 'task.kind' || event.type === 'task.report' || event.type === 'task.report-reviewed' || event.type === 'task.landing') {
    const card = state.cards[event.cardId]

    if (!card) {
      return true
    }

    if (event.type === 'task.kind') {
      if (event.data.before === 'investigation' && event.data.after === 'build') {
        if (card.workerLog?.status?.code === 'done') {
          delete card.workerLog.status
        }
      }
    }

    if (event.type === 'task.landing' && event.data.after) {
      card.landing = event.data.after
    }

    if (event.type === 'task.landing' && !event.data.after) {
      delete card.landing
    }

    touch({
      card,
      event,
    })

    return true
  }

  return false
}
