import type { Card, TaskStatus } from './model.ts'
import type { AgentSession } from '#workers/model.ts'
import { agentActivity, type StopCause } from '#workers/activity.ts'
import { waitingUntil } from './worker-wait.ts'
import { completedOutcome } from '#tasks/delivery/model.ts'

export interface CardStatus {
  state?: TaskStatus
  kind: string
  text: string
  // What the word is about: what a task waits for, what blocks it or what stopped it.
  reason?: string
  // When the wait it names is over, in milliseconds.
  until?: number
  at?: string
}

const STOP_REASONS: Record<StopCause, string> = {
  owner: 'by you',
  titan: 'by Titan',
  failed: 'the turn failed',
  died: 'the agent died',
}
const QUOTA_STOP = 'quota:'
const WAIT_TIME = /\s*\buntil\s+\S.*$/i
const WAIT_PARTY = /^(Titan|owner):/

export const stoppedByQuota = ({ card }: { card: Card }) =>
  card.interruptedWork?.id.startsWith(QUOTA_STOP) === true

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

  if (stoppedByQuota({ card })) {
    return {
      kind: 'waiting',
      text: 'stopped',
      reason: 'the account ran out',
    }
  }

  const cause = activity ? card.stopCause : undefined

  if (cause || activity === 'stopped') {
    return {
      kind: cause === 'failed' || cause === 'died' ? 'failed' : 'stopped',
      text: 'stopped',
      reason: cause && STOP_REASONS[cause],
      at: card.stoppedAt ?? card.turnEndedAt,
    }
  }

  const said = workerSaid({ card })

  if (said) {
    return said
  }

  if (card.queue || card.wait) {
    return {
      kind: 'waiting',
      text: 'waiting',
      reason: card.wait ? cards?.[card.wait.task]?.title : 'its turn',
    }
  }

  if (activity === 'finished') {
    return {
      kind: 'idle',
      text: 'idle',
    }
  }

  return {
    kind: card.agent ? 'unknown' : 'not-started',
    text: card.agent ? 'activity unknown' : noWorkerText({ card }),
  }
}

// The worker's own last status line. A wait lasts until its next line; a block or a finished report until its next turn.
function workerSaid({ card }: { card: Card }): CardStatus | undefined {
  const latest = card.workerLog?.latest
  const line = latest?.code === 'waiting' ? latest : card.workerLog?.status

  if (line?.code === 'waiting') {
    const party = WAIT_PARTY.exec(line.text)?.[1]
    const until = waitingUntil({ line })
    const awaited = until === undefined ? line.text : line.text.replace(
      WAIT_TIME,
      '',
    )

    return {
      kind: 'waiting',
      text: 'waiting',
      reason: party === 'owner' ? 'you' : party ?? awaited,
      until,
    }
  }

  if (!line || Date.parse(line.at) < Date.parse(card.turnStartedAt ?? line.at)) {
    return undefined
  }

  if (line.code === 'blocked') {
    return {
      kind: 'blocked',
      text: 'blocked',
      reason: line.text,
    }
  }

  return line.code === 'done' ? {
    kind: 'finished',
    text: 'finished',
  } : undefined
}

export const neverStarted = ({ card }: { card: Card }) => !card.agent && !card.launch

function noWorkerText({ card }: { card: Card }): string {
  if (!neverStarted({ card })) {
    return 'no worker assigned'
  }

  return card.unstarted ? `not started: ${card.unstarted}` : 'not started'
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
