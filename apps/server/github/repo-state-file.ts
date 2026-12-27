import { readFileSync } from 'node:fs'
import { log } from '#diagnostics/diagnostics.ts'
import { join } from 'node:path'
import { titanFiles } from '#store/file-home.ts'
import { othrysHome } from '#store/paths.ts'

export const REPO_LIST_LIMIT = 50
const REVIEW_DECISIONS: Record<string, string> = {
  APPROVED: 'approved',
  CHANGES_REQUESTED: 'changes requested',
  REVIEW_REQUIRED: 'review required',
}
const DRAFT = 'draft'
const NO_REVIEW_DECISION = 'no review decision'
const REVIEW_STATES = new Set([
  DRAFT,
  NO_REVIEW_DECISION,
  ...Object.values(REVIEW_DECISIONS),
])

export function reviewState({
  isDraft,
  reviewDecision,
}: {
  isDraft?: boolean
  reviewDecision?: string | null
}): string {
  if (isDraft) {
    return DRAFT
  }

  return REVIEW_DECISIONS[reviewDecision ?? ''] ?? NO_REVIEW_DECISION
}

interface RepoItem {
  number: number
  title: string
  author: string
}

export interface RepoState {
  fetchedAt: string
  issues: RepoItem[]
  pullRequests: (RepoItem & { review: string })[]
}

export function repoStatePath({
  titanId,
  repository,
}: {
  titanId: string
  repository: string
}): string {
  return join(
    titanFiles({
      home: othrysHome(),
      titan: titanId,
    }),
    'github',
    `${repository.replace(
      '/',
      '__',
    )}.json`,
  )
}

function validItem({ item }: { item: RepoItem }): boolean {
  return Number.isSafeInteger(item?.number) && item.number > 0
    && typeof item.title === 'string' && typeof item.author === 'string'
}

export function validRepoState({ state }: { state: RepoState }): boolean {
  if (typeof state.fetchedAt !== 'string' || !Number.isFinite(Date.parse(state.fetchedAt))) {
    return false
  }

  if (!Array.isArray(state.issues) || !Array.isArray(state.pullRequests)) {
    return false
  }

  if (state.issues.length > REPO_LIST_LIMIT || state.pullRequests.length > REPO_LIST_LIMIT) {
    return false
  }

  return state.issues.every(item => validItem({ item }))
    && state.pullRequests.every(item => validItem({ item }) && REVIEW_STATES.has(item.review))
}

export function readRepoState({
  titanId,
  repository,
}: {
  titanId: string
  repository: string
}): RepoState | undefined {
  try {
    const state = JSON.parse(readFileSync(
      repoStatePath({
        titanId,
        repository,
      }),
      'utf8',
    )) as RepoState | null

    return state && validRepoState({ state }) ? state : undefined
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      log({
        level: 'warn',
        operation: 'github.repo-state',
        titanId,
        error,
      })
    }

    return undefined
  }
}

export function repoStateLines({ state }: { state: RepoState }): {
  issues: string[]
  pullRequests: string[]
} {
  const line = ({
    number,
    title,
    author,
    note = '',
  }: RepoItem & { note?: string }) => `#${number} ${title} (${author}${note})`

  return {
    issues: state.issues.map(line),
    pullRequests: state.pullRequests.map(pr => line({
      ...pr,
      note: `, ${pr.review}`,
    })),
  }
}

export function describeRepoState({
  repository,
  state,
}: {
  repository: string
  state: RepoState
}): string {
  const {
    issues,
    pullRequests,
  } = repoStateLines({ state })

  return [
    `GitHub ${repository}, read ${state.fetchedAt}:`,
    `open issues: ${issues.length || 'none'}`,
    ...issues,
    `open pull requests: ${pullRequests.length || 'none'}`,
    ...pullRequests,
  ].join('\n')
}
