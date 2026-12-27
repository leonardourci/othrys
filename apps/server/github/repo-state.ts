import { log } from '#diagnostics/diagnostics.ts'
import { replaceFile, privateDir } from '#store/storage.ts'
import { dirname } from 'node:path'
import { githubQuery } from './api.ts'
import { REPO_LIST_LIMIT, readRepoState, repoStatePath, reviewState, validRepoState, type RepoState } from './repo-state-file.ts'
import { REPO_STATE_POLL_MS } from './repo-state-refresh.ts'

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
  const response = await githubQuery({
    query: QUERY,
    variables: {
      owner: owner!,
      repo: repo!,
    },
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
      review: reviewState(node),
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

export const isRecent = ({ state }: { state: RepoState }): boolean =>
  Date.now() - Date.parse(state.fetchedAt) < REPO_STATE_POLL_MS

export async function newestRepoState({
  titanId,
  repository,
}: {
  titanId: string
  repository: string
}): Promise<RepoState | undefined> {
  const kept = readRepoState({
    titanId,
    repository,
  })

  if (kept && isRecent({ state: kept })) {
    return kept
  }

  await refreshRepoState({
    titanId,
    repository,
    closed: () => false,
  })

  return readRepoState({
    titanId,
    repository,
  })
}
