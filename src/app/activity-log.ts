import { join } from 'node:path'
import { appendLog, readLog, type LogEntry, type LogFact, type LogPosition } from '#store/log.ts'
import type { AgentSession } from '#workers/model.ts'
import { projectSession, sessionId } from '#workers/session-attachments.ts'
import { refreshTasks } from '#tasks/refresh.ts'
import { sessionFields } from '#workers/session-facts.ts'
import { log } from './diagnostics.ts'
import { durableEvent } from './event-policy.ts'
import type { TitanEvent, TitanState } from './model.ts'
import { author, nativeDecision, nativeReferences, type NativeFact } from './native-state.ts'
import type { NativePositions } from './native-positions.ts'

export const ACTIVITY_FILE = 'activity.log'

// The session fields a turn record changes; a restart sets them on a saved session from its last record.
const TURN_FIELDS = [
  'turn',
  'titanTurn',
  'turnFinishedSeq',
  'turnStartedAt',
  'turnEndedSeq',
  'transcriptPos',
  'activity',
  'sessionActivity',
  'activityObservedAt',
  'workingSince',
  'lastSeen',
  'stoppedAt',
  'sourceRefs',
] as const satisfies readonly (keyof AgentSession)[]

export interface ActivityEntry extends LogEntry {
  event: NonNullable<NativeFact['event']>
  sessions: Record<string, AgentSession>
}

export interface ActivityLog {
  path: string
  position: LogPosition
  entries: ActivityEntry[]
  // Set when the file could not be read; nothing more is appended to it.
  broken?: boolean
}

export const isTurnRecord = ({ event }: { event: TitanEvent }) =>
  event.type === 'session.observed' && durableEvent({ event })

export const activityPath = ({ dir }: { dir: string }) => join(
  dir,
  ACTIVITY_FILE,
)

// The session a turn record belongs to, and the task or Titan whose activity.log holds it.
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

export function readActivity({
  path,
  readOnly,
}: {
  path: string
  readOnly: boolean
}): ActivityLog {
  const entries: ActivityEntry[] = []

  try {
    const position = readLog({
      path,
      readOnly,
      accept: ({ entry }) => {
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
      broken: true,
    }
  }
}

export function appendActivity({
  activity,
  facts,
}: {
  activity: ActivityLog
  facts: LogFact[]
}): void {
  if (activity.broken) {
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

// Sets each saved session's turn fields from its last turn record unless a later launch replaced it, adds sessions only turn records hold, and mirrors both onto their tasks.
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
      projectSession({
        state,
        session: record.session,
      })
      continue
    }

    if (session.launch !== undefined && record.at < session.launch.at) {
      continue
    }

    for (const field of TURN_FIELDS) {
      if (record.session[field] === undefined) {
        delete session[field]
      } else {
        Object.assign(
          session,
          { [field]: record.session[field] },
        )
      }
    }

    projectSession({
      state,
      session,
    })
  }

  refreshTasks({ state })
}
