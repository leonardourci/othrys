import { openAsks } from './ask-state.ts'
import type { TitanState } from '#app/model.ts'
import type { Card } from './model.ts'
import type { DoneAfterHours } from '#settings/model.ts'
import { doneSince } from '#tasks/delivery/model.ts'

export const DEFAULT_DONE_HOURS = 1
export const MAX_DONE_HOURS = 876000
export const HOUR_MS = 60 * 60 * 1000

// The shared setting keeps Done cards visible with off; its 0 hides them right away.
export function cardDoneDeadline({
  card,
  hours = DEFAULT_DONE_HOURS,
}: {
  card: Card
  hours?: DoneAfterHours
}): number | undefined {
  const pendingOwnerChoice = openAsks({
    card,
    audience: 'owner',
  }).length > 0

  const doneAt = doneSince({ card })

  if (hours === 'off' || pendingOwnerChoice || card.hidden || card.keepDone || !doneAt) {
    return undefined
  }

  const deadline = Date.parse(doneAt) + hours * HOUR_MS

  return Number.isFinite(deadline) ? deadline : undefined
}

export function doneDeadline({
  state,
  hours,
}: {
  state: TitanState
  hours: DoneAfterHours
}): number | undefined {
  let next: number | undefined

  for (const card of Object.values(state.cards)) {
    const deadline = cardDoneDeadline({
      card,
      hours,
    })

    if (deadline !== undefined) {
      next = Math.min(
        next ?? deadline,
        deadline,
      )
    }
  }

  return next
}
