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

export const isParked = ({ card }: { card: Card }) => Boolean(card.queue || card.pause || card.wait)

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

  const missed = missedUpdates({card})

  if (missed.length) {
    return {
      kind:'needs-you',
      state:'needs_you',
      text:missed.length === 1 ? 'Titan missed an update' : `Titan missed ${missed.length} updates`,
    }
  }

  const outcome = card.outcome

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

  if (card.pause) {
    return {
      kind: 'paused',
      text: 'paused',
      at: card.pause.at,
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

  if (activity === 'finished' || isParked({ card })) {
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

const missedUpdates = ({card}: {card:Card}) =>
  card.attention.filter(item => item.kind === 'unhandled-update')

export const neverStarted = ({ card }: { card: Card }) => !card.agent && !card.launch

function noWorkerText({ card }: { card: Card }): string {
  if (!neverStarted({ card })) {
    return 'no worker assigned'
  }

  return card.unstarted ? `not started: ${card.unstarted}` : 'not started, no reason given'
}

export function workerGap({ card }: { card: Card }): string {
  const waitShown = isParked({ card }) || Boolean(card.prerequisites?.length)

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

  const missed = workerOnly ? [] : missedUpdates({card})

  if (missed.length) {
    return {
      text:missed.map(item => item.text).filter(Boolean)
        .join(' · '),
      at:card.updatedAt,
      source:'note',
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
