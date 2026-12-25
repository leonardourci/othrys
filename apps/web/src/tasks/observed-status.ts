import { withDeviceTimes } from '#web-shared/time.ts'
import { projectPause, runBlocker, titanWaitsForAccount, workerWaitsForAccount } from '#pauses/gate.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import type { TitanState } from '#core/model.ts'
import type { Card } from '#tasks/model.ts'
import { cardStatus, statusLabel, type CardStatus } from '#tasks/card-status.ts'
import { knownCards } from '#tasks/select.ts'
import type { CurrentAction } from '#titan/calls.ts'
import { harnessOf, PROVIDERS } from '#workers/providers.ts'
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

export const liveStatusLabel = ({ status }: { status: CardStatus }) =>
  CHAT_STATUS_KINDS.has(status.kind) ? statusLabel({ status }) : undefined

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

  const pause = state && runBlocker({
    state,
    card,
  })

  const activity = card?.sessionActivity ?? card?.activity
  const active = activity === 'working'
  const waitsForAccount = card && card.id !== TITAN_CARD
    ? workerWaitsForAccount({ card })
    : state && titanWaitsForAccount({ state })

  if (pause && (!pause.account || waitsForAccount && !active)) {
    const reason = withDeviceTimes({ text: pause.reason })
    let text = 'Paused · conversation kept'

    if (pause.account) {
      text = `Waiting · ${reason} · trying again every few minutes`
    } else if (state?.pause) {
      text = 'Waiting · Titan is stopped'
    } else if (card?.project && projectPause({
      pauses: state?.projectPauses,
      project: card?.project,
    })) {
      text = `Waiting · ${card.project} is paused`
    }

    return {
      kind: 'paused',
      text,
      details: reason,
    }
  }

  const startingWorker = card?.replies?.some(reply => waitingCardInput({ reply }))

  if ((pending || startingWorker) && !active) {
    const openSession = card?.agent && activity === 'finished'
    const harness = harnessOf({ provider: card?.agent?.provider })
    const text = openSession ? `waiting for ${PROVIDERS[harness].usageName}…` : 'starting…'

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

  return {
    ...status,
    details: status.text,
  }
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
