import type { Landing, Merger } from '#tasks/delivery/model.ts'

export interface TitanProject {
  group?: {
    id: string
    name: string
  }
  path?: string
  github?: string[]
  name: string
  detached: boolean
  landing?: Landing
  merge?: Merger
  startCommand?: {
    name: string
    command: string
    bringsOwnFolder: boolean
  }
  // A shell command run in the project folder that makes a task's copy and prints its path.
  copy?: string
}

export interface TaskCopy {
  path: string
  project: string
  via: 'worktree' | 'command'
  branch?: string
  base?: string
  state: 'active' | 'flagged' | 'removed'
  reason?: string
  merged?: {
    into: string
    before: string
    commit: string
    at: string
    by: string
  }
}

export const DISCARDED_REFS = 'refs/othrys/discarded/'
export const FROM_COPY = 'from-copy'

export function savedWorkNote({ copy }: { copy?: TaskCopy }): string | undefined {
  const reason = copy?.reason
  const namesWork = reason?.includes(DISCARDED_REFS) || reason?.includes(`/${FROM_COPY}`)

  return namesWork ? reason : undefined
}

export type RepoProject = TitanProject & { path: string }

export const repoProjects = ({ projects }: { projects: TitanProject[] }): RepoProject[] =>
  projects.filter((project): project is RepoProject => project.path !== undefined)
