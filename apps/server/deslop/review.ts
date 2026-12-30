import { pullRequestRef } from '#github/pull-request.ts'
import type { Link } from '#tasks/delivery/model.ts'
import type { OpenQuestions } from './open-questions.ts'

const SHA_CHARS = 7

export interface Review {
  run: string
  repository: string
  branch: string
  number?: number
  state: 'running' | 'passed' | 'failed' | 'stopped' | 'pending'
  gone: boolean
  goneAt?: string
  step?: string
  startedAt: string
  updatedAt: string
  head?: string
  record: string
  failure?: string
  questions?: OpenQuestions
}

export const shortCommit = ({ commit }: { commit: string }) => commit.slice(
  0,
  SHA_CHARS,
)

export const repositoryFolder = ({ repo }: { repo: string }) => repo.replace(
  '/',
  '--',
)

// KEEP: deslop names the folder as the origin is written, and Othrys saves repositories in lowercase.
export const isFolderOf = ({
  repo,
  folder,
}: {
  repo: string
  folder: string
}) => repositoryFolder({ repo }).toLowerCase() === folder.toLowerCase()

export function reviewedLink({
  review,
  links,
}: {
  review: Review
  links: Link[]
}): Link | undefined {
  return links.find(link => {
    const pr = link.kind === 'github_pr' ? pullRequestRef({ url: link.url }) : undefined

    if (!pr || !isFolderOf({
      repo: pr.repo,
      folder: review.repository,
    })) {
      return false
    }

    if (review.number !== undefined) {
      return Number(pr.number) === review.number
    }

    return review.head !== undefined && link.checksHead === review.head
  })
}

function questionsText({ questions }: { questions: OpenQuestions }): string {
  const count = `${questions.open} open ${questions.open === 1 ? 'question' : 'questions'}`

  return questions.blockers ? `${count} (${questions.blockers} blocking)` : count
}

function versionText({
  review,
  link,
}: {
  review: Review
  link?: Link
}): string {
  if (!review.head) {
    return ''
  }

  const reviewed = ` at ${shortCommit({ commit: review.head })}`

  if (!link?.checksHead) {
    return reviewed
  }

  return link.checksHead === review.head
    ? `${reviewed}, the newest version`
    : `${reviewed}, but the pull request is at ${shortCommit({ commit: link.checksHead })}`
}

function stateText({
  review,
  link,
}: {
  review: Review
  link?: Link
}): string {
  const version = versionText({
    review,
    link,
  })

  const step = review.step ? `, step ${review.step}` : ''

  switch (review.state) {
    case 'running':
      return `running since ${review.startedAt}${step}`
    case 'passed':
      return `passed${version}${review.questions ? `, ${questionsText({ questions: review.questions })}: ${review.questions.file}` : ''}`
    case 'pending':
      return `review done${version}, GitHub's checks were not`
    case 'failed':
      return `failed${version}${step}${review.failure ? `: ${review.failure}` : ''}. Details: ${review.record}`
    case 'stopped':
      return `stopped${review.step ? ` at step ${review.step}` : ''}${review.gone ? ', its process is gone' : ''}`
  }
}

const settled = ({ link }: { link?: Link }) => link?.state === 'merged' || link?.state === 'closed'

export function reviewLines({
  reviews,
  links,
}: {
  reviews: Review[]
  links: Link[]
}): string[] {
  return reviews.flatMap(review => {
    const link = reviewedLink({
      review,
      links,
    })

    return settled({ link }) ? [] : [
      `deslop on ${link?.url ?? review.branch}: ${stateText({
        review,
        link,
      })}`,
    ]
  })
}
