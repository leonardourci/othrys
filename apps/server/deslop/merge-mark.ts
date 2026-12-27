import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { pullRequestRef } from '#github/pull-request.ts'
import { git } from '#projects/git.ts'
import type { TitanProject } from '#projects/model.ts'
import { projectsFor } from '#projects/read.ts'
import type { TitanState } from '#store/model.ts'
import type { Link } from '#tasks/delivery/model.ts'
import type { Card } from '#tasks/model.ts'
import { observedReviews } from './observed.ts'
import { repositoryFolder, reviewedLink, shortCommit } from './review.ts'

const STATUS = 'deslop'

function usesDeslop({
  project,
  repo,
}: {
  project?: TitanProject
  repo: string
}): boolean {
  const onThisComputer = existsSync(join(
    homedir(),
    '.deslop',
    'repos',
    repositoryFolder({ repo }),
    'config.json',
  ))
  const ownsRepository = project?.github?.some(own => own.toLowerCase() === repo.toLowerCase())

  return onThisComputer || Boolean(ownsRepository && project?.path && existsSync(join(
    project.path,
    'deslop.config.json',
  )))
}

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

// What Titan reads when it merges a version deslop has not passed. It never holds a merge back.
export async function unreviewedVersion({
  state,
  card,
  link,
  head,
  greenStatuses,
}: {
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

  if (!repo || greenStatuses.includes(STATUS) || !review && !usesDeslop({
    project: projectsFor({ state }).find(({ name }) => name === card.project),
    repo,
  })) {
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
