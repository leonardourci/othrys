import { ownerActor } from '#app/actors.ts'
import type { TitanState } from '#app/model.ts'
import { compactCommand } from '#workers/compact-command.ts'
import { titanWorking } from './chat-queue.ts'
import { lastMilestone } from './history.ts'
import { TITAN_CARD } from './identity.ts'
import { titanDeliveryId } from './received.ts'

export const INSCRIBE_CONTEXT_SHARE = 0.8

export function inscribeAsk({ reason }: { reason: string }): string {
  return `<othrys-wake>Run the inscribe skill now: ${reason}. Its sweep starts at the last inscribe, so it covers everything since then.</othrys-wake>`
}

export const compactAskId = ({ message }: { message: string }) => `inscribe:compact:${message}`

export const contextAskId = ({ state }: { state: TitanState }) => `inscribe:context:${lastMilestone({
  state,
  kind: 'compaction',
})?.id ?? 'origin'}`

export const resetAskId = ({ session }: { session: string }) => `inscribe:reset:${session}`

export const inscribeRunning = ({ state }: { state: TitanState }) => Boolean(state.historyMilestones
  ?.some(item => item.kind === 'inscribe' && item.state === 'started'))

function inscribedSinceCompaction({ state }: { state: TitanState }): boolean {
  const compaction = lastMilestone({
    state,
    kind: 'compaction',
  })

  return Boolean(state.historyMilestones?.some(item => item.kind === 'inscribe' && item.state === 'finished'
    && item.seq > (compaction?.seq ?? 0)))
}

export function heldCompact({ state }: { state: TitanState }) {
  return state.cards[TITAN_CARD]?.compaction?.inputs.find(input => !input.accepted
    && ownerActor({ actor: input.actor }) && compactCommand({ text: input.text }))
}

export function compactWaits({
  state,
  message,
}: {
  state: TitanState
  message: string
}): boolean {
  if (inscribedSinceCompaction({ state }) || state.titanStatus?.state === 'down') {
    return false
  }

  const asked = compactAskStarted({
    state,
    message,
  })

  if (asked === undefined) {
    return true
  }

  const passEnded = state.historyMilestones?.some(item => item.kind === 'inscribe' && item.state !== 'started'
    && item.seq > asked)

  return !passEnded && titanWorking({ state })
}

export function compactAskStarted({
  state,
  message,
}: {
  state: TitanState
  message: string
}): number | undefined {
  return state.eventIds[titanDeliveryId({ message: { id: compactAskId({ message }) } })]
}
