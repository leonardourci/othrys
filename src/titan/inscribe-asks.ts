import { ownerActor } from '#app/actors.ts'
import type { TitanState } from '#app/model.ts'
import { compactCommand } from '#workers/compact-command.ts'
import { titanWorking } from './chat-queue.ts'
import { lastMilestone } from './history.ts'
import { TITAN_CARD } from './identity.ts'
import { titanDeliveryId } from './received.ts'

// A context reading at this share of its window asks Titan to inscribe before the harness compacts on its own.
export const INSCRIBE_CONTEXT_SHARE = 0.8

// The one wake Othrys sends to ask Titan for an inscribe pass, for each reason it has.
export function inscribeAsk({ reason }: { reason: string }): string {
  return `<othrys-wake>Run the inscribe skill now: ${reason}. Its sweep starts at the last inscribe, so it covers everything since then.</othrys-wake>`
}

// Each ask has a fixed ID, so its turn starts once, and a restart finds it in the log rather than asking again.
export const compactAskId = ({ message }: { message: string }) => `inscribe:compact:${message}`

// One context ask per compaction cycle: the cycle is named by the compaction that began it.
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

// The owner's /compact Othrys holds on Titan's card until Titan inscribes; everything the owner sends after it waits behind it.
export function heldCompact({ state }: { state: TitanState }) {
  return state.cards[TITAN_CARD]?.compaction?.inputs.find(input => !input.accepted
    && ownerActor({ actor: input.actor }) && compactCommand({ text: input.text }))
}

// The /compact waits until a pass ends after its ask started, or the ask's turn ends without one, so it never waits forever.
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

  const asked = state.eventIds[titanDeliveryId({ message: { id: compactAskId({ message }) } })]

  if (asked === undefined) {
    return true
  }

  const passEnded = state.historyMilestones?.some(item => item.kind === 'inscribe' && item.state !== 'started'
    && item.seq > asked)

  return !passEnded && titanWorking({ state })
}
