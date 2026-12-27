import { hostname } from 'node:os'
import { installedAgents } from '#accounts/agents-here.ts'
import { readFirstSignIns } from '#accounts/first-agents.ts'
import { discoverAgents, type DiscoveredAgent } from '#agents/discovery.ts'
import { addShellPath } from '#app/shell-path.ts'
import type { FolderEntry } from '#projects/folders.ts'
import { knownProjects } from '#projects/known-projects.ts'
import { readSettingsFile } from '#settings/file.ts'
import { shortHome } from '#store/paths.ts'
import { pageDocument, type PageDispatchDocument } from '#accounts/page-dispatch.ts'

export interface Found {
  // KEEP: false as soon as the home has a project, also one that is on no Titan.
  isNew: boolean
  computer: string
  agents: DiscoveredAgent[]
  projects: (FolderEntry & { shown: string })[]
  dispatchDocument?: PageDispatchDocument
}

export async function foundHere(): Promise<Found> {
  if (!installedAgents().length) {
    await addShellPath()
  }

  const isNew = Object.keys(readSettingsFile().document.projects).length === 0
  const dispatchDocument = pageDocument()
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
    dispatchDocument,
    projects: projects.map(project => ({
      ...project,
      shown: shortHome({ path: project.path }),
    })),
  }
}
