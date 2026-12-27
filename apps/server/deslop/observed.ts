import type { Review } from './review.ts'

const reviewsByTask = new Map<string, Review[]>()

export function observedReviews({ task }: { task: string }): Review[] {
  return reviewsByTask.get(task) ?? []
}

// Answers whether anything about the task's reviews changed.
export function observeReviews({
  task,
  reviews,
}: {
  task: string
  reviews: Review[]
}): boolean {
  const before = observedReviews({ task })

  if (JSON.stringify(before) === JSON.stringify(reviews)) {
    return false
  }

  if (reviews.length) {
    reviewsByTask.set(
      task,
      reviews,
    )
  } else {
    reviewsByTask.delete(task)
  }

  return true
}
