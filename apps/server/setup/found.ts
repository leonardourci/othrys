import type { FolderEntry } from '#projects/folders.ts'
import { knownProjects } from '#projects/known-projects.ts'
import { readSettingsFile } from '#settings/file.ts'
import { shortHome } from '#store/paths.ts'
import { knownAgents, thisComputer, type KnownAgent } from './known-agents.ts'

export interface Found {
  // No Titan of this home has a project yet.
  isNew: boolean
  computer: string
  agents: KnownAgent[]
  projects: (FolderEntry & { shown: string })[]
}

// What this computer already has for a first day: its agents and the projects the person works in.
export async function foundHere(): Promise<Found> {
  const isNew = Object.keys(readSettingsFile().document.projects).length === 0
  const [
    agents,
    projects,
  ] = await Promise.all([
    knownAgents(),
    isNew ? knownProjects() : [],
  ])

  return {
    isNew,
    computer: thisComputer(),
    agents,
    projects: projects.map(project => ({
      ...project,
      shown: shortHome({ path: project.path }),
    })),
  }
}
