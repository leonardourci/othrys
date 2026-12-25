import type { AgentSession } from './model.ts'
import type { Card } from '#tasks/model.ts'
import { rootSessionId } from './session-attachments.ts'
import { ownerActor, TITAN_ACTOR } from '#core/actors.ts'

export const REFUSED_TURN = 'hook:turn-refused:'

export type StopCause = 'owner' | 'titan' | 'failed' | 'died'

// What cut a turn short, from the event that ended it; undefined when it ended by itself or nothing saved says more.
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

export function findSessionsWithWorkingChild({
  sessions,
}: {
  sessions: Record<string, AgentSession>
}): Set<string> {
  const workingChildren = Object.values(sessions).filter(child =>
    child.agent.agentId && (child.sessionActivity ?? child.activity) === 'working')

  return new Set(workingChildren.map(child => rootSessionId({ agent: child.agent })))
}

// A worker whose session ended is stopped, so a dead job never reads as active.
export function agentActivity({
  card,
  cards,
  sessions,
  sessionsWithWorkingChild,
  ownSessionOnly = false,
}: {
  card: Card
  cards?: Record<string, Card>
  sessions?: Record<string, AgentSession>
  sessionsWithWorkingChild?: ReadonlySet<string>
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
    ? (sessionsWithWorkingChild ?? findSessionsWithWorkingChild({ sessions })).has(parent)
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
