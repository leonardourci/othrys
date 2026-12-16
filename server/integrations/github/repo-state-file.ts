import { readFileSync } from 'node:fs'
import { log } from '#core/diagnostics.ts'
import { join } from 'node:path'
import { titanFiles } from '#store/file-home.ts'
import { othrysHome } from '#store/paths.ts'

export const REPO_LIST_LIMIT = 50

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
  return Number.isInteger(item?.number) && typeof item.title === 'string' && typeof item.author === 'string'
}

export function validRepoState({ state }: { state: RepoState }): boolean {
  if (typeof state.fetchedAt !== 'string' || !Array.isArray(state.issues) || !Array.isArray(state.pullRequests)) {
    return false
  }

  if (state.issues.length > REPO_LIST_LIMIT || state.pullRequests.length > REPO_LIST_LIMIT) {
    return false
  }

  return state.issues.every(item => validItem({ item }))
    && state.pullRequests.every(item => validItem({ item }) && typeof item.review === 'string')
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

export function describeRepoState({
  repository,
  state,
}: {
  repository: string
  state: RepoState
}): string {
  const line = ({
    number,
    title,
    author,
    note = '',
  }: RepoItem & { note?: string }) => `#${number} ${title} (${author}${note})`

  return [
    `GitHub ${repository}, read ${state.fetchedAt}:`,
    `open issues: ${state.issues.length || 'none'}`,
    ...state.issues.map(line),
    `open pull requests: ${state.pullRequests.length || 'none'}`,
    ...state.pullRequests.map(pr => line({
      ...pr,
      note: `, ${pr.review}`,
    })),
  ].join('\n')
}
