import { currentWorkerLine } from '#messages/final-report.ts'
import type { Card, WorkerLine } from '#tasks/model.ts'
import { reviewedLink, shortCommit, type Review } from './review.ts'

interface ReviewNews {
  id: string
  text: string
}

const NEWS_ID = 'deslop:'
const WAITS_FOR_DESLOP = /\bdeslop\b/i
const WAITS_FOR_PERSON = /^(?:Titan|owner):/i
const PULL_REQUEST_NUMBER = /(?:#|\/pull\/)(\d+)/g
const OLD_NEWS_MS = 24 * 60 * 60_000

function newsId({ reviews }: { reviews: Review[] }): string {
  const runs = reviews.map(({ run }) => run)

  return `${NEWS_ID}${runs.join('+')}`
}

function waitsForPerson({ line }: { line: WorkerLine }): boolean {
  return line.code === 'waiting' && WAITS_FOR_PERSON.test(line.text)
}

export function waitsForDeslop({
  card,
  reviews,
}: {
  card: Card
  reviews: Review[]
}): boolean {
  const line = currentWorkerLine({ card })

  return line?.code === 'waiting'
    && !waitsForPerson({ line })
    && (WAITS_FOR_DESLOP.test(line.text) || reviews.some(review => line.text.includes(review.run)))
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
  reviews,
}: {
  card: Card
  line: WorkerLine
  review: Review
  reviews: Review[]
}): boolean {
  const named = [...line.text.matchAll(PULL_REQUEST_NUMBER)].map(match => Number(match[1]))
  const namesOthers = named.length > 0
    && review.number !== undefined
    && !named.includes(review.number)

  const namedReviews = reviews.filter(candidate => line.text.includes(candidate.run))
  const namesOtherRuns = namedReviews.length > 0 && !namedReviews.includes(review)

  return waitsForDeslop({
    card,
    reviews,
  }) && !namesOthers && !namesOtherRuns
}

function isNews({
  card,
  review,
  reviews,
  now,
}: {
  card: Card
  review: Review
  reviews: Review[]
  now: number
}): boolean {
  const line = currentWorkerLine({ card })

  if (review.state === 'running' || !line || waitsForPerson({ line }) || wasTold({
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
    reviews,
  })) {
    const endedInLastTurn = card.turnStartedAt !== undefined
      && endedAt >= Date.parse(card.turnStartedAt)

    return review.gone || endedInLastTurn || endedAfterLine
  }

  if (waitsForDeslop({
    card,
    reviews,
  })) {
    return false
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
      return `deslop finished its review of ${what}, but GitHub's checks are not done on it. Nothing failed. Push it if you have not, and start deslop again when the checks are done; it keeps the review.`
    case 'failed':
      return `deslop failed on ${what}${review.step ? `, step ${review.step}` : ''}${review.failure ? `: ${review.failure}` : ''}. Read ${review.record}, fix it on your branch and start deslop again.`
    default:
      return `deslop stopped on ${what}${review.step ? ` at step ${review.step}` : ''}, before it was done${review.gone ? ': its process is gone' : ''}. Start it again if you still need the review.`
  }
}

export function switchedOffNews({
  card,
  reviews,
}: {
  card: Card
  reviews: Review[]
}): ReviewNews | undefined {
  const line = currentWorkerLine({ card })

  if (!line || !waitsForDeslop({
    card,
    reviews,
  })) {
    return undefined
  }

  const id = `deslop-off:${card.id}:${line.at}`
  const told = card.replies?.some(reply => reply.id === id)

  return told ? undefined : {
    id,
    text: 'deslop is switched off for this task. Go on without its review.',
  }
}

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
    reviews,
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
