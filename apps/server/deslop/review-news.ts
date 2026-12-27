import { currentWorkerLine } from '#messages/final-report.ts'
import type { Card, WorkerLine } from '#tasks/model.ts'
import { reviewedLink, shortCommit, type Review } from './review.ts'

interface ReviewNews {
  id: string
  text: string
}

const NEWS_ID = 'deslop:'
const WAITS_FOR_DESLOP = /^deslop\b/i
const PULL_REQUEST_NUMBER = /(?:#|\/pull\/)(\d+)/g
const OLD_NEWS_MS = 24 * 60 * 60_000

function newsId({ reviews }: { reviews: Review[] }): string {
  const runs = reviews.map(({ run }) => run)

  return `${NEWS_ID}${runs.join('+')}`
}

export function waitsForDeslop({ card }: { card: Card }): boolean {
  const line = currentWorkerLine({ card })

  return line?.code === 'waiting' && WAITS_FOR_DESLOP.test(line.text)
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

function waitsForReview({
  card,
  line,
  review,
}: {
  card: Card
  line: WorkerLine
  review: Review
}): boolean {
  const named = [...line.text.matchAll(PULL_REQUEST_NUMBER)].map(match => Number(match[1]))
  const namesOthers = named.length > 0
    && review.number !== undefined
    && !named.includes(review.number)

  return waitsForDeslop({ card }) && !namesOthers
}

function isNews({
  card,
  review,
  now,
}: {
  card: Card
  review: Review
  now: number
}): boolean {
  const line = currentWorkerLine({ card })

  if (review.state === 'running' || !line || wasTold({
    card,
    review,
  })) {
    return false
  }

  const endedAt = Date.parse(review.goneAt ?? review.updatedAt)
  const endedAfterLine = endedAt >= Date.parse(line.at)

  // KEEP: a run that cannot even start ends before the worker wrote its line, and nobody knows when a run died while Othrys was down.
  if (waitsForReview({
    card,
    line,
    review,
  })) {
    const endedInLastTurn = card.turnStartedAt !== undefined
      && endedAt >= Date.parse(card.turnStartedAt)

    return review.gone || endedInLastTurn || endedAfterLine
  }

  const allGood = review.state === 'passed' && !review.questions
  const concernsWorker = line.code === 'waiting' || (line.code === 'done' && !allGood)
  const isRecent = now - endedAt < OLD_NEWS_MS

  return concernsWorker && endedAfterLine && isRecent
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

export function switchedOffNews({ card }: { card: Card }): ReviewNews | undefined {
  const line = currentWorkerLine({ card })

  if (!line || !waitsForDeslop({ card })) {
    return undefined
  }

  const id = `deslop-off:${card.id}:${line.at}`
  const told = card.replies?.some(reply => reply.id === id)

  return told ? undefined : {
    id,
    text: 'deslop is switched off for this task. Go on without its review.',
  }
}

// KEEP: one message for everything the worker has not heard, since a second one would find it at work on the first.
export function reviewNews({
  card,
  reviews,
  now,
}: {
  card: Card
  reviews: Review[]
  now: number
}): ReviewNews | undefined {
  const news = reviews.filter(review => isNews({
    card,
    review,
    now,
  }))

  return news.length ? {
    id: newsId({ reviews: news }),
    text: news.map(review => newsText({
      card,
      review,
    })).join('\n\n'),
  } : undefined
}
