import type { Card } from '#tasks/model.ts'
import type { TitanState } from '#store/model.ts'
import type { ThreadPage } from '#chat/transcripts-read.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { INTERRUPTED } from '#workers/session-attachments.ts'
import { createPendingResource } from '#web-shared/pending-intents.ts'
import { argument } from '#web-tasks/optimistic.ts'

interface TurnSend {
  card: string
  message?: string
  ownedByMessage?: boolean
  afterSeq: number
  wasWorking: boolean
  turnStartedAt?: string
  stoppedAt?: string
}

export interface PendingTurn {
  error?: string
  sending?: boolean
}

const observedTurn = ({
  cards,
  send,
}: {
  cards: Record<string, Card>
  send: TurnSend
}) => {
  const card = cards[send.card]

  if (!card) {
    return false
  }

  const working = (card.sessionActivity ?? card.activity) === 'working'
  const started = working && (!send.wasWorking || card.turnStartedAt !== send.turnStartedAt)
  const ended = (card.turnEndedSeq ?? 0) > send.afterSeq
  const stopped = card.stoppedAt !== undefined && card.stoppedAt !== send.stoppedAt

  return started || ended || stopped
}

export const createPendingTurns = ({ scope }: { scope: string }) => createPendingResource<
  Record<string, Card>, TurnSend
>({
  scope,
  confirmed: {},
  adapter: {
    project: ({ state }) => state,
    represented: ({
      state,
      intent,
    }) => observedTurn({
      cards: state,
      send: intent.patch,
    }),
  },
})

export function turnTarget({
  name,
  args,
  state,
}: {
  name: string
  args: string[]
  state: TitanState
}): string | undefined {
  if (name === 'titan' && args[0] === 'send' && argument({
    args,
    flag: '--task',
  }) === undefined) {
    return TITAN_CARD
  }

  let ref: string | undefined

  if (name === 'reply') {
    ref = args[0]
  } else if (name === 'task' && args[0] === 'send') {
    ref = args[1]
  }

  if (!ref) {
    return undefined
  }

  return state.keys[ref] ?? ref
}

export function pendingTurns({
  resource,
  titanStatus,
  offline = false,
  readThread,
}: {
  resource: ReturnType<typeof createPendingTurns>
  titanStatus?: TitanState['titanStatus']
  offline?: boolean
  readThread?({ card }: { card: string }): ThreadPage | null
}): Record<string, PendingTurn> {
  const snapshot = resource.snapshot()
  const latest = new Map<string, typeof snapshot.intents[number]>()

  for (const intent of snapshot.intents) {
    latest.set(
      intent.patch.card,
      intent,
    )
  }

  const pending: Record<string, PendingTurn> = {}

  for (const intent of latest.values()) {
    const card = snapshot.confirmed[intent.patch.card]
    const activity = card?.sessionActivity ?? card?.activity
    const titanFailed = intent.patch.card === TITAN_CARD && titanStatus?.state === 'down'
      && titanStatus.seq > intent.patch.afterSeq && activity !== 'working'
      && (card?.turnEndedSeq ?? 0) <= titanStatus.seq

    const interrupted = card?.attention.find(item => item.key === INTERRUPTED)
    const turnInterrupted = interrupted && activity === 'interrupted' && (card?.turnEndedSeq ?? 0) > intent.patch.afterSeq
    const reply = card?.replies?.find(reply => reply.id === intent.patch.message)
    const currentFailure = reply?.state === 'failed' && (reply.updatedSeq ?? 0) > intent.patch.afterSeq
      && reply.turnStartedAt === card?.turnStartedAt
    const thread = readThread?.({ card: intent.patch.card })
    const entries = thread?.conversation?.entries ?? thread?.entries ?? []
    const recordedFailure = intent.stage === 'accepted' && entries.some(entry => entry.receipt === 'failed'
      && (entry.reference ?? entry.id) === intent.patch.message)
    const messageFailed = intent.patch.ownedByMessage
      && (titanFailed || turnInterrupted || currentFailure || recordedFailure || intent.stage === 'refused')

    if (messageFailed) {
      continue
    }

    if (titanFailed) {
      pending[intent.patch.card] = { error: titanStatus.detail ?? 'Titan could not start a turn' }
      continue
    }

    if (turnInterrupted) {
      pending[intent.patch.card] = { error: interrupted.text ?? 'The agent stopped before starting this turn' }
      continue
    }

    if (currentFailure) {
      pending[intent.patch.card] = { error: reply.detail ?? 'Message could not start a turn' }
      continue
    }

    if (intent.stage === 'confirmed' || observedTurn({
      cards: snapshot.confirmed,
      send: intent.patch,
    })) {
      continue
    }

    pending[intent.patch.card] = {
      error: intent.stage === 'refused' ? intent.error?.message : undefined,
      sending: offline && intent.stage !== 'accepted',
    }
  }

  return pending
}
