import { stopCause, type StopCause } from './activity.ts'
import { keysWhere } from '#store/draft.ts'
import { statSync } from 'node:fs'
import { decided } from '#store/decision.ts'
import type { Decision, TitanEvent, TitanState, SourceRef, SessionRun } from '#store/model.ts'
import type { Card, PushFields } from '#tasks/model.ts'
import { base, type Meta } from '#cli/command-meta.ts'
import { isStaleSource, sameSource, offerTitle } from '#tasks/events.ts'
import { refreshTasks } from '#tasks/refresh.ts'
import { touch } from '#tasks/touch.ts'
import { checkRevision } from '#tasks/push-rules.ts'
import { sessionId, rootSessionId, projectSession, sessionTask, memoryOnlySession } from './session-attachments.ts'
import type { AgentSession } from './model.ts'
import { ownerInputUuid } from '#agents/input.ts'
import { completedOutcome } from '#tasks/delivery/model.ts'

export function isSessionSource({ source }: { source?: SourceRef }): boolean {
  return !source || [
    'hooks',
    'othrys',
    'transcript',
  ].includes(source.adapter)
}

export function recordTitanTurn({
  session,
  event,
}: {
  session: AgentSession
  event: TitanEvent
}): void {
  session.titanTurn = {
    id: event.id,
    seq: event.seq,
    resumes: event.id.startsWith('resume:') ? (session.titanTurn?.resumes ?? 0) + 1 : 0,
    finishedThrough: session.turnFinishedSeq ?? 0,
  }
}

function recordTurn({
  session,
  event,
  activity,
  transcript,
}: {
  session: AgentSession
  event: TitanEvent
  activity: string
  transcript: boolean
}): void {
  if (session.agent.host !== 'othrys' || session.agent.agentId) {
    return
  }

  const wasWorking = session.sessionActivity === 'working'
  const continuesRecordedResume = transcript && wasWorking && session.turn?.id.startsWith('resume:') === true
  const newResume = event.id.startsWith('resume:') && session.turn?.id !== event.id && !continuesRecordedResume

  if (activity === 'working' && (!wasWorking || !session.turn || newResume)) {
    session.turn = {
      id: event.id,
      seq: event.seq,
      resumes: event.id.startsWith('resume:') ? (session.turn?.resumes ?? 0) + 1 : 0,
      finishedThrough: session.turnFinishedSeq ?? 0,
    }
  }

  if (activity === 'finished' && (wasWorking || session.turnFinishedSeq === undefined)) {
    session.turnFinishedSeq = event.seq
  }
}

function sessionActivity({
  target,
  activity,
  at,
  seq,
  cause,
  error,
}: {
  target: Pick<Card, 'activity' | 'sessionActivity' | 'workingSince' | 'turnStartedAt' | 'turnEndedSeq' | 'turnEndedAt' | 'stopCause' | 'stoppedAt' | 'turnError'>
  activity: string
  at: string
  seq: number
  cause?: StopCause
  error?: string
}): void {
  target.activity = activity

  if (activity === 'working') {
    delete target.turnEndedAt
    delete target.stopCause
    delete target.turnError

    if (target.sessionActivity !== 'working' || !target.workingSince) {
      target.workingSince = at
      target.turnStartedAt = at
    }
  } else {
    if (target.sessionActivity === 'working' || !target.turnEndedAt) {
      target.turnEndedSeq = seq
      target.turnEndedAt = at
    }

    delete target.workingSince

    target.stopCause ??= cause

    if (cause === 'failed' && error) {
      target.turnError = error
    }
  }

  if (activity === 'ended') {
    target.stoppedAt = at
  } else {
    delete target.stoppedAt
  }

  target.sessionActivity = activity
}

const sessionWorking = ({ session }: { session: AgentSession }) =>
  (session.sessionActivity ?? session.activity) === 'working'

export function endChildSessions({
  state,
  root,
  at,
  seq,
}: {
  state: TitanState
  root: string
  at: string
  seq: number
}): void {
  const sessions = state.sessions ?? {}
  const working = keysWhere({
    record: sessions,
    matches: ({ value }) => Boolean(value.agent.agentId) && sessionWorking({ session: value })
      && rootSessionId({ agent: value.agent }) === root,
  })

  for (const id of working) {
    sessionActivity({
      target: sessions[id]!,
      activity: 'ended',
      at,
      seq,
    })
  }
}

export function staleChildSessions({ state }: { state: TitanState }): AgentSession[] {
  const sessions = state.sessions ?? {}

  return Object.values(sessions).filter(child => {
    if (!child.agent.agentId || !sessionWorking({ session: child })) {
      return false
    }

    const root = sessions[rootSessionId({ agent: child.agent })]
    const rootWorking = root !== undefined && sessionWorking({ session: root })
    const card = root?.taskId ? state.cards[root.taskId] : undefined
    const cardClosed = completedOutcome({ outcome: card?.outcome })

    return !rootWorking || cardClosed
  })
}

