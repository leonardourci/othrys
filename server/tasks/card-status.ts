import type { Card, TaskStatus } from './model.ts'
import type { AgentSession } from '#workers/model.ts'
import { agentActivity } from '#workers/activity.ts'
import { completedOutcome } from '#tasks/delivery/model.ts'

export interface CardStatus {
  state?: TaskStatus
  kind: string
  text: string
  at?: string
}

export function cardStatus({
  card,
  cards,
  sessions,
  sessionsWithWorkingChild,
}: {
  card: Card
  cards?: Record<string, Card>
  sessions?: Record<string, AgentSession>
  sessionsWithWorkingChild?: ReadonlySet<string>
}): CardStatus {
  if (card.needsYou) {
    return {
      kind: 'needs-you',
      state: 'needs_you',
      text: 'needs you',
    }
  }

  const outcome = card.outcome

  // A closed card is done whatever a stale sub-agent session says; its own session working again reopens it.
  if (outcome && completedOutcome({ outcome }) && agentActivity({
    card,
    cards,
    sessions,
    sessionsWithWorkingChild,
    ownSessionOnly: true,
  }) !== 'working') {
    return {
      kind: 'done',
      state: 'done',
      text: outcome.state,
      at: card.doneAt,
    }
  }

  const activity = agentActivity({
    card,
    cards,
    sessions,
    sessionsWithWorkingChild,
  })

  if (activity === 'working') {
    return {
      kind: 'working',
      state: 'working',
      text: 'running',
      at: card.workingSince,
    }
  }

  const parked = Boolean(card.queue || card.hold || card.wait)

  if (activity === 'finished' || parked) {
    return {
      kind: 'finished',
      text: 'idle',
    }
  }

  if (activity === 'stopped') {
    return {
      kind: 'stopped',
      text: 'ended',
      at: card.stoppedAt,
    }
  }

  return {
    kind: card.agent ? 'unknown' : 'not-started',
    text: card.agent ? 'activity unknown' : noWorkerText({ card }),
  }
}

const neverStarted = ({ card }: { card: Card }) => !card.agent && !card.launch

function noWorkerText({ card }: { card: Card }): string {
  if (!neverStarted({ card })) {
    return 'no worker assigned'
  }

  return card.unstarted ? `not started: ${card.unstarted}` : 'not started, no reason given'
}

export function workerGap({ card }: { card: Card }): string {
  const waitShown = Boolean(card.hold || card.wait || card.queue || card.prerequisites?.length)

  return neverStarted({ card }) && !waitShown ? `none: ${noWorkerText({ card })}` : 'none'
}

export const statusLabel = ({ status }: { status: CardStatus }) => {
  return status.text.replace(
    /^./,
    c => c.toUpperCase(),
  )
}

interface CardUpdate {
  text: string
  at: string
  source: 'note' | 'reminder'
}

export function currentState({
  card,
  workerOnly = false,
}: {
  card: Card
  workerOnly?: boolean
}): CardUpdate | undefined {
  if (card.needsYou && !workerOnly) {
    return {
      text: card.needsYou.text,
      at: card.needsYou.at,
      source: 'note',
    }
  }

  const line = card.workerLog?.latest
  const workerUpdate = line ? {
    text: line.code === 'invalid' ? `Invalid worker.log line: ${line.text}` : line.text,
    at: line.at,
    source: 'note' as const,
  } : undefined

  if (workerUpdate || workerOnly) {
    return workerUpdate
  }

  const reminder = card.reminder

  return reminder?.dueAt ? {
    text: 'Reminder due',
    at: reminder.dueAt,
    source: 'reminder',
  } : undefined
}
