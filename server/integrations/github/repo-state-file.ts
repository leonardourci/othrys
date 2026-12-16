import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { titanFiles } from '#store/file-home.ts'
import { othrysHome } from '#store/paths.ts'

export interface RepoState {
  fetchedAt: string
  issues: {
    number: number
    title: string
    author: string
  }[]
  pullRequests: {
    number: number
    title: string
    author: string
    review: string
  }[]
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

export function readRepoState({
  titanId,
  repository,
}: {
  titanId: string
  repository: string
}): RepoState | undefined {
  try {
    return JSON.parse(readFileSync(
      repoStatePath({
        titanId,
        repository,
      }),
      'utf8',
    )) as RepoState
  } catch {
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
  }: {
    number: number
    title: string
    author: string
    note?: string
  }) => `#${number} ${title} (${author}${note})`

  return [
    `GitHub ${repository}, read ${state.fetchedAt}:`,
    `open issues: ${state.issues.length || 'none'}`,
    ...state.issues.map(issue => line(issue)),
    `open pull requests: ${state.pullRequests.length || 'none'}`,
    ...state.pullRequests.map(pr => line({
      ...pr,
      note: `, ${pr.review}`,
    })),
  ].join('\n')
}
