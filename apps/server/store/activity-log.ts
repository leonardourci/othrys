import { REFUSED_TURN, stopCause } from '#workers/activity.ts'
import { migrateLegacyQuestions } from './legacy-questions.ts'
import { finishLoading } from './loading.ts'
import { lstatSync } from 'node:fs'
import { appendLog, readLogSteps, type LogEntry, type LogFact, type LogPosition } from './log.ts'
import type { AgentSession } from '#workers/model.ts'
import { projectSession, sessionId } from '#workers/session-attachments.ts'
import { refreshTasks } from '#tasks/refresh.ts'
import { sessionFields } from '#workers/session-facts.ts'
import { log } from '#diagnostics/diagnostics.ts'
import { durableEvent } from './event-policy.ts'
import type { TitanEvent, TitanState } from './model.ts'
import { author, nativeDecision, nativeReferences, type NativeFact } from './native-state.ts'
import type { NativePositions } from './native-positions.ts'

const ACTIVITY_FILE = 'activity.log'

const RESTORED_TURN_FIELDS = [
  'turn',
  'titanTurn',
  'turnFinishedSeq',
  'turnStartedAt',
  'turnEndedSeq',
  'turnEndedAt',
  'stopCause',
  'turnError',
  'transcriptPos',
  'activity',
  'sessionActivity',
  'activityObservedAt',
  'workingSince',
  'lastSeen',
  'stoppedAt',
  'sourceRefs',
  'agent',
] as const satisfies readonly (keyof AgentSession)[]

export interface ActivityEntry extends LogEntry {
  event: NonNullable<NativeFact['event']>
  sessions: Record<string, AgentSession>
}

export interface ActivityLog {
  path: string
  position: LogPosition
  entries: ActivityEntry[]
  unreadable?: boolean
}

export const isTurnRecord = ({ event }: { event: TitanEvent }) =>
  event.type === 'session.observed' && durableEvent({ event })

// KEEP: asked for every task at every read of events: `join` would check the whole path again each time.
export const activityPath = ({ dir }: { dir: string }) => `${dir}/${ACTIVITY_FILE}`

export function turnSession({
  event,
  state,
}: {
  event: TitanEvent
  state: TitanState
}): AgentSession | undefined {
  const agent = sessionFields({
    event,
    state,
  })?.agent

  return agent && state.sessions?.[sessionId({ agent })]
}

export function turnFact({
  event,
  session,
  ids,
}: {
  event: TitanEvent
  session: AgentSession
  ids: NativePositions
}): LogFact {
  const saved = nativeReferences({
    value: { sessions: { [session.id]: session } },
    ids,
  }) as { sessions: Record<string, AgentSession> }

  return {
    at: event.at,
    by: author({ actor: event.actor }),
    t: 'activity',
    id: event.id,
    event: nativeDecision({
      event,
      ids,
    }),
    sessions: saved.sessions,
  }
}

export function* readActivitySteps({
  path,
  readOnly,
  cached,
}: {
  path: string
  readOnly: boolean
  cached?: ActivityLog
}): Generator<void, ActivityLog> {
  if (cached?.unreadable) {
    return cached
  }

  const entries: ActivityEntry[] = []

  try {
    if (cached) {
      const size = lstatSync(
        path,
        { throwIfNoEntry: false },
      )?.size ?? 0

      if (cached.position.bytes === size) {
        return cached
      }
    }

    const position = yield* readLogSteps({
      path,
      readOnly,
      accept: ({ entry }) => {
        if (entry.t !== 'activity' || !entry.event || typeof entry.event !== 'object'
          || !entry.sessions || typeof entry.sessions !== 'object' || Array.isArray(entry.sessions)
          || Object.values(entry.sessions).some(session => !session || typeof session !== 'object'
            || typeof session.id !== 'string' || !session.agent || typeof session.agent !== 'object')) {
          throw new Error(`invalid turn record ${entry.id}`)
        }

        entries.push(entry as ActivityEntry)
      },
    })

    return {
      path,
      position,
      entries,
    }
  } catch (error) {
    log({
      level: 'error',
      operation: 'activity.read',
      name: path,
      error,
    })

    return {
      path,
      position: {
        bytes: 0,
        n: 0,
      },
      entries: [],
      unreadable: true,
    }
  }
}

export function readActivity({ ...options }: Parameters<typeof readActivitySteps>[0]): ActivityLog {
  return finishLoading({ steps: readActivitySteps(options) })
}

export function appendActivity({
  activity,
  facts,
}: {
  activity: ActivityLog
  facts: LogFact[]
}): void {
  if (activity.unreadable) {
    return
  }

  const first = activity.position.n
  activity.position = appendLog({
    path: activity.path,
    after: activity.position,
    entries: facts,
  })
  facts.forEach((
    fact,
    index,
  ) => {
    activity.entries.push({
      ...fact,
      n: first + index + 1,
    } as ActivityEntry)
  })
}

export function restoreTurns({
  state,
  entries,
  ids,
}: {
  state: TitanState
  entries: ActivityEntry[]
  ids: NativePositions
}): void {
  const latest = new Map<string, {
    at: string
    session: AgentSession
  }>()

  for (const entry of entries) {
    const restored = nativeReferences({
      value: { sessions: entry.sessions },
      ids,
      restore: true,
    }) as { sessions: Record<string, AgentSession> }

    for (const [
      id,
      session,
    ] of Object.entries(restored.sessions)) {
      const working = (session.sessionActivity ?? session.activity) === 'working'
      session.turnStartedAt ??= working ? session.workingSince ?? entry.at
        : latest.get(id)?.session.turnStartedAt ?? session.launch?.at

      if (!working) {
        session.turnEndedAt ??= entry.at
        session.stopCause ??= latest.get(id)?.session.stopCause ?? stopCause({
          id: entry.id,
          actor: entry.event.actor,
          activity: session.sessionActivity,
        })
      }

      latest.set(
        id,
        {
          at: entry.at,
          session,
        },
      )
    }
  }

  for (const [
    id,
    record,
  ] of latest) {
    const sessions = state.sessions ?? {}
    state.sessions = sessions
    const session = sessions[id]

    if (!session) {
      sessions[id] = record.session
      continue
    }

    if (session.launch !== undefined && record.at < session.launch.at) {
      continue
    }

    session.attention = [
      ...session.attention.filter(item => !item.key.startsWith(REFUSED_TURN)),
      ...record.session.attention.filter(item => item.key.startsWith(REFUSED_TURN)),
    ]

    for (const field of RESTORED_TURN_FIELDS) {
      if (record.session[field] === undefined) {
        delete session[field]
      } else {
        Object.assign(
          session,
          { [field]: record.session[field] },
        )
      }
    }
  }

  migrateLegacyQuestions({ state })

  for (const session of Object.values(state.sessions ?? {})) {
    projectSession({
      state,
      session,
    })
  }

  refreshTasks({ state })
}
