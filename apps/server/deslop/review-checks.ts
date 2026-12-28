import { background } from '#app/background.ts'
import { log } from '#diagnostics/diagnostics.ts'
import { tellWorker } from '#messages/tell-worker.ts'
import { projectsFor } from '#projects/read.ts'
import { nativeHome } from '#store/native-home.ts'
import { loadTitan } from '#store/store.ts'
import type { Card } from '#tasks/model.ts'
import { liveTask } from '#tasks/select.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { freeWorker } from '#workers/free-worker.ts'
import type { Live } from '#workers/hosting/host-types.ts'
import { observedTask, observeReviews, type ObservedReviews } from './observed.ts'
import type { Review } from './review.ts'
import { reviewNews, switchedOffNews, waitsForDeslop } from './review-news.ts'
import { deslopOn } from './switch.ts'
import { createReviewReader, taskReviews } from './task-reviews.ts'
import { usesDeslop } from './uses-deslop.ts'

const CHECK_MS = 10_000
const MOST_TRIES = 5

const followsReviews = ({ card }: { card: Card }) =>
  card.id !== TITAN_CARD && Boolean(card.agent) && liveTask({ card })

export function createReviewChecks({
  titanId,
  stallDelay,
  live,
  closing,
  changed,
}: {
  titanId: string
  stallDelay: number
  live: Map<string, Live>
  closing(): boolean
  changed(): void
}) {
  const reader = createReviewReader()
  const tries = new Map<string, number>()
  let checking = false

  const readReviews = async ({
    card,
    projectUsesDeslop,
  }: {
    card: Card
    projectUsesDeslop: boolean
  }): Promise<ObservedReviews> => {
    const on = deslopOn({
      titanId,
      card,
    })

    if (!followsReviews({ card })) {
      return {
        reviews: [],
        projectUsesDeslop: false,
        on,
      }
    }

    try {
      return {
        reviews: await taskReviews({
          card,
          reader,
        }),
        projectUsesDeslop,
        on,
      }
    } catch (error) {
      log({
        level: 'warn',
        operation: 'deslop.read',
        titanId,
        taskId: card.id,
        error,
      })

      return observedTask({ task: card.id })
    }
  }

  const tell = async ({
    task,
    reviews,
  }: {
    task: string
    reviews: Review[]
  }) => {
    const card = loadTitan({ titanId }).state.cards[task]

    if (!card || !freeWorker({
      card,
      live,
    })) {
      return
    }

    const news = deslopOn({
      titanId,
      card,
    }) ? reviewNews({
        card,
        reviews,
        now: Date.now(),
      }) : switchedOffNews({
        card,
        reviews,
      })

    if (!news) {
      return
    }

    const tried = tries.get(news.id) ?? 0

    if (tried >= MOST_TRIES) {
      return
    }

    const told = await tellWorker({
      titanId,
      card,
      ...news,
      operation: 'deslop.notify',
    })
    tries.set(
      news.id,
      told ? MOST_TRIES : tried + 1,
    )
  }

  const observe = async () => {
    const { state } = loadTitan({ titanId })
    const projects = new Set(projectsFor({ state }).filter(project => usesDeslop({ project }))
      .map(({ name }) => name))
    let news = false

    for (const card of Object.values(state.cards)) {
      const observed = await readReviews({
        card,
        projectUsesDeslop: card.project !== undefined && projects.has(card.project),
      })

      if (closing()) {
        return
      }

      const reviewsChanged = observeReviews({
        task: card.id,
        observed,
      })

      if (reviewsChanged) {
        news = true
      }

      if (observed.reviews.length || waitsForDeslop({
        card,
        reviews: observed.reviews,
      })) {
        await tell({
          task: card.id,
          reviews: observed.reviews,
        })
      }
    }

    if (news) {
      nativeHome().scheduleTaskStates({ titan: titanId })
      changed()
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
