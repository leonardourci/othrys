import { randomUUID } from 'node:crypto'
import { statSync } from 'node:fs'
import type { TitanEvent, TitanState } from '#core/model.ts'
import { author, type NativeFact, type NativeState } from '#core/native-state.ts'
import { projectPause } from '#pauses/gate.ts'
import { findSessionsWithWorkingChild } from '#workers/activity.ts'
import { cardStatus, neverStarted, type CardStatus } from './card-status.ts'
import type { Card } from './model.ts'

export const STATE_LINE = 'state'
export const NOT_STARTED = 'not started'
export const RUNNING = 'running'
export const IDLE = 'idle'
export const ENDED = 'ended'
const NEEDS_YOU = 'needs you'
const PAUSED = 'paused'
const QUOTA_STOP = 'quota:'

export interface SavedStatus {
  state: string
  at: string
}

export interface StateLine extends NativeFact {
  from: string
  to: string
  why: string
}

function stateWord({ status }: { status: CardStatus }): string {
  switch (status.kind) {
    case 'needs-you': return NEEDS_YOU
    case 'not-started': return NOT_STARTED
    case 'unknown': return 'unknown'
    default: return status.text
  }
}

function stateWords({ state }: { state: TitanState }): ({ card }: { card: Card }) => string {
  const sessionsWithWorkingChild = findSessionsWithWorkingChild({ sessions: state.sessions ?? {} })

  return ({ card }) => stateWord({
    status: cardStatus({
      card,
      cards: state.cards,
      sessions: state.sessions,
      sessionsWithWorkingChild,
    }),
  })
}

const fromPerson = ({ event }: { event: TitanEvent }) => [
  'owner',
  'titan',
].includes(author({ actor: event.actor }))

function needsYouReason({ card }: { card: Card }): string {
  if (!card.needsYou) {
    return 'Titan missed an update'
  }

  return card.needsYou.actor.startsWith('worker:') ? 'worker asked' : 'Titan asked'
}

function turnReason({
  to,
  card,
  state,
  turn,
}: {
  to: string
  card: Card
  state: TitanState
  turn: TitanEvent
}): string {
  if (card.interruptedWork?.id.startsWith(QUOTA_STOP)) {
    return 'account out'
  }

  const pause = state.pause ?? projectPause({
    pauses: state.projectPauses,
    project: card.project,
  })

  if (pause) {
    return PAUSED
  }

  if (to === ENDED) {
    return 'turn stopped'
  }

  return turn.id.endsWith(':failed') ? 'turn failed' : 'turn ended'
}

function changeReason({
  from,
  to,
  card,
  state,
  events,
}: {
  from: string
  to: string
  card: Card
  state: TitanState
  events: TitanEvent[]
}): {
  why: string
  cause?: TitanEvent
} {
  const latest = events.at(-1)
  const turn = events.findLast(event => event.type === 'session.observed')
  const person = events.findLast(event => fromPerson({ event }))

  if (to === NEEDS_YOU) {
    return {
      why: needsYouReason({ card }),
      cause: latest,
    }
  }

  if (to === PAUSED) {
    return {
      why: PAUSED,
      cause: latest,
    }
  }

  if (to === card.outcome?.state) {
    return {
      why: 'outcome',
      cause: person ?? latest,
    }
  }

  if (from === NEEDS_YOU && person) {
    return {
      why: author({ actor: person.actor }) === 'owner' ? 'owner answered' : 'Titan answered',
      cause: person,
    }
  }

  if (to === RUNNING) {
    return {
      why: turn?.id.startsWith('resume:') ? 'turn resumed' : 'turn started',
      cause: turn ?? latest,
    }
  }

  if (turn) {
    return {
      why: turnReason({
        to,
        card,
        state,
        turn,
      }),
      cause: turn,
    }
  }

  return {
    why: latest?.type ?? 'seen at the next save',
    cause: latest,
  }
}

// An agent Othrys runs stops with the server, so a turn from before this start ended at its transcript's last write.
function cutTurnEnd({
  card,
  state,
  openedAt,
}: {
  card: Card
  state: TitanState
  openedAt: string
}): string | undefined {
  const session = state.sessions?.[card.sessionIds?.[0] ?? '']
  const startedBefore = session?.turnStartedAt !== undefined && session.turnStartedAt < openedAt

  if (session?.agent.host !== 'othrys' || !startedBefore) {
    return undefined
  }

  const path = session.agent.transcriptPath
  const written = path ? statSync(
    path,
    { throwIfNoEntry: false },
  )?.mtime.toISOString() : undefined

  return written !== undefined && written < openedAt ? written : openedAt
}

export interface StateChange {
  scope: string
  fact: StateLine
  // When a task that never ran was created: this is then its first change.
  neverRanSince?: string
}

export function stateChanges({
  before,
  after,
  events,
  openedAt,
  saved,
}: {
  before: TitanState
  after: TitanState
  events: readonly TitanEvent[]
  openedAt: string
  saved({ scope }: { scope: string }): NativeState | undefined
}): StateChange[] {
  if (before.cards === after.cards && before.sessions === after.sessions) {
    return []
  }

  const wordBefore = stateWords({ state: before })
  const wordAfter = stateWords({ state: after })

  return Object.values(after.cards).flatMap(card => {
    const previous = saved({ scope: card.id })?.status
    const earlier = before.cards[card.id]
    const from = previous?.state ?? (earlier ? wordBefore({ card: earlier }) : NOT_STARTED)
    const to = wordAfter({ card })

    if (from === to) {
      return []
    }

    const {
      why,
      cause,
    } = changeReason({
      from,
      to,
      card,
      state: after,
      events: events.filter(event => event.cardId === card.id),
    })
    const cutAt = from === RUNNING && to === ENDED ? cutTurnEnd({
      card,
      state: after,
      openedAt,
    }) : undefined
    const changedAt = cutAt ?? cause?.at ?? new Date().toISOString()
    const at = previous && previous.at > changedAt ? previous.at : changedAt
    const status: SavedStatus = {
      state: to,
      at,
    }

    const firstChange = !previous && (!earlier || neverStarted({ card: earlier }))

    return [
      {
        scope: card.id,
        neverRanSince: firstChange ? card.createdAt ?? at : undefined,
        fact: {
          t: STATE_LINE,
          id: `state:${randomUUID()}`,
          at,
          by: cause ? author({ actor: cause.actor }) : 'daemon',
          from,
          to,
          why: cutAt ? 'Othrys stopped during this turn' : why,
          change: [
            {
              path: ['status'],
              value: status,
            },
          ],
        },
      },
    ]
  })
}
