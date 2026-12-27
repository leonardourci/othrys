import { currentWorkerLine } from '#messages/final-report.ts'
import type { Card, WorkerLine } from '#tasks/model.ts'
import { reviewedLink, shortCommit, type Review } from './review.ts'

const NEWS_ID = 'deslop:'
const WAITS_FOR_SOMEBODY = /^(?:Titan|owner):/i

function newsId({ reviews }: { reviews: Review[] }): string {
  const runs = reviews.map(({ run }) => run)

  return `${NEWS_ID}${runs.join('+')}`
}

function wasTold({
  card,
  review,
}: {
  card: Card
  review: Review
}): boolean {
  const told = card.replies?.filter(({ id }) => id.startsWith(NEWS_ID)) ?? []

  return told.some(({ id }) => id.includes(review.run))
}

// A run that could not even start ends before the worker has written that it waits for it.
function endedWhileWriting({
  card,
  line,
  endedAt,
}: {
  card: Card
  line: WorkerLine
  endedAt: number
}): boolean {
  const waitsForDeslop = /deslop/i.test(line.text) && !WAITS_FOR_SOMEBODY.test(line.text)

  const endedInLastTurn = card.turnStartedAt !== undefined
    && endedAt >= Date.parse(card.turnStartedAt)

  return waitsForDeslop && endedInLastTurn
}

function isNews({
  card,
  review,
}: {
  card: Card
  review: Review
}): boolean {
  const line = currentWorkerLine({ card })

  if (review.state === 'running' || !line || wasTold({
    card,
    review,
  })) {
    return false
  }

  if (line.code === 'waiting' && review.gone) {
    return true
  }

  const endedAt = Date.parse(review.updatedAt)
  const afterLine = endedAt >= Date.parse(line.at)

  if (line.code === 'waiting') {
    return afterLine || endedWhileWriting({
      card,
      line,
      endedAt,
    })
  }

  const allGood = review.state === 'passed' && !review.questions

  return line.code === 'done' && afterLine && !allGood
}

function newsText({
  card,
  review,
}: {
  card: Card
  review: Review
}): string {
  const link = reviewedLink({
    review,
    links: card.links,
  })
  const version = review.head ? ` at ${shortCommit({ commit: review.head })}` : ''
  const what = `${link?.url ?? review.branch}${version}`

  switch (review.state) {
    case 'passed':
      return review.questions
        ? `deslop passed ${what} and asks ${review.questions.open === 1 ? 'a question' : `${review.questions.open} questions`}${review.questions.blockers ? `, ${review.questions.blockers} blocking` : ''}. Answer under each \`Answer:\` in ${review.questions.file}, then run \`deslop answer\`.`
        : `deslop passed ${what}.`
    case 'pending':
      return `deslop finished its review of ${what}, but CI had not finished. Nothing failed. Start deslop again when the checks are done; it keeps the review.`
    case 'failed':
      return `deslop failed on ${what}, step ${review.step}${review.failure ? `: ${review.failure}` : ''}. Read ${review.record}, fix it on your branch and start deslop again.`
    default:
      return `deslop stopped on ${what} at step ${review.step}, before it was done${review.gone ? ': its process is gone' : ''}. Start it again if you still need the review.`
  }
}

// One message for everything the worker has not heard, since a second one would find it at work on the first.
export function reviewNews({
  card,
  reviews,
}: {
  card: Card
  reviews: Review[]
}): {
  id: string
  text: string
} | undefined {
  const news = reviews.filter(review => isNews({
    card,
    review,
  }))

  return news.length ? {
    id: newsId({ reviews: news }),
    text: news.map(review => newsText({
      card,
      review,
    })).join('\n\n'),
  } : undefined
}