function transcriptSize({ agent }: { agent: AgentSession['agent'] }): number | undefined {
  if (!agent.transcriptPath) {
    return undefined
  }

  try {
    return statSync(agent.transcriptPath).size
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined
    }

    throw error
  }
}

export function turnChange({
  session,
  agent,
  activity,
  eventId,
}: {
  session?: AgentSession
  agent: AgentSession['agent']
  activity: string
  eventId?: string
}): boolean {
  const resumed = eventId?.startsWith('resume:') === true
  const firstHostedTurn = activity === 'working' && session?.turn === undefined && agent.host === 'othrys' && !agent.agentId

  return activity !== session?.sessionActivity || resumed || firstHostedTurn
}

function sessionRun({
  session,
  fields,
  source,
  eventId,
  cost,
}: {
  session?: AgentSession
  fields: PushFields & { agent: AgentSession['agent'] }
  source?: SourceRef
  eventId?: string
  cost?: number
}): SessionRun | undefined {
  const activity = fields.activity
  const agent = fields.agent

  if (typeof activity !== 'string') {
    return undefined
  }

  if (cost === undefined && !turnChange({
    session,
    agent,
    activity,
    eventId,
  })) {
    return undefined
  }

  const run: SessionRun = {
    session: sessionId({ agent }),
    harness: agent.provider,
  }
  const settings = fields.settings ?? session?.settings
  const model = settings?.model
  const effort = settings?.effort
  const transcriptPos = source?.adapter === 'transcript' ? source.generation : transcriptSize({ agent })

  if (model) {
    run.model = model
  }

  if (effort) {
    run.effort = effort
  }

  if (agent.account) {
    run.account = agent.account
  }

  if (transcriptPos !== undefined) {
    run.transcriptPos = transcriptPos
  }

  if (cost !== undefined) {
    run.cost = cost
  }

  return run
}

export function decideSessionFacts({
  state,
  fields,
  source,
  meta,
  task,
  session,
  key,
  cost,
}: {
  state: TitanState
  fields: PushFields & { agent: AgentSession['agent'] }
  source?: SourceRef
  meta: Meta
  task?: Card
  session?: AgentSession
  key?: string
  cost?: number
}): Decision {
  const agent = fields.agent
  const owner = task ?? sessionTask({
    state,
    agent,
  })

  if (owner) {
    checkRevision({
      card: owner,
      ifRevision: meta.ifRevision,
    })
  }

  if (source && isStaleSource({
    card: session,
    source,
  })) {
    return { skipped: 'stale' }
  }

  const known = session ?? state.sessions?.[sessionId({ agent })]
  const saved = owner !== undefined || (known !== undefined && !memoryOnlySession({
    state,
    session: known,
  }))
  const run = saved ? sessionRun({
    session: known,
    fields,
    source,
    eventId: meta.id,
    cost,
  }) : undefined

  return decided({
    state,
    meta,
    event: {
      ...base({
        state,
        meta,
        cardId: owner?.id ?? '$sessions',
      }),
      type: 'session.observed',
      data: {
        key,
        run,
        fields: {
          ...fields,
          agent,
        },
        source,
        task: owner?.id,
        before: { attention: owner?.attention ?? session?.attention ?? [] },
      },
    },
  })
}

export function sessionTaskFields({ fields }: { fields: PushFields }): PushFields {
  return Object.fromEntries(Object.entries(fields).filter(([field]) => [
    'title',
    'autoTitle',
    'project',
    'workspace',
    'tags',
    'folder',
    'parentId',
    'rank',
  ].includes(field)))
}

