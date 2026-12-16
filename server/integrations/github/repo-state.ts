import { log } from '#core/diagnostics.ts'
import { replaceFile, privateDir } from '#store/storage.ts'
import { dirname } from 'node:path'
import { githubApi } from './pull-request.ts'
import { REPO_LIST_LIMIT, repoStatePath, validRepoState, type RepoState } from './repo-state-file.ts'

const QUERY = 'query($owner:String!,$repo:String!){repository(owner:$owner,name:$repo){'
  + `issues(first:${REPO_LIST_LIMIT},states:OPEN,orderBy:{field:UPDATED_AT,direction:DESC}){nodes{number title author{login}}}`
  + `pullRequests(first:${REPO_LIST_LIMIT},states:OPEN,orderBy:{field:UPDATED_AT,direction:DESC}){nodes{number title isDraft reviewDecision author{login}}}`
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

async function fetchRepoState({ repository }: { repository: string }): Promise<RepoState> {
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

  const issueFields = ({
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
    }).map(issueFields),
    pullRequests: nodes({
      repository: found,
      key: 'pullRequests',
    }).map(node => ({
      ...issueFields(node),
      review: node.isDraft ? 'draft' : REVIEWS[node.reviewDecision ?? ''] ?? 'no review decision',
    })),
  }
}

export async function refreshRepoState({
  titanId,
  repository,
  closed,
}: {
  titanId: string
  repository: string
  closed(): boolean
}): Promise<void> {
  try {
    const state = await fetchRepoState({ repository })

    if (closed()) {
      return
    }

    if (!validRepoState({ state })) {
      throw new Error(`GitHub returned invalid repository state for ${repository}`)
    }

    const path = repoStatePath({
      titanId,
      repository,
    })

    privateDir({ dir: dirname(path) })
    replaceFile({
      path,
      text: JSON.stringify(state),
    })
  } catch (error) {
    log({
      level: 'warn',
      operation: 'github.repo-state',
      titanId,
      error,
    })
  }
}
