import { replaceFile, privateDir } from '#store/storage.ts'
import { dirname } from 'node:path'
import { githubApi } from './pull-request.ts'
import { repoStatePath, type RepoState } from './repo-state-file.ts'

const LIST_LIMIT = 50

const QUERY = 'query($owner:String!,$repo:String!){repository(owner:$owner,name:$repo){'
  + `issues(first:${LIST_LIMIT},states:OPEN,orderBy:{field:UPDATED_AT,direction:DESC}){nodes{number title author{login}}}`
  + `pullRequests(first:${LIST_LIMIT},states:OPEN,orderBy:{field:UPDATED_AT,direction:DESC}){nodes{number title isDraft reviewDecision author{login}}}`
  + '}}'

interface Node {
  number: number
  title: string
  author: { login: string } | null
  isDraft?: boolean
  reviewDecision?: string | null
}

const REVIEWS: Record<string, string> = {
  APPROVED: 'approved',
  CHANGES_REQUESTED: 'changes requested',
  REVIEW_REQUIRED: 'review required',
}

function nodes({
  repository,
  key,
}: {
  repository: Record<string, { nodes?: unknown } | undefined>
  key: string
}): Node[] {
  const list = repository[key]?.nodes

  if (!Array.isArray(list)) {
    throw new Error(`GitHub returned no ${key}`)
  }

  return list as Node[]
}

export async function fetchRepoState({ repository }: { repository: string }): Promise<RepoState> {
  const [
    owner,
    repo,
  ] = repository.split('/')
  const response = await githubApi({
    args: [
      'POST',
      'graphql',
      '--field',
      `query=${QUERY}`,
      '--field',
      `owner=${owner}`,
      '--field',
      `repo=${repo}`,
    ],
  }) as { data?: { repository?: Record<string, { nodes?: unknown } | undefined> } }
  const found = response?.data?.repository

  if (!found) {
    throw new Error(`GitHub returned no repository ${repository}`)
  }

  const mine = ({
    number,
    title,
    author,
  }: Node) => ({
    number,
    title,
    author: author?.login ?? 'unknown',
  })

  return {
    fetchedAt: new Date().toISOString(),
    issues: nodes({
      repository: found,
      key: 'issues',
    }).map(mine),
    pullRequests: nodes({
      repository: found,
      key: 'pullRequests',
    }).map(node => ({
      ...mine(node),
      review: node.isDraft ? 'draft' : REVIEWS[node.reviewDecision ?? ''] ?? 'no review yet',
    })),
  }
}

export async function refreshRepoState({
  titanId,
  repository,
}: {
  titanId: string
  repository: string
}): Promise<void> {
  const state = await fetchRepoState({ repository })
  const path = repoStatePath({
    titanId,
    repository,
  })

  privateDir({ dir: dirname(path) })
  replaceFile({
    path,
    text: JSON.stringify(state),
  })
}
