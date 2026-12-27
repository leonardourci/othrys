import { background } from '#app/background.ts'
import { log } from '#diagnostics/diagnostics.ts'
import { nativeHome } from '#store/native-home.ts'
import { loadTitan } from '#store/store.ts'
import type { Card } from '#tasks/model.ts'
import { liveTask, taskDone } from '#tasks/select.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { observedReviews, observeReviews } from './observed.ts'
import type { Review } from './review.ts'
import { createReviewReader, taskReviews } from './task-reviews.ts'

const CHECK_MS = 10_000

const followsReviews = ({ card }: { card: Card }) =>
  card.id !== TITAN_CARD && Boolean(card.agent) && liveTask({ card }) && !taskDone({ card })

export function createReviewChecks({
  titanId,
  stallDelay,
  closing,
}: {
  titanId: string
  stallDelay: number
  closing(): boolean
}) {
  const reader = createReviewReader()
  let checking = false

  const readReviews = async ({ card }: { card: Card }): Promise<Review[]> => {
    if (!followsReviews({ card })) {
      return []
    }

    try {
      return await taskReviews({
        card,
        reader,
      })
    } catch (error) {
      log({
        level: 'warn',
        operation: 'deslop.read',
        titanId,
        taskId: card.id,
        error,
      })

      return observedReviews({ task: card.id })
    }
  }

  const observe = async () => {
    let changed = false

    for (const card of Object.values(loadTitan({ titanId }).state.cards)) {
      const reviews = await readReviews({ card })

      if (closing()) {
        return
      }

      const reviewsChanged = observeReviews({
        task: card.id,
        reviews,
      })

      if (reviewsChanged) {
        changed = true
      }
    }

    if (changed) {
      nativeHome().scheduleTaskStates({ titan: titanId })
    }
  }

  const check = async () => {
    if (checking || closing()) {
      return
    }

    checking = true

    try {
      await observe()
    } finally {
      checking = false
    }
  }

  const look = () => background({
    name: 'deslop check',
    context: { titanId },
    run: check,
  })

  look()
  const timer = setInterval(
    look,
    Math.min(
      stallDelay / 4,
      CHECK_MS,
    ),
  )
  timer.unref()

  return { close: () => clearInterval(timer) }
}
