import type { Landing, Merger } from '#tasks/delivery/model.ts'

export interface TitanProject {
  group?: {
    id: string
    name: string
  }
  path: string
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
  // Othrys fast-forwarded the project's base to the task branch here; the copy's work up to that commit has landed.
  merged?: {
    into: string
    before: string
    commit: string
    at: string
    by: string
  }
}
