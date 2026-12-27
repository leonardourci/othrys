import type { AgentSession } from './model.ts'
import type { Card } from '#tasks/model.ts'
import { rootSessionId } from './session-attachments.ts'
import { ownerActor, TITAN_ACTOR } from '#titan/actors.ts'

export const REFUSED_TURN = 'hook:turn-refused:'

export type StopCause = 'owner' | 'titan' | 'failed' | 'died'

export function stopCause({
  id,
  actor,
  activity,
}: {
  id: string
  actor?: string
  activity?: string
}): StopCause | undefined {
  if (id.endsWith(':died')) {
    return 'died'
  }

  if (id.endsWith(':failed')) {
    return 'failed'
  }

  if (activity !== 'interrupted' || !actor) {
    return undefined
  }

  if (actor === TITAN_ACTOR) {
    return 'titan'
  }

  return ownerActor({ actor }) ? 'owner' : undefined
}

export const wasInterrupted = ({ card }: { card?: Pick<Card, 'activity' | 'sessionActivity'> }) =>
  (card?.sessionActivity ?? card?.activity) === 'interrupted'

// KEEP: Othrys starts such a worker with nothing by itself; the next message or a Start does.
export const stoppedOnRequest = ({ card }: { card: Pick<Card, 'activity' | 'sessionActivity' | 'stopCause'> }) =>
  wasInterrupted({ card }) && (card.stopCause === 'owner' || card.stopCause === 'titan')

type Sessions = Record<string, AgentSession>

const parentsWithWorkingChildBySessions = new WeakMap<Sessions, ReadonlySet<string>>()

// KEEP: the result is cached per sessions object, so every session change must replace that object, never edit it in place.
function findSessionsWithWorkingChild({ sessions }: { sessions: Sessions }): ReadonlySet<string> {
  const known = parentsWithWorkingChildBySessions.get(sessions)

  if (known) {
    return known
  }

  const workingChildren = Object.values(sessions).filter(child =>
    child.agent.agentId && (child.sessionActivity ?? child.activity) === 'working')
  const found = new Set(workingChildren.map(child => rootSessionId({ agent: child.agent })))
  parentsWithWorkingChildBySessions.set(
    sessions,
    found,
  )

  return found
}

// A worker whose session ended is stopped, so a dead job never reads as active.
export function agentActivity({
  card,
  cards,
  sessions,
  ownSessionOnly = false,
}: {
  card: Card
  cards?: Record<string, Card>
  sessions?: Record<string, AgentSession>
  ownSessionOnly?: boolean
}): 'working' | 'finished' | 'stopped' | undefined {
  const agent = card.agent

  if (!agent) {
    return undefined
  }

  const session = sessions?.[card.sessionIds?.[0] ?? '']
  const observed = session?.sessionActivity ?? session?.activity
  const activity = observed ?? card.sessionActivity ?? card.activity

  // The page has only shown cards, so it reads the server's answer instead.
  const childSeen = () => Object.values(cards ?? {}).some(child =>
    child.agent?.agentId && child.agent.provider === agent.provider
    && child.agent.sessionId === agent.sessionId
    && agentActivity({ card: child }) === 'working')
  const parent = rootSessionId({ agent })
  const observedChildWorking = sessions
    ? findSessionsWithWorkingChild({ sessions }).has(parent)
    : card.facts?.childWorking ?? childSeen()
  const childWorking = !agent.agentId && !ownSessionOnly && observedChildWorking

  if (activity === 'working' || childWorking) {
    return 'working'
  }

  if (activity === 'ended' || activity === 'interrupted') {
    return 'stopped'
  }

  return activity === 'finished' ? 'finished' : undefined
}