export function applySessionFacts({
  state,
  event,
}: {
  state: TitanState
  event: Extract<import('#store/model.ts').TitanEvent, { type: 'session.observed' }>
}): void {
  if ('session' in event.data) {
    const session = state.sessions?.[event.data.session]

    if (!session) {
      return
    }

    applySessionFacts({
      state,
      event: {
        ...event,
        data: {
          fields: {
            agent: session.agent,
            activity: event.data.activity,
            attention: event.data.attention,
          },
        },
      },
    })

    return
  }

  const {
    fields,
    source,
  } = event.data
  const id = sessionId({ agent: fields.agent })

  if (!state.sessions) {
    state.sessions = {}
  }

  let session = state.sessions[id]

  if (source && isStaleSource({
    card: session,
    source,
  })) {
    return
  }

  if (!session) {
    let via: NonNullable<AgentSession['launch']>['via'] = 'hooks'

    if (fields.agent.host) {
      via = 'othrys'
    }

    const task = state.cards[event.data.task ?? '']
    const canAttach = task && !fields.agent.agentId && !task.agent && !task.sessionIds?.length

    session = {
      id,
      createdBy: event.id,
      agent: { ...fields.agent },
      originCardId: event.data.task ?? '',
      taskId: canAttach ? task.id : null,
      attention: [],
      sourceRefs: [],
      launch: {
        via,
        at: event.at,
        folder: fields.agent.cwd,
        harness: fields.agent.provider,
      },
    }
    state.sessions[id] = session
  }

  if (event.data.run?.transcriptPos !== undefined) {
    session.transcriptPos = event.data.run.transcriptPos
  }

  session.agent = {
    ...session.agent,
    ...fields.agent,
  }

  const activityAt = source?.observedAt ?? event.at
  const previousActivityAt = session.activityObservedAt
  const fileOrdered = source?.adapter === 'transcript' && source.instanceId !== undefined
    && source.generation !== undefined
  const staleActivity = !fileOrdered && previousActivityAt !== undefined
    && Date.parse(activityAt) < Date.parse(previousActivityAt)

  if (source) {
    session.sourceRefs = [
      ...session.sourceRefs.filter(known => !sameSource({
        a: known,
        b: source,
      })),
      { ...source },
    ]

    if (!session.lastSeen || Date.parse(event.at) >= Date.parse(session.lastSeen)) {
      session.lastSeen = event.at
    }
  }

  if (fields.title !== undefined) {
    session.title = fields.title ?? session.autoTitle?.text
    session.titleSet = fields.title !== null
  }

  if (fields.autoTitle) {
    offerTitle({
      card: session,
      next: fields.autoTitle,
    })
  }

  if (fields.settings !== undefined) {
    session.settings = fields.settings ?? undefined
  }

  if (fields.terminal !== undefined) {
    session.terminal = { ...fields.terminal }
  }

  if (fields.attention !== undefined && !staleActivity) {
    session.attention = fields.attention.map(item => ({ ...item }))
  }

  if (typeof fields.activity === 'string' && !staleActivity) {
    const ended = [
      'finished',
      'interrupted',
      'ended',
    ].includes(fields.activity)
    const changed = fields.activity !== session.sessionActivity

    if (ended && changed && state.titanSessions?.includes(session.id)) {
      state.nativeTimes = [
        ...state.nativeTimes ?? [],
        {
          seq: event.seq,
          at: event.at,
        },
      ]
    }

    recordTurn({
      session,
      event,
      activity: fields.activity,
      transcript: source?.adapter === 'transcript',
    })
    sessionActivity({
      target: session,
      error: fields.turnError,
      activity: fields.activity,
      at: event.at,
      seq: event.seq,
      cause: stopCause({
        id: event.id,
        actor: event.actor,
        activity: fields.activity,
      }),
    })
    session.activityObservedAt = activityAt

    if (ended && !fields.agent.agentId) {
      endChildSessions({
        state,
        root: session.id,
        at: event.at,
        seq: event.seq,
      })
    }
  }

  if (fileOrdered && state.config?.titan.session === session.id) {
    const input = source.cursor && state.titanMessages?.find(message =>
      ownerInputUuid({ id: message.id }) === source.cursor)
    const inputSeq = input && state.eventIds[input.id]

    if (fields.activity === 'working' && input && typeof inputSeq === 'number') {
      recordTitanTurn({
        session,
        event: {
          ...event,
          id: `${input.id}:hosted`,
          seq: inputSeq,
        },
      })
    } else if (fields.activity === 'working' && event.id.startsWith('resume:')) {
      recordTitanTurn({
        session,
        event,
      })
    }

    if (fields.activity === 'finished' && session.titanTurn) {
      session.turnFinishedSeq = session.titanTurn.seq
    }
  }

  projectSession({
    state,
    session,
  })
  const assigned = sessionTask({
    state,
    agent: session.agent,
  })
  const task = state.cards[event.data.task ?? ''] ?? assigned

  if (assigned && assigned.id !== task?.id) {
    touch({
      card: assigned,
      event,
    })
  }

  if (task) {
    if (event.data.task === task.id) {
      const {
        title,
        project,
        workspace,
        tags,
        folder,
        parentId,
        rank,
      } = sessionTaskFields({ fields })

      if (title !== undefined) {
        task.title = title ?? task.autoTitle?.text ?? task.key
        task.titleSet = title !== null
      }

      if (fields.autoTitle) {
        offerTitle({
          card: task,
          next: fields.autoTitle,
        })
      }

      if (workspace !== undefined) {
        task.workspace = workspace
      }

      if (tags !== undefined) {
        task.tags = [...tags]
      }

      for (const [
        field,
        value,
      ] of Object.entries({
          project,
          folder,
          parentId,
          rank,
        })) {
        if (value === null) {
          delete task[field as 'project' | 'folder' | 'parentId' | 'rank']
        } else if (value !== undefined) {
          Object.assign(
            task,
            { [field]: value },
          )
        }
      }
    }

    touch({
      card: task,
      event,
    })
  }

  refreshTasks({
    state,
    ids: [
      task?.id,
      assigned?.id,
    ],
  })
}

export function sessionFields({
  event,
  state,
}: {
  event: import('#store/model.ts').TitanEvent
  state?: TitanState
}): PushFields | undefined {
  if (event.type === 'session.observed') {
    if ('fields' in event.data) {
      return event.data.fields
    }

    return {
      activity: event.data.activity,
      attention: event.data.attention,
      agent: state?.sessions?.[event.data.session]?.agent,
    }
  }

  return event.type === 'task.edited' ? event.data : undefined
}
