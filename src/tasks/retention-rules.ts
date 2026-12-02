import { openAsks } from './ask-state.ts'
import type { TitanState } from '#app/model.ts'
import type { Card } from './model.ts'
import type { DoneAfterHours } from '#settings/model.ts'
import { doneSince } from '#tasks/delivery/model.ts'

export const DEFAULT_DONE_HOURS = 1
export const MAX_DONE_HOURS = 876000
export const HOUR_MS = 60 * 60 * 1000

// A task's own 0 keeps it visible; the shared setting says that with off, so its 0 hides right away.
export function cardDoneDeadline({
  card,
  hours = DEFAULT_DONE_HOURS,
}: {
  card: Card
  hours?: DoneAfterHours
}): number | undefined {
  const delay = card.doneAfterHours ?? hours
  const kept = card.doneAfterHours === 0 || delay === 'off'
  const pendingOwnerChoice = openAsks({
    card,
    audience: 'owner',
  }).length > 0

  const doneAt = doneSince({ card })

  if (pendingOwnerChoice || card.hidden || card.keepDone || !doneAt || kept) {
    return undefined
  }

  const deadline = Date.parse(doneAt) + delay * HOUR_MS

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
