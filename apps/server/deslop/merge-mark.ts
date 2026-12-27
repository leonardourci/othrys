import { pullRequestRef } from '#github/pull-request.ts'
import { git } from '#projects/git.ts'
import { projectsFor } from '#projects/read.ts'
import type { TitanState } from '#store/model.ts'
import type { Link } from '#tasks/delivery/model.ts'
import type { Card } from '#tasks/model.ts'
import { observedReviews } from './observed.ts'
import { reviewedLink, shortCommit } from './review.ts'
import { deslopOn } from './switch.ts'
import { usesDeslop } from './uses-deslop.ts'

const STATUS = 'deslop'

async function markedInCopy({
  card,
  head,
}: {
  card: Card
  head: string
}): Promise<boolean> {
  if (card.copy?.state !== 'active') {
    return false
  }

  const note = await git({
    cwd: card.copy.path,
    args: [
      'notes',
      '--ref=deslop',
      'show',
      head,
    ],
  })

  return note.ok && /"verdict":\s*"passed"/.test(note.out)
}

export async function unreviewedVersion({
  titanId,
  state,
  card,
  link,
  head,
  greenStatuses,
}: {
  titanId: string
  state: TitanState
  card: Card
  link: Link
  head: string
  greenStatuses: string[]
}): Promise<string | undefined> {
  const repo = pullRequestRef({ url: link.url })?.repo
  const review = observedReviews({ task: card.id }).find(review => reviewedLink({
    review,
    links: [link],
  }))

  const wanted = deslopOn({
    titanId,
    card,
  })

  if (!repo || !wanted || greenStatuses.includes(STATUS)) {
    return undefined
  }

  const project = projectsFor({ state }).find(({ name }) => name === card.project)
  const ownsRepository = project?.github?.some(own => own.toLowerCase() === repo.toLowerCase())
  const inUse = usesDeslop({
    project: ownsRepository ? project : undefined,
    repositories: [repo],
  })

  if (!review && !inUse) {
    return undefined
  }

  const passed = review?.state === 'passed' ? review.head : undefined

  if (passed === head || await markedInCopy({
    card,
    head,
  })) {
    return undefined
  }

  const version = shortCommit({ commit: head })

  return passed
    ? `deslop reviewed ${shortCommit({ commit: passed })}, this is ${version}`
    : `deslop has not passed this version, ${version}`
}
