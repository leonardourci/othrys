import type { Review } from './review.ts'

export interface ObservedReviews {
  reviews: Review[]
  projectUsesDeslop: boolean
  on: boolean
}

const NOTHING: ObservedReviews = {
  reviews: [],
  projectUsesDeslop: false,
  on: true,
}
const observedByTask = new Map<string, ObservedReviews>()
let changes = 0

export const observedChanges = () => changes

export function observedTask({ task }: { task: string }): ObservedReviews {
  return observedByTask.get(task) ?? NOTHING
}

export function observedReviews({ task }: { task: string }): Review[] {
  const {
    reviews,
    on,
  } = observedTask({ task })

  return on ? reviews : []
}

export function observeReviews({
  task,
  observed,
}: {
  task: string
  observed: ObservedReviews
}): boolean {
  if (JSON.stringify(observedTask({ task })) === JSON.stringify(observed)) {
    return false
  }

  observedByTask.set(
    task,
    observed,
  )
  changes += 1

  return true
}
