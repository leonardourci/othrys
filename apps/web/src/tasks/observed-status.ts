import { withDeviceTimes } from '#web-shared/time.ts'
import { projectPause, runBlocker, stoppedByLimit, titanWaitsForAccount, workerWaitsForAccount } from '#pauses/gate.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import type { TitanState } from '#store/model.ts'
import type { Card } from '#tasks/model.ts'
import { cardStatus, statusLabel, type CardStatus } from '#tasks/card-status.ts'
import { knownCards, taskDone } from '#tasks/select.ts'
import type { CurrentAction } from '#chat/calls.ts'
import { harnessOf, PROVIDERS } from '#agents/providers.ts'
import { waitingCardInput } from '#workers/model.ts'
import type { PendingTurn } from '#web-agents/pending-turns.ts'

export interface ObservedStatus extends CardStatus {
  details: string
}

const CHAT_STATUS_KINDS = new Set<CardStatus['kind']>([
  'paused',
  'working',
  'needs-you',
  'error',
])

const statusLine = ({
  status,
  reason = status.reason,
}: {
  status: CardStatus
  reason?: string
}) => [
  statusLabel({ status }),
  reason,
].filter(Boolean).join(' · ')

export const liveStatusLabel = ({ status }: { status: ObservedStatus }) =>
  CHAT_STATUS_KINDS.has(status.kind) ? statusLine({
    status,
    reason: status.kind === 'paused' ? status.details : undefined,
  }) : undefined

export function observedStatus({
  card,
  state,
  action,
  pending,
}: {
  card?: Card
  state?: TitanState
  action?: CurrentAction
  pending?: PendingTurn
}): ObservedStatus {
  if (pending?.error) {
    return {
      kind: 'error',
      text: pending.error,
      details: pending.error,
    }
  }

  const status = card && cardStatus({
    card,
    cards: state && knownCards({ state }),
  })

  if (status?.kind === 'done') {
    return {
      ...status,
      details: status.text,
    }
  }

  const blocker = state && runBlocker({
    state,
    card,
  })
  const liftedByTry = state && !blocker ? runBlocker({
    state: {
      ...state,
      accountTries: undefined,
    },
    card,
  }) : undefined
  const pause = blocker ?? liftedByTry

  const activity = card?.sessionActivity ?? card?.activity
  const active = activity === 'working'
  const waitsForAccount = card && card.id !== TITAN_CARD
    ? workerWaitsForAccount({ card })
    : state && titanWaitsForAccount({ state })

  const stopped = stoppedByLimit({ card }) || !active

  if (pause && (!pause.account || liftedByTry || waitsForAccount && stopped)) {
    const reason = withDeviceTimes({ text: pause.reason })
    let paused = 'this task is paused'

    if (pause.account) {
      paused = pause.account
    } else if (state?.pause) {
      paused = 'Titan is stopped'
    } else if (card?.project && projectPause({
      pauses: state?.projectPauses,
      project: card?.project,
    })) {
      paused = `${card.project} is paused`
    }

    const tryWords = liftedByTry ? 'trying it now' : 'trying again by itself'

    return {
      kind: 'paused',
      text: 'waiting',
      reason: paused,
      until: pause.until ? Date.parse(pause.until) : undefined,
      details: pause.account ? `${reason} · ${tryWords}` : reason,
    }
  }

  const startingWorker = card?.replies?.some(reply => waitingCardInput({ reply }))

  if ((pending || startingWorker) && !active) {
    const openSession = card?.agent && activity === 'finished'
    const harness = harnessOf({ provider: card?.agent?.provider })
    const received = openSession ? `waiting for ${PROVIDERS[harness].usageName}…` : 'starting…'
    const text = pending?.sending ? 'sending…' : received

    return {
      kind: 'working',
      state: 'working',
      text,
      details: text,
    }
  }

  if (!card || !status) {
    return {
      kind: 'not-started',
      text: 'not started',
      details: 'not started',
    }
  }

  const startingSession = active && status.kind === 'not-started'

  if (status.kind === 'working' || startingSession) {
    const tools = hasRunningTools({
      action,
      workingSince: card.workingSince,
    })
    const text = tools ? 'working' : 'thinking'

    return {
      ...status,
      kind: 'working',
      state: 'working',
      text,
      details: text,
    }
  }

  const awaited = status.kind === 'not-started' && state ? openPrerequisite({
    card,
    state,
  }) : undefined
  const shown = awaited ? {
    kind: 'waiting',
    text: 'waiting',
    reason: awaited.title,
  } : status

  return {
    ...shown,
    details: statusLine({ status: shown }),
  }
}

function openPrerequisite({
  card,
  state,
}: {
  card: Card
  state: TitanState
}): Card | undefined {
  const cards = knownCards({ state })

  return card.prerequisites?.map(id => cards[id]).find(task => task && !taskDone({ card: task }))
}

function hasRunningTools({
  action,
  workingSince,
}: {
  action?: CurrentAction
  workingSince?: string
}): boolean {
  if (action?.work) {
    return action.work.runningTools.length > 0
  }

  if (!action || action.done || !action.calls.length) {
    return false
  }

  const transcriptPredatesTurn = action.at !== undefined && workingSince !== undefined
    && Date.parse(action.at) < Date.parse(workingSince)

  return !transcriptPredatesTurn
}
