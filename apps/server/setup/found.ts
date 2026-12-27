import { hostname } from 'node:os'
import { installedAgents } from '#accounts/agents-here.ts'
import { readFirstSignIns } from '#accounts/first-agents.ts'
import { discoverAgents, type DiscoveredAgent } from '#agents/discovery.ts'
import { addShellPath } from '#app/shell-path.ts'
import type { FolderEntry } from '#projects/folders.ts'
import { knownProjects } from '#projects/known-projects.ts'
import { readSettingsFile } from '#settings/file.ts'
import { shortHome } from '#store/paths.ts'

export interface Found {
  // This home has no project, also none that is on no Titan.
  isNew: boolean
  computer: string
  agents: DiscoveredAgent[]
  projects: (FolderEntry & { shown: string })[]
}

// What this computer already has for a first day: its agents and the projects the person works in.
export async function foundHere(): Promise<Found> {
  // Somebody may have installed one in a terminal, in a folder that only the shell knows.
  if (!installedAgents().length) {
    await addShellPath()
  }

  const isNew = Object.keys(readSettingsFile().document.projects).length === 0
  const [
    agents,
    projects,
  ] = await Promise.all([
    discoverAgents(),
    isNew ? knownProjects() : [],
    // KEEP: somebody may have signed in from a terminal; the first message goes to the agent shown as ready.
    readFirstSignIns(),
  ])

  return {
    isNew,
    computer: hostname().replace(
      /\.(local|lan|home)$/,
      '',
    ),
    agents,
    projects: projects.map(project => ({
      ...project,
      shown: shortHome({ path: project.path }),
    })),
  }
}
