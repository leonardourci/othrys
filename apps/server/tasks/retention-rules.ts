import type { TitanState } from '#store/model.ts'
import type { Card } from './model.ts'
import type { DoneAfterHours } from '#settings/model.ts'
import { doneSince } from '#tasks/delivery/model.ts'

export const DEFAULT_DONE_HOURS = 1
export const MAX_DONE_HOURS = 876000
export const HOUR_MS = 60 * 60 * 1000

export function finishedDeadline({
  card,
  hours,
}: {
  card: Card
  hours: DoneAfterHours
}): number | undefined {
  const doneAt = doneSince({ card })

  if (hours === 'off' || card.needsYou || !doneAt) {
    return undefined
  }

  const deadline = Date.parse(doneAt) + hours * HOUR_MS

  return Number.isFinite(deadline) ? deadline : undefined
}

export function cardDoneDeadline({
  card,
  hours = DEFAULT_DONE_HOURS,
}: {
  card: Card
  hours?: DoneAfterHours
}): number | undefined {
  if (card.hidden || card.keepDone || card.pinned) {
    return undefined
  }

  return finishedDeadline({
    card,
    hours,
  })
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
