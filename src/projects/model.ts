import type { Landing, Merger } from '#tasks/delivery/model.ts'

export interface TitanProject {
  group?: {
    id: string
    name: string
  }
  // The repository folder; a column without one only tracks its tasks.
  path?: string
  // GitHub repositories, as owner/repo, whose pull requests belong to this column.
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

// A column with a repository: the only kind copies, pull requests and merges work on.
export type RepoProject = TitanProject & { path: string }

export const repoProjects = ({ projects }: { projects: TitanProject[] }): RepoProject[] =>
  projects.filter((project): project is RepoProject => project.path !== undefined)
